import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import request from 'supertest';
import { z } from 'zod';
import { createApp } from './app';
import type { Environment } from './config';
import { createErrorHandler } from './middleware/error-handler';
import { validate } from './middleware/validate';
import { createLogger } from './utils/logger';
import { AuthService } from './auth/auth-service';
import type { AuthRepository } from './auth/auth-repository';

const env: Environment = {
  NODE_ENV: 'test',
  PORT: 3000,
  TRUST_PROXY_HOPS: 0,
  MONGODB_URI: 'mongodb://127.0.0.1:27017/test',
  MONGODB_SERVER_SELECTION_TIMEOUT_MS: 10000,
  MONGODB_DNS_SERVERS: '',
  CORS_ORIGINS: '*',
  FRONTEND_URL: 'http://localhost:5173',
  AUTH_SESSION_TTL_SECONDS: 604800,
  AUTH_OAUTH_STATE_TTL_SECONDS: 600,
  AUTH_CSRF_SECRET: undefined,
  RATE_LIMIT_WINDOW_MS: 60000,
  RATE_LIMIT_AUTH_REQUESTS: 20,
  RATE_LIMIT_GITHUB_REQUESTS: 120,
  RATE_LIMIT_REVIEW_REQUESTS: 10,
  RATE_LIMIT_OTHER_REQUESTS: 120,
  RATE_LIMIT_MAX_BUCKETS: 20000,
  REVIEW_MAX_CONCURRENT_PER_USER: 2,
  REVIEW_MAX_CONCURRENT_GLOBAL: 20,
  REVIEW_EXECUTION_TIMEOUT_MS: 300000,
  LOG_LEVEL: 'info',
  GITHUB_APP_ID: undefined,
  GITHUB_APP_PRIVATE_KEY: undefined,
  GITHUB_WEBHOOK_SECRET: undefined,
  GITHUB_WEBHOOK_DELIVERY_RETENTION_DAYS: 30,
  GITHUB_WEBHOOK_PROCESSING_LEASE_SECONDS: 120,
  GITHUB_APP_SLUG: undefined,
  GITHUB_APP_SETUP_URL: undefined,
  GITHUB_APP_CLIENT_ID: undefined,
  GITHUB_APP_CLIENT_SECRET: undefined,
  GITHUB_APP_CALLBACK_URL: undefined,
  GITHUB_API_BASE_URL: 'https://api.github.com',
  GITHUB_PR_FILES_MAX_PER_REQUEST: 100,
  GITHUB_PR_FILE_PATCH_MAX_BYTES: 131072,
  GITHUB_PR_TOTAL_PATCH_MAX_BYTES: 1048576,
  GITHUB_PR_FILES_RESPONSE_MAX_BYTES: 2097152,
  AI_PROVIDER: 'openai-compatible',
  AI_API_KEY: undefined,
  GEMINI_API_KEY: undefined,
  GROQ_API_KEY: undefined,
  GROQ_BASE_URL: 'https://api.groq.com/openai/v1',
  GROQ_MODEL: 'openai/gpt-oss-20b',
  AI_BASE_URL: 'https://api.openai.com/v1',
  AI_MODEL: 'gpt-4.1-mini',
  AI_TIMEOUT_MS: 30000,
  AI_MAX_RETRIES: 1,
  AI_ANALYSIS_MAX_INPUT_BYTES: 131072,
  AI_MAX_OUTPUT_TOKENS: 2048,
  AI_MAX_RESPONSE_BYTES: 262144,
};

