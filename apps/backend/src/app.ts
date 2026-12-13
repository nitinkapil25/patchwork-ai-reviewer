import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import pinoHttp from 'pino-http';
import type { Logger } from 'pino';
import type { Environment } from './config';
import { createErrorHandler } from './middleware/error-handler';
import { notFoundHandler } from './middleware/not-found';
import { createApiRouter } from './routes';
import { GitHubAppAuth } from './github/github-auth';
import { GitHubApiClient } from './github/github-api';
import { WebhookService } from './github/webhook-service';
import { createGitHubWebhookRouter } from './routes/github-webhooks';
import { ReviewProgressService } from './realtime/review-progress-service';
import { AuthService } from './auth/auth-service';
import { MongoAuthRepository } from './auth/auth-repository';

interface AppOptions {
  env: Environment;
  logger: Logger;
  getDatabaseStatus: () => 'connected' | 'disconnected';
  reviewProgress?: ReviewProgressService;
  authService?: AuthService;
  webhookService?: WebhookService;
}

export function createApp(options: AppOptions) {
  const app = express();
  // Trust only the explicitly configured proxy chain so req.ip is safe for rate limits.
  app.set('trust proxy', options.env.TRUST_PROXY_HOPS);
  const corsOrigins = options.env.CORS_ORIGINS === '*'
    ? '*'
    : options.env.CORS_ORIGINS.split(',').map((origin) => origin.trim()).filter(Boolean);

  app.disable('x-powered-by');
  app.use(helmet());
  app.use(cors({
    origin: corsOrigins,
    credentials: corsOrigins !== '*',
    exposedHeaders: ['x-review-history-capability'],
  }));
  const githubAuth = new GitHubAppAuth(options.env);
  const githubApiClient = new GitHubApiClient(options.env, githubAuth);
  const reviewProgress = options.reviewProgress ?? new ReviewProgressService();
  const authService = options.authService
    ?? new AuthService(options.env, new MongoAuthRepository());
  app.locals.reviewProgress = reviewProgress;

  app.use(
    '/api/v1/github/webhooks',
    express.raw({ type: 'application/json', limit: '2mb' }),
    createGitHubWebhookRouter({
      env: options.env,
      logger: options.logger,
      webhookService: options.webhookService ?? new WebhookService(undefined, undefined, {
        retentionDays: options.env.GITHUB_WEBHOOK_DELIVERY_RETENTION_DAYS,
        processingLeaseSeconds: options.env.GITHUB_WEBHOOK_PROCESSING_LEASE_SECONDS,
      }),
    }),
  );

  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: false, limit: '1mb' }));
  app.use(pinoHttp({
    logger: options.logger,
    autoLogging: {
      ignore: (request) => request.url?.split('?')[0] === '/api/v1/auth/github/callback',
    },
  }));

  app.use('/api/v1', createApiRouter({
    env: options.env,
    getDatabaseStatus: options.getDatabaseStatus,
    logger: options.logger,
    githubAuth,
    githubApiClient,
    reviewProgress,
    authService,
  }));

  app.use(notFoundHandler);
  app.use(createErrorHandler(options.logger, options.env.NODE_ENV === 'production'));

  return app;
}
