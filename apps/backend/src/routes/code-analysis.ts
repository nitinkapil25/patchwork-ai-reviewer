import { Router, type RequestHandler } from 'express';
import type { Logger } from 'pino';
import { z } from 'zod';
import type { Environment } from '../config';
import { createLlmProvider } from '../ai/provider-factory';
import {
  CodeAnalyzerService,
  type CodeAnalyzerRunner,
} from '../agents/code-analyzer/code-analyzer-service';
import {
  BugDetectionService,
  type BugDetectionRunner,
} from '../agents/bug-detection/bug-detection-service';
import {
  SecurityAnalysisService,
  type SecurityAnalysisRunner,
} from '../agents/security-analysis/security-analysis-service';
import { ReviewOrchestrator } from '../agents/review-orchestration/review-orchestrator';
import type { ReviewOrchestratorRunner } from '../agents/review-orchestration/review-orchestrator';
import type { ReviewAgentInput } from '../agents/review-input';
import { createReviewAgentInput } from '../agents/review-input';
import { buildParsedPullRequestFilesResponse } from '../github/diff/diff-service';
import type { GitHubApiClient } from '../github/github-api';
import { InstallationService } from '../github/installation-service';
import { pullRequestFilesQuerySchema } from '../github/pull-request-validation';
import { validate } from '../middleware/validate';
import { AppError } from '../utils/errors';
import { ReviewProgressService } from '../realtime/review-progress-service';
import { ReviewHistoryService } from '../review-history/review-history-service';
import { AbuseProtection, createRateLimitMiddleware, createReviewConcurrencyMiddleware } from '../middleware/abuse-protection';
import {
  createReviewHistoryRouter,
  REVIEW_HISTORY_CAPABILITY_HEADER,
} from './review-history';
import {
  getAuthenticatedGithubUserId,
  getAuthenticatedUserId,
} from '../auth/auth-middleware';

interface AgentExecution {
  agentId: string;
  status: 'complete' | 'partial' | 'failed';
  provider: string;
  model: string;
  durationMs: number;
  attempts: number;
  findingCount: number;
  validFindingCount: number;
  invalidFindingCount: number;
  duplicateFindingCount?: number;
  inputBytes: number;
  findings: unknown[];
  invalidFindings: Array<{ index: number; reason: string }>;
  failureCode?: string;
}

interface ReviewAgentExecutor {
  execute(input: ReviewAgentInput, options?: { signal?: AbortSignal }): Promise<AgentExecution>;
}

interface CodeAnalysisRoutesOptions {
  env: Environment;
  apiClient: GitHubApiClient;
  logger?: Logger;
  installationService?: InstallationService;
  codeAnalyzer?: CodeAnalyzerRunner;
  bugDetection?: BugDetectionRunner;
  securityAnalysis?: SecurityAnalysisRunner;
  reviewProgress?: ReviewProgressService;
  reviewHistory?: ReviewHistoryService;
  requireAuthentication?: RequestHandler;
  abuseProtection?: AbuseProtection;
}

