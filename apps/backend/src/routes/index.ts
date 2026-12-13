import { Router } from 'express';
import type { Environment } from '../config';
import { createHealthHandler } from './health';
import { createGitHubRouter } from './github';
import type { Logger } from 'pino';
import type { GitHubAppAuth } from '../github/github-auth';
import type { GitHubApiClient } from '../github/github-api';
import { InstallationService } from '../github/installation-service';
import { createCodeAnalysisRouter } from './code-analysis';
import type { ReviewProgressService } from '../realtime/review-progress-service';
import { AuthService } from '../auth/auth-service';
import { createAuthenticationMiddleware } from '../auth/auth-middleware';
import { createAuthRouter } from './auth';
import { createInstallationConnectRouter } from './installation-connect';
import { AbuseProtection, createRateLimitMiddleware } from '../middleware/abuse-protection';

interface ApiRouterOptions {
  env: Environment;
  getDatabaseStatus: () => 'connected' | 'disconnected';
  logger: Logger;
  githubAuth: GitHubAppAuth;
  githubApiClient: GitHubApiClient;
  reviewProgress: ReviewProgressService;
  authService?: AuthService;
}

export function createApiRouter(options: ApiRouterOptions): Router {
  const router = Router();
  const installationService = new InstallationService();
  const authService = options.authService ?? new AuthService(options.env);
  const requireAuthentication = createAuthenticationMiddleware(authService, options.env);
  const abuseProtection = new AbuseProtection({
    windowMs: options.env.RATE_LIMIT_WINDOW_MS,
    authRequests: options.env.RATE_LIMIT_AUTH_REQUESTS,
    githubRequests: options.env.RATE_LIMIT_GITHUB_REQUESTS,
    reviewRequests: options.env.RATE_LIMIT_REVIEW_REQUESTS,
    otherRequests: options.env.RATE_LIMIT_OTHER_REQUESTS,
    maxRateLimitBuckets: options.env.RATE_LIMIT_MAX_BUCKETS,
    maxConcurrentReviewsPerUser: options.env.REVIEW_MAX_CONCURRENT_PER_USER,
    maxConcurrentReviewsGlobal: options.env.REVIEW_MAX_CONCURRENT_GLOBAL,
    reviewExecutionTimeoutMs: options.env.REVIEW_EXECUTION_TIMEOUT_MS,
  });
  router.use(createInstallationConnectRouter({
    env: options.env,
    apiClient: options.githubApiClient,
    installationService,
    requireAuthentication,
    rateLimit: createRateLimitMiddleware(abuseProtection, 'github'),
    preAuthRateLimit: createRateLimitMiddleware(abuseProtection, 'github', 'ip'),
  }));
  router.use('/health', createRateLimitMiddleware(abuseProtection, 'other'));
  router.get('/health', createHealthHandler(options));
  router.use('/auth', createAuthRouter({
    env: options.env,
    authService,
    rateLimit: createRateLimitMiddleware(abuseProtection, 'auth', 'ip'),
    userRateLimit: createRateLimitMiddleware(abuseProtection, 'auth', 'user'),
  }));
  router.use(createGitHubRouter({
    env: options.env,
    logger: options.logger,
    getDatabaseStatus: options.getDatabaseStatus,
    auth: options.githubAuth,
    apiClient: options.githubApiClient,
    installationService,
    requireAuthentication,
    rateLimit: createRateLimitMiddleware(abuseProtection, 'github'),
    preAuthRateLimit: createRateLimitMiddleware(abuseProtection, 'github', 'ip'),
    statusRateLimit: createRateLimitMiddleware(abuseProtection, 'other', 'ip'),
  }));
  router.use('/reviews', createCodeAnalysisRouter({
    env: options.env,
    apiClient: options.githubApiClient,
    logger: options.logger,
    installationService,
    reviewProgress: options.reviewProgress,
    requireAuthentication,
    abuseProtection,
  }));
  return router;
}