test('backend foundation', async (t) => {
  await t.test('uses only the configured trusted proxy hop count', () => {
    const defaultApp = createApp({
      env,
      logger: createLogger('silent'),
      getDatabaseStatus: () => 'connected',
    });
    const renderApp = createApp({
      env: { ...env, TRUST_PROXY_HOPS: 1 },
      logger: createLogger('silent'),
      getDatabaseStatus: () => 'connected',
    });

    assert.equal(defaultApp.get('trust proxy'), 0);
    assert.equal(renderApp.get('trust proxy'), 1);
  });

  await t.test('reports a healthy API and connected database', async () => {
    const app = createApp({
      env,
      logger: createLogger('silent'),
      getDatabaseStatus: () => 'connected',
    });

    const response = await request(app).get('/api/v1/health');

    assert.equal(response.status, 200);
    assert.deepEqual({
      success: response.body.success,
      status: response.body.data.status,
      environment: response.body.data.environment,
      database: response.body.data.database,
    }, {
      success: true,
      status: 'healthy',
      environment: 'test',
      database: 'connected',
    });
  });

  await t.test('reports a degraded API when the database is disconnected', async () => {
    const app = createApp({
      env,
      logger: createLogger('silent'),
      getDatabaseStatus: () => 'disconnected',
    });

    const response = await request(app).get('/api/v1/health');

    assert.equal(response.status, 503);
    assert.equal(response.body.success, false);
    assert.equal(response.body.data.database, 'disconnected');
  });

  await t.test('requires a Patchwork session on GitHub and review data APIs', async () => {
    const repository: AuthRepository = {
      createOAuthState: async () => undefined,
      consumeOAuthState: async () => false,
      findOrCreateUser: async () => {
        throw new Error('not used');
      },
      createSession: async () => undefined,
      findSession: async () => null,
      deleteSession: async () => undefined,
    };
    const app = createApp({
      env,
      logger: createLogger('silent'),
      getDatabaseStatus: () => 'connected',
      authService: new AuthService(env, repository),
    });

    const installationResponse = await request(app).get('/api/v1/github/installations');
    const reviewResponse = await request(app)
      .get('/api/v1/reviews/history/01234567-89ab-4cde-8fab-0123456789ab');
    const statusResponse = await request(app).get('/api/v1/github/status');

    assert.equal(installationResponse.status, 401);
    assert.equal(reviewResponse.status, 401);
    assert.equal(statusResponse.status, 200);
  });

  await t.test('exposes the history capability response header to configured browser origins', async () => {
    const app = createApp({
      env: { ...env, CORS_ORIGINS: 'https://frontend.example' },
      logger: createLogger('silent'),
      getDatabaseStatus: () => 'connected',
    });

    const response = await request(app)
      .get('/api/v1/health')
      .set('Origin', 'https://frontend.example');

    assert.equal(
      response.headers['access-control-expose-headers'],
      'x-review-history-capability',
    );
    assert.equal(response.headers['access-control-allow-origin'], 'https://frontend.example');
    assert.equal(response.headers['access-control-allow-credentials'], 'true');

    const unconfiguredOrigin = await request(app)
      .get('/api/v1/health')
      .set('Origin', 'https://other.example');
    assert.equal(unconfiguredOrigin.headers['access-control-allow-origin'], undefined);
  });

  await t.test('returns a consistent not-found response', async () => {
    const app = createApp({
      env,
      logger: createLogger('silent'),
      getDatabaseStatus: () => 'connected',
    });

    const response = await request(app).get('/api/v1/missing');

    assert.equal(response.status, 404);
    assert.equal(response.body.success, false);
    assert.equal(response.body.error.code, 'NOT_FOUND');
  });

  await t.test('returns consistent validation errors', async () => {
    const app = express();
    app.use(express.json());
    app.post(
      '/validation',
      validate({ body: z.object({ name: z.string().min(1) }) }),
      (_request, response) => response.json({ success: true }),
    );
    app.use(createErrorHandler(createLogger('silent'), false));

    const response = await request(app).post('/validation').send({ name: '' });

    assert.equal(response.status, 400);
    assert.equal(response.body.success, false);
    assert.equal(response.body.error.code, 'VALIDATION_ERROR');
    assert.ok(Array.isArray(response.body.error.details));
  });

  await t.test('hides internal details for unexpected production errors', async () => {
    const app = express();
    app.get('/error', () => {
      throw new Error('database credentials exposed internally');
    });
    app.use(createErrorHandler(createLogger('silent'), true));

    const response = await request(app).get('/error');

    assert.equal(response.status, 500);
    assert.deepEqual(response.body, {
      success: false,
      error: {
        code: 'INTERNAL_SERVER_ERROR',
        message: 'An unexpected error occurred',
      },
    });
  });
});