export function createCodeAnalysisRouter(options: CodeAnalysisRoutesOptions): Router {
  const router = Router();
  const abuseProtection = options.abuseProtection;
  if (options.requireAuthentication) {
    if (abuseProtection) {
      router.use('/installations', createRateLimitMiddleware(abuseProtection, 'review', 'ip'));
      router.use('/history', createRateLimitMiddleware(abuseProtection, 'other', 'ip'));
    }
    router.use('/installations', options.requireAuthentication);
    router.use('/history', options.requireAuthentication);
  }
  if (abuseProtection) {
    router.use('/installations', createRateLimitMiddleware(abuseProtection, 'review'));
    router.use('/history', createRateLimitMiddleware(abuseProtection, 'other'));
  }
  const reviewConcurrency = abuseProtection
    ? createReviewConcurrencyMiddleware(abuseProtection)
    : undefined;
  const installationService = options.installationService ?? new InstallationService();
  const provider = createLlmProvider(options.env, options.logger);
  const codeAnalyzer = options.codeAnalyzer
    ?? new CodeAnalyzerService(provider, options.env, options.logger);
  const bugDetection = options.bugDetection
    ?? new BugDetectionService(provider, options.env, options.logger);
  const securityAnalysis = options.securityAnalysis
    ?? new SecurityAnalysisService(provider, options.env);
  const reviewProgress = options.reviewProgress ?? new ReviewProgressService();
  const reviewHistory = options.reviewHistory ?? new ReviewHistoryService();
  const reviewOrchestrator = new ReviewOrchestrator({
    codeAnalyzer,
    bugDetection,
    securityAnalysis,
  });

  router.post(
    '/installations/:installationId/repositories/:owner/:repo/pulls/:pullNumber/agents/code-analyzer',
    validate(analysisValidationSchemas),
    ...(reviewConcurrency ? [reviewConcurrency] : []),
    createAgentExecutionHandler(
      options,
      installationService,
      codeAnalyzer,
      'CODE_ANALYZER_FAILED',
      'Code Analyzer execution failed',
    ),
  );

  router.post(
    '/installations/:installationId/repositories/:owner/:repo/pulls/:pullNumber/agents/bug-detection',
    validate(analysisValidationSchemas),
    ...(reviewConcurrency ? [reviewConcurrency] : []),
    createAgentExecutionHandler(
      options,
      installationService,
      bugDetection,
      'BUG_DETECTION_FAILED',
      'Bug Detection execution failed',
    ),
  );

  router.post(
    '/installations/:installationId/repositories/:owner/:repo/pulls/:pullNumber/agents/security-analysis',
    validate(analysisValidationSchemas),
    ...(reviewConcurrency ? [reviewConcurrency] : []),
    createAgentExecutionHandler(
      options,
      installationService,
      securityAnalysis,
      'SECURITY_ANALYSIS_FAILED',
      'Security Analysis execution failed',
      true,
    ),
  );

  router.post(
    '/installations/:installationId/repositories/:owner/:repo/pulls/:pullNumber/review/subscriptions',
    validate(analysisValidationSchemas),
    createReviewSubscriptionHandler(options, installationService, reviewProgress),
  );

  router.post(
    '/installations/:installationId/repositories/:owner/:repo/pulls/:pullNumber/review',
    validate(analysisValidationSchemas),
    ...(reviewConcurrency ? [reviewConcurrency] : []),
    createReviewExecutionHandler(
      options,
      installationService,
      reviewOrchestrator,
      reviewProgress,
      reviewHistory,
    ),
  );

  router.use('/history', createReviewHistoryRouter(reviewHistory));

  return router;
}

const analysisValidationSchemas = {
  params: z.object({
    installationId: z.coerce.number().int().positive(),
    owner: z.string().regex(/^[A-Za-z0-9_.-]+$/).max(100),
    repo: z.string().regex(/^[A-Za-z0-9_.-]+$/).max(100),
    pullNumber: z.coerce.number().int().positive().max(2147483647),
  }),
  query: pullRequestFilesQuerySchema,
};

function createAgentExecutionHandler(
  options: CodeAnalysisRoutesOptions,
  installationService: InstallationService,
  agent: ReviewAgentExecutor,
  failureCode: string,
  failureMessage: string,
  includeFailureSummary = false,
): RequestHandler {
  return async (request, response, next) => {
    try {
      const installationId = Number(request.params.installationId);
      const owner = String(request.params.owner);
      const repo = String(request.params.repo);
      const pullNumber = Number(request.params.pullNumber);
      const query = pullRequestFilesQuerySchema.parse(request.query);
      const context = await retrieveReviewInput(
        options,
        installationService,
        { installationId, owner, repo, pullNumber },
        query,
        getAuthenticatedGithubUserId(request),
        getAuthenticatedUserId(request),
      );
      const execution = await agent.execute(context.input, { signal: request.reviewAbortSignal });
      if (request.reviewAbortSignal?.aborted) {
        throw new AppError(504, 'REVIEW_EXECUTION_TIMEOUT', 'Review execution exceeded its configured time limit');
      }

      if (execution.status === 'failed') {
        throw createExecutionError(
          execution,
          failureCode,
          failureMessage,
          context.diff,
          includeFailureSummary,
        );
      }

      response.json({
        success: true,
        data: {
          repository: { fullName: context.input.repository.fullName },
          pullRequest: { number: context.input.pullRequest.number },
          diff: context.diff,
          execution,
        },
      });
    } catch (error) {
      next(error);
    } finally {
      request.reviewRelease?.();
    }
  };
}

