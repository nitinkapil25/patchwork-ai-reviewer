import { Router, type RequestHandler } from 'express';
import type { Logger } from 'pino';
import type { Environment } from '../config';
import type { GitHubAppAuth } from '../github/github-auth';
import type { GitHubApiClient } from '../github/github-api';
import { InstallationService } from '../github/installation-service';
import { buildParsedPullRequestFilesResponse } from '../github/diff/diff-service';
import { AppError } from '../utils/errors';
import { validate } from '../middleware/validate';
import { repositoryPaginationSchema } from '../github/repository-validation';
import {
  pullRequestFilesQuerySchema,
  pullRequestListQuerySchema,
} from '../github/pull-request-validation';
import { z } from 'zod';
import { getAuthenticatedGithubUserId, getAuthenticatedUserId } from '../auth/auth-middleware';

interface GitHubRoutesOptions {
  env: Environment;
  logger: Logger;
  getDatabaseStatus: () => 'connected' | 'disconnected';
  auth: GitHubAppAuth;
  apiClient: GitHubApiClient;
  installationService?: InstallationService;
  requireAuthentication?: RequestHandler;
  rateLimit?: RequestHandler;
  preAuthRateLimit?: RequestHandler;
  statusRateLimit?: RequestHandler;
}

export function createGitHubRouter(options: GitHubRoutesOptions): Router {
  const router = Router();
  const installationService = options.installationService ?? new InstallationService();
  const statusRateLimit: RequestHandler = options.statusRateLimit ?? ((_request, _response, next) => next());

  const statusHandler: RequestHandler = async (_request, response, next) => {
    try {
      const configured = options.auth.isConfigured();
      let connectivity: 'connected' | 'not_configured' | 'degraded' = 'not_configured';

      if (configured) {
        try {
          await options.apiClient.getAppMetadata();
          connectivity = 'connected';
        } catch (error) {
          connectivity = 'degraded';
          options.logger.warn({ err: error }, 'GitHub API connectivity check failed');
        }
      }

      const database = options.getDatabaseStatus();
      const healthy = database === 'connected'
        && (connectivity === 'connected' || connectivity === 'not_configured');

      response.status(healthy ? 200 : 503).json({
        success: healthy,
        data: {
          status: healthy ? 'healthy' : 'degraded',
          configured,
          connectivity,
          database,
        },
      });
    } catch (error) {
      next(error);
    }
  };

  router.get('/status', statusRateLimit, statusHandler);
  router.get('/github/status', statusRateLimit, statusHandler);

  if (options.requireAuthentication) {
    if (options.preAuthRateLimit) router.use('/github/installations', options.preAuthRateLimit);
    router.use('/github/installations', options.requireAuthentication);
  }
  if (options.rateLimit) router.use('/github/installations', options.rateLimit);

  router.get('/github/installations', async (request, response, next) => {
    try {
      const installations = await installationService.listInstallationsForGithubUser(
        getAuthenticatedGithubUserId(request),
        getAuthenticatedUserId(request),
      );
      response.json({
        success: true,
        data: installations.map((installation) => ({
          installationId: installation.installationId,
          accountId: installation.accountId,
          accountLogin: installation.accountLogin,
          accountType: installation.accountType,
          repositorySelection: installation.repositorySelection,
          status: installation.status,
          suspendedAt: installation.suspendedAt,
          deletedAt: installation.deletedAt,
        })),
      });
    } catch (error) {
      next(error);
    }
  });

  router.get('/github/installations/:installationId', async (request, response, next) => {
    const installationId = Number(request.params.installationId);
    if (!Number.isInteger(installationId) || installationId <= 0) {
      next(new AppError(400, 'VALIDATION_ERROR', 'Invalid installation ID'));
      return;
    }

    try {
      const installation = await installationService.getInstallationForGithubUser(
        installationId,
        getAuthenticatedGithubUserId(request),
        getAuthenticatedUserId(request),
      );
      if (!installation) {
        next(new AppError(404, 'NOT_FOUND', 'GitHub installation not found'));
        return;
      }

      response.json({
        success: true,
        data: {
          installationId: installation.installationId,
          accountId: installation.accountId,
          accountLogin: installation.accountLogin,
          accountType: installation.accountType,
          repositorySelection: installation.repositorySelection,
          status: installation.status,
          suspendedAt: installation.suspendedAt,
          deletedAt: installation.deletedAt,
        },
      });
    } catch (error) {
      next(error);
    }
  });

  router.get(
    '/github/installations/:installationId/repositories',
    validate({
      params: z.object({ installationId: z.coerce.number().int().positive() }),
      query: repositoryPaginationSchema,
    }),
    async (request, response, next) => {
      try {
        const installationId = Number(request.params.installationId);
        await installationService.requireActiveInstallationForGithubUser(
          installationId,
          getAuthenticatedGithubUserId(request),
          getAuthenticatedUserId(request),
        );

        const query = repositoryPaginationSchema.parse(request.query);
        const page = await options.apiClient.listRepositories(
          installationId,
          query.page,
          query.per_page,
          query.q,
          query.visibility,
        );

        response.json({
          success: true,
          data: page,
        });
      } catch (error) {
        next(error);
      }
    },
  );

  router.get(
    '/github/installations/:installationId/repositories/:owner/:repo',
    validate({
      params: z.object({
        installationId: z.coerce.number().int().positive(),
        owner: z.string().regex(/^[A-Za-z0-9_.-]+$/).max(100),
        repo: z.string().regex(/^[A-Za-z0-9_.-]+$/).max(100),
      }),
    }),
    async (request, response, next) => {
      try {
        const installationId = Number(request.params.installationId);
        await installationService.requireActiveInstallationForGithubUser(
          installationId,
          getAuthenticatedGithubUserId(request),
          getAuthenticatedUserId(request),
        );

        const owner = String(request.params.owner);
        const repo = String(request.params.repo);
        const repository = await options.apiClient.getRepository(
          installationId,
          owner,
          repo,
        );

        response.json({
          success: true,
          data: repository,
        });
      } catch (error) {
        next(error);
      }
    },
  );

  router.get(
    '/github/installations/:installationId/repositories/:owner/:repo/pulls',
    validate({
      params: z.object({
        installationId: z.coerce.number().int().positive(),
        owner: z.string().regex(/^[A-Za-z0-9_.-]+$/).max(100),
        repo: z.string().regex(/^[A-Za-z0-9_.-]+$/).max(100),
      }),
      query: pullRequestListQuerySchema,
    }),
    async (request, response, next) => {
      try {
        const installationId = Number(request.params.installationId);
        await installationService.requireActiveInstallationForGithubUser(
          installationId,
          getAuthenticatedGithubUserId(request),
          getAuthenticatedUserId(request),
        );

        const query = pullRequestListQuerySchema.parse(request.query);
        const pullRequests = await options.apiClient.listPullRequests(
          installationId,
          String(request.params.owner),
          String(request.params.repo),
          {
            page: query.page,
            perPage: query.per_page,
            state: query.state,
            sort: query.sort,
            direction: query.direction,
          },
        );

        response.json({ success: true, data: pullRequests });
      } catch (error) {
        next(error);
      }
    },
  );

  router.get(
    '/github/installations/:installationId/repositories/:owner/:repo/pulls/:pullNumber/files',
    validate({
      params: z.object({
        installationId: z.coerce.number().int().positive(),
        owner: z.string().regex(/^[A-Za-z0-9_.-]+$/).max(100),
        repo: z.string().regex(/^[A-Za-z0-9_.-]+$/).max(100),
        pullNumber: z.coerce.number().int().positive().max(2147483647),
      }),
      query: pullRequestFilesQuerySchema,
    }),
    async (request, response, next) => {
      try {
        const installationId = Number(request.params.installationId);
        await installationService.requireActiveInstallationForGithubUser(
          installationId,
          getAuthenticatedGithubUserId(request),
          getAuthenticatedUserId(request),
        );

        const query = pullRequestFilesQuerySchema.parse(request.query);
        if (query.per_page > options.env.GITHUB_PR_FILES_MAX_PER_REQUEST) {
          throw new AppError(400, 'VALIDATION_ERROR', 'Requested file page size exceeds the configured limit');
        }

        const files = await options.apiClient.getPullRequestFiles(
          installationId,
          String(request.params.owner),
          String(request.params.repo),
          Number(request.params.pullNumber),
          query.page,
          query.per_page,
        );

        response.json({ success: true, data: files });
      } catch (error) {
        next(error);
      }
    },
  );

  router.get(
    '/github/installations/:installationId/repositories/:owner/:repo/pulls/:pullNumber/diff',
    validate({
      params: z.object({
        installationId: z.coerce.number().int().positive(),
        owner: z.string().regex(/^[A-Za-z0-9_.-]+$/).max(100),
        repo: z.string().regex(/^[A-Za-z0-9_.-]+$/).max(100),
        pullNumber: z.coerce.number().int().positive().max(2147483647),
      }),
      query: pullRequestFilesQuerySchema,
    }),
    async (request, response, next) => {
      try {
        const installationId = Number(request.params.installationId);
        await installationService.requireActiveInstallationForGithubUser(
          installationId,
          getAuthenticatedGithubUserId(request),
          getAuthenticatedUserId(request),
        );

        const query = pullRequestFilesQuerySchema.parse(request.query);
        if (query.per_page > options.env.GITHUB_PR_FILES_MAX_PER_REQUEST) {
          throw new AppError(400, 'VALIDATION_ERROR', 'Requested file page size exceeds the configured limit');
        }

        const rawPage = await options.apiClient.getPullRequestFiles(
          installationId,
          String(request.params.owner),
          String(request.params.repo),
          Number(request.params.pullNumber),
          query.page,
          query.per_page,
        );
        const parsedPage = buildParsedPullRequestFilesResponse(rawPage);

        response.json({ success: true, data: parsedPage });
      } catch (error) {
        next(error);
      }
    },
  );

  router.get(
    '/github/installations/:installationId/repositories/:owner/:repo/pulls/:pullNumber',
    validate({
      params: z.object({
        installationId: z.coerce.number().int().positive(),
        owner: z.string().regex(/^[A-Za-z0-9_.-]+$/).max(100),
        repo: z.string().regex(/^[A-Za-z0-9_.-]+$/).max(100),
        pullNumber: z.coerce.number().int().positive().max(2147483647),
      }),
    }),
    async (request, response, next) => {
      try {
        const installationId = Number(request.params.installationId);
        await installationService.requireActiveInstallationForGithubUser(
          installationId,
          getAuthenticatedGithubUserId(request),
          getAuthenticatedUserId(request),
        );

        const pullRequest = await options.apiClient.getPullRequest(
          installationId,
          String(request.params.owner),
          String(request.params.repo),
          Number(request.params.pullNumber),
        );

        response.json({ success: true, data: pullRequest });
      } catch (error) {
        next(error);
      }
    },
  );

  return router;
}
