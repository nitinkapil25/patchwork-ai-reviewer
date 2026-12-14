import { Router, type RequestHandler, type Response } from 'express';
import { timingSafeEqual } from 'node:crypto';
import type { Environment } from '../config';
import { getAuthenticatedGithubIdentity } from '../auth/auth-middleware';
import { getCookie } from '../auth/cookies';
import type { GitHubApiClient } from '../github/github-api';
import { InstallationService } from '../github/installation-service';
import type { GitHubInstallationMetadata } from '../github/types';
import { AppError } from '../utils/errors';

const STATE_COOKIE = 'patchwork_installation_state';
const CALLBACK_PATH = '/api/v1/github/installations/callback';
const STATE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

interface Options {
  env: Environment;
  apiClient: GitHubApiClient;
  installationService: InstallationService;
  requireAuthentication: RequestHandler;
  rateLimit?: RequestHandler;
  preAuthRateLimit?: RequestHandler;
}

export function createInstallationConnectRouter(options: Options): Router {
  const router = Router();
  if (options.preAuthRateLimit) router.use('/github/installations', options.preAuthRateLimit);
  router.use('/github/installations/connect', options.requireAuthentication);
  if (options.rateLimit) router.use('/github/installations', options.rateLimit);

  router.post('/github/installations/connect', async (request, response, next) => {
    try {
      const user = request.authenticatedSession?.user;
      if (!user) throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required');

      const existingInstallation = await options.apiClient.getUserInstallationMetadata(user.githubLogin);
      if (existingInstallation) {
        if (existingInstallation.accountType !== 'User'
          || existingInstallation.accountId !== user.githubUserId) {
          throw new AppError(403, 'GITHUB_INSTALLATION_OWNER_MISMATCH', 'This installation does not belong to the signed-in personal GitHub account');
        }
        await options.installationService.upsertCreated({
          ...existingInstallation,
          status: existingInstallation.suspendedAt ? 'suspended' : 'active',
        });
        await options.installationService.linkPersonalInstallation({
          installationId: existingInstallation.installationId,
          accountId: user.githubUserId,
          userId: user.id,
        });
        response.json({ success: true, data: { connected: true } });
        return;
      }

      const slug = options.env.GITHUB_APP_SLUG;
      const setupUrl = options.env.GITHUB_APP_SETUP_URL;
      if (!slug || !/^[A-Za-z0-9-]+$/.test(slug)
        || !setupUrl || new URL(setupUrl).pathname !== CALLBACK_PATH) {
        throw new AppError(503, 'GITHUB_INSTALLATION_NOT_CONFIGURED', 'GitHub App installation is not configured');
      }
      const state = await options.installationService.createLinkState(
        user.id,
        user.githubUserId,
        new Date(Date.now() + options.env.AUTH_OAUTH_STATE_TTL_SECONDS * 1000),
      );
      appendStateCookie(response, state, options.env, options.env.AUTH_OAUTH_STATE_TTL_SECONDS);
      const destination = new URL(`https://github.com/apps/${slug}/installations/new`);
      destination.searchParams.set('state', state);
      response.json({ success: true, data: { connected: false, authorizationUrl: destination.toString() } });
    } catch (error) { next(error); }
  });

  router.get('/github/installations/callback', (request, response, next) => {
    const isUncorrelatedSettingsUpdate = single(request.query.setup_action) === 'update'
      && single(request.query.state) === undefined;
    if (isUncorrelatedSettingsUpdate) {
      // GitHub's setup URL redirect after changing repository access does not
      // carry the installation flow's state. This branch only returns the
      // browser to our fixed frontend URL; it does not read or mutate identity,
      // installation ownership, or repository records.
      if (!positiveInteger(single(request.query.installation_id))) {
        response.redirect(302, frontendResultUrl(options.env.FRONTEND_URL, 'GITHUB_INSTALLATION_CALLBACK_INVALID'));
        return;
      }
      response.redirect(302, frontendResultUrl(options.env.FRONTEND_URL, 'updated'));
      return;
    }
    options.requireAuthentication(request, response, next);
  }, async (request, response, next) => {
    const state = single(request.query.state);
    const installationId = positiveInteger(request.query.installation_id);
    const action = single(request.query.setup_action);
    try {
      const identity = getAuthenticatedGithubIdentity(request);
      const stateCookie = getCookie(request, STATE_COOKIE);
      if (!state || !stateCookie || !safeEqual(state, stateCookie) || !STATE_PATTERN.test(state)) {
        throw new AppError(400, 'GITHUB_INSTALLATION_STATE_INVALID', 'Installation link state is invalid or expired');
      }
      if (!installationId || (action !== 'install' && action !== 'update')) {
        throw new AppError(400, 'GITHUB_INSTALLATION_CALLBACK_INVALID', 'GitHub installation setup was not completed');
      }
      const boundGithubUserId = await options.installationService.consumeLinkState(state, identity.userId);
      if (boundGithubUserId === null || boundGithubUserId !== identity.githubUserId) {
        throw new AppError(400, 'GITHUB_INSTALLATION_STATE_INVALID', 'Installation link state is invalid or expired');
      }

      const metadata = await options.apiClient.getInstallationMetadata(installationId);
      if (metadata.installationId !== installationId
        || metadata.accountType !== 'User'
        || metadata.accountId !== identity.githubUserId) {
        throw new AppError(403, 'GITHUB_INSTALLATION_OWNER_MISMATCH', 'This personal installation does not belong to the signed-in GitHub user');
      }
      await options.installationService.upsertCreated({
        ...metadata,
        status: metadata.suspendedAt ? 'suspended' : 'active',
      });
      await options.installationService.linkPersonalInstallation({
        installationId,
        accountId: identity.githubUserId,
        userId: identity.userId,
      });
      clearStateCookie(response, options.env);
      response.redirect(302, frontendResultUrl(options.env.FRONTEND_URL, 'connected'));
    } catch (error) {
      clearStateCookie(response, options.env);
      if (error instanceof AppError) {
        response.redirect(302, frontendResultUrl(options.env.FRONTEND_URL, error.code));
        return;
      }
      next(error);
    }
  });
  return router;
}

function appendStateCookie(response: Response, state: string, env: Environment, maxAgeSeconds: number): void {
  const secure = env.NODE_ENV === 'production' ? '; Secure' : '';
  const sameSite = env.NODE_ENV === 'production' ? 'None' : 'Lax';
  response.append('Set-Cookie', `${STATE_COOKIE}=${encodeURIComponent(state)}; Path=${CALLBACK_PATH}; Max-Age=${maxAgeSeconds}; HttpOnly; SameSite=${sameSite}${secure}`);
}

function clearStateCookie(response: Response, env: Environment): void {
  const secure = env.NODE_ENV === 'production' ? '; Secure' : '';
  const sameSite = env.NODE_ENV === 'production' ? 'None' : 'Lax';
  response.append('Set-Cookie', `${STATE_COOKIE}=; Path=${CALLBACK_PATH}; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=${sameSite}${secure}`);
}

function single(value: unknown): string | undefined { return typeof value === 'string' ? value : undefined; }
function positiveInteger(value: unknown): number | undefined {
  if (typeof value !== 'string' || !/^\d{1,16}$/.test(value)) return undefined;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}
function frontendResultUrl(frontendUrl: string, result: string): string {
  const url = new URL(frontendUrl);
  url.searchParams.set('installation', result);
  return url.toString();
}

function safeEqual(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left, 'utf8');
  const rightBuffer = Buffer.from(right, 'utf8');
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}