function createReviewExecutionHandler(
  options: CodeAnalysisRoutesOptions,
  installationService: InstallationService,
  orchestrator: ReviewOrchestratorRunner,
  reviewProgress: ReviewProgressService,
  reviewHistory: ReviewHistoryService,
): RequestHandler {
  return async (request, response, next) => {
    let claimedReviewId: string | undefined;
    try {
      const identifiers = {
        installationId: Number(request.params.installationId),
        owner: String(request.params.owner),
        repo: String(request.params.repo),
        pullNumber: Number(request.params.pullNumber),
      };
      const accessToken = request.get('x-review-access-token');
      const reviewId = request.get('x-review-execution-id');
      if (Boolean(accessToken) !== Boolean(reviewId)) {
        throw new AppError(400, 'INVALID_REVIEW_SUBSCRIPTION', 'Review subscription headers must be provided together');
      }

      let context: Awaited<ReturnType<typeof retrieveReviewInput>>;
      let executionOptions: Parameters<ReviewOrchestratorRunner['execute']>[1];
      const githubUserId = getAuthenticatedGithubUserId(request);
      const ownerUserId = getAuthenticatedUserId(request);
      if (accessToken && reviewId) {
        await installationService.requireActiveInstallationForGithubUser(
          identifiers.installationId,
          githubUserId,
          ownerUserId,
        );
        const parsedReviewId = z.string().uuid().safeParse(reviewId);
        const parsedAccessToken = z.string().regex(/^[A-Za-z0-9_-]{43}$/).safeParse(accessToken);
        if (!parsedReviewId.success || !parsedAccessToken.success) {
          throw new AppError(403, 'REVIEW_SUBSCRIPTION_UNAUTHORIZED', 'Review subscription is invalid or expired');
        }
        const query = pullRequestFilesQuerySchema.parse(request.query);
        const input = reviewProgress.claim(
          ownerUserId,
          parsedReviewId.data,
          parsedAccessToken.data,
          {
            installationId: identifiers.installationId,
            repository: `${identifiers.owner}/${identifiers.repo}`,
            pullRequestNumber: identifiers.pullNumber,
          },
          { page: query.page, perPage: query.per_page },
        );
        claimedReviewId = parsedReviewId.data;
        context = {
          input,
          diff: reviewDiffSummary(input),
        };
        executionOptions = {
          reviewId: claimedReviewId,
          progress: reviewProgress.createReporter(claimedReviewId),
          signal: request.reviewAbortSignal,
        };
      } else {
        context = await retrieveReviewInput(
          options,
          installationService,
          identifiers,
          pullRequestFilesQuerySchema.parse(request.query),
          githubUserId,
          ownerUserId,
        );
        executionOptions = undefined;
      }
      const execution = await orchestrator.execute(context.input, executionOptions);
      let historyCapability: string;
      try {
        historyCapability = reviewHistory.generateCapability();
        await reviewHistory.save({
          installationId: identifiers.installationId,
          ownerUserId,
          execution,
          capability: historyCapability,
        });
      } catch {
        throw new AppError(
          503,
          'REVIEW_HISTORY_PERSISTENCE_FAILED',
          'Review completed but could not be saved to history',
          execution,
        );
      }
      response.set(REVIEW_HISTORY_CAPABILITY_HEADER, historyCapability);

      if (request.reviewAbortSignal?.aborted) {
        throw new AppError(
          504,
          'REVIEW_EXECUTION_TIMEOUT',
          'Review execution exceeded its configured time limit',
          execution,
        );
      }

      if (execution.status === 'failed') {
        const unavailableCodes = new Set([
          'AI_PROVIDER_NOT_CONFIGURED',
          'AI_PROVIDER_RATE_LIMITED',
          'AI_PROVIDER_TIMEOUT',
          'AI_PROVIDER_UNAVAILABLE',
        ]);
        if (execution.errors.length > 0
          && execution.errors.every((error) => unavailableCodes.has(error.code))) {
          throw new AppError(
            503,
            'REVIEW_UNAVAILABLE',
            'Review unavailable because the configured AI providers could not complete the request',
            execution,
          );
        }
        throw new AppError(
          502,
          'REVIEW_EXECUTION_FAILED',
          'All review agents failed',
          execution,
        );
      }

      response.json({ success: true, data: execution });
    } catch (error) {
      if (claimedReviewId) {
        reviewProgress.createReporter(claimedReviewId).reviewFinished(
          'failed',
          0,
          0,
          'REVIEW_EXECUTION_FAILED',
        );
      }
      next(error);
    } finally {
      request.reviewRelease?.();
    }
  };
}

function createReviewSubscriptionHandler(
  options: CodeAnalysisRoutesOptions,
  installationService: InstallationService,
  reviewProgress: ReviewProgressService,
): RequestHandler {
  return async (request, response, next) => {
    try {
      const identifiers = {
        installationId: Number(request.params.installationId),
        owner: String(request.params.owner),
        repo: String(request.params.repo),
        pullNumber: Number(request.params.pullNumber),
      };
      const githubUserId = getAuthenticatedGithubUserId(request);
      const ownerUserId = getAuthenticatedUserId(request);
      const context = await retrieveReviewInput(
        options,
        installationService,
        identifiers,
        pullRequestFilesQuerySchema.parse(request.query),
        githubUserId,
        ownerUserId,
      );
      const credentials = reviewProgress.register(ownerUserId, {
        installationId: identifiers.installationId,
        repository: context.input.repository.fullName,
        pullRequestNumber: context.input.pullRequest.number,
      }, context.input);

      response.status(201).json({ success: true, data: credentials });
    } catch (error) {
      next(error);
    }
  };
}

function reviewDiffSummary(input: ReviewAgentInput) {
  return {
    rawRetrievalStatus: input.diff.rawRetrievalStatus,
    parsingStatus: input.diff.parsingStatus,
    complete: input.diff.complete,
    page: input.diff.page,
    perPage: input.diff.perPage,
    totalCount: input.diff.totalCount,
    hasNextPage: input.diff.hasNextPage,
    githubFileLimitReached: input.diff.githubFileLimitReached,
  };
}

async function retrieveReviewInput(
  options: CodeAnalysisRoutesOptions,
  installationService: InstallationService,
  identifiers: {
    installationId: number;
    owner: string;
    repo: string;
    pullNumber: number;
  },
  query: z.infer<typeof pullRequestFilesQuerySchema>,
  githubUserId: number,
  userId: string,
): Promise<{
  input: ReviewAgentInput;
  diff: {
    rawRetrievalStatus: 'complete' | 'partial' | 'unknown';
    parsingStatus: 'complete' | 'partial' | 'unavailable';
    complete: boolean;
    page: number;
    perPage: number;
    totalCount: number | null;
    hasNextPage: boolean | null;
    githubFileLimitReached: boolean;
  };
}> {
  await installationService.requireActiveInstallationForGithubUser(
    identifiers.installationId,
    githubUserId,
    userId,
  );
  if (query.per_page > options.env.GITHUB_PR_FILES_MAX_PER_REQUEST) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Requested file page size exceeds the configured limit');
  }

  const [pullRequest, rawPage] = await Promise.all([
    options.apiClient.getPullRequest(
      identifiers.installationId,
      identifiers.owner,
      identifiers.repo,
      identifiers.pullNumber,
    ),
    options.apiClient.getPullRequestFiles(
      identifiers.installationId,
      identifiers.owner,
      identifiers.repo,
      identifiers.pullNumber,
      query.page,
      query.per_page,
    ),
  ]);
  const parsedDiff = buildParsedPullRequestFilesResponse(rawPage);
  const input = createReviewAgentInput(
    { fullName: pullRequest.repository.fullName },
    pullRequest,
    parsedDiff,
  );

  return {
    input,
    diff: {
      rawRetrievalStatus: parsedDiff.rawRetrieval.status,
      parsingStatus: parsedDiff.parsing.status,
      complete: input.diff.complete,
      page: parsedDiff.rawRetrieval.pagination.page,
      perPage: parsedDiff.rawRetrieval.pagination.perPage,
      totalCount: parsedDiff.rawRetrieval.pagination.totalCount,
      hasNextPage: parsedDiff.rawRetrieval.pagination.hasNextPage,
      githubFileLimitReached: parsedDiff.rawRetrieval.pagination.githubFileLimitReached,
    },
  };
}

function createExecutionError(
  execution: AgentExecution,
  failureCode: string,
  failureMessage: string,
  diff: Awaited<ReturnType<typeof retrieveReviewInput>>['diff'],
  includeFailureSummary: boolean,
): AppError {
  const statusCode = execution.failureCode === 'AI_INPUT_LIMIT_EXCEEDED'
    ? 413
    : execution.failureCode === 'AI_PROVIDER_NOT_CONFIGURED'
      || execution.failureCode === 'AI_PROVIDER_RATE_LIMITED'
      || execution.failureCode === 'AI_PROVIDER_TIMEOUT'
      || execution.failureCode === 'AI_PROVIDER_UNAVAILABLE'
        ? 503
        : 502;
  const details = {
    agentId: execution.agentId,
    status: execution.status,
    provider: execution.provider,
    model: execution.model,
    durationMs: execution.durationMs,
    attempts: execution.attempts,
    failureCode: execution.failureCode,
    ...(includeFailureSummary ? {
      findingCount: execution.findingCount,
      validFindingCount: execution.validFindingCount,
      invalidFindingCount: execution.invalidFindingCount,
      duplicateFindingCount: execution.duplicateFindingCount ?? 0,
      diff,
    } : {}),
  };
  return new AppError(
    statusCode,
    failureCode,
    failureMessage,
    details,
  );
}
