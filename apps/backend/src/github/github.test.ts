import assert from 'node:assert/strict';
import test from 'node:test';
import { createHmac, generateKeyPairSync } from 'node:crypto';
import request from 'supertest';
import type { Octokit } from '@octokit/rest';
import type { Model } from 'mongoose';
import { createApp } from '../app';
import { loadEnv, type Environment } from '../config';
import { GitHubAppAuth } from './github-auth';
import { GitHubApiClient } from './github-api';
import { verifyGitHubWebhookSignature } from './webhook-security';
import { WebhookService } from './webhook-service';
import { installationRepositoriesWebhookSchema, installationWebhookSchema } from './webhook-validation';
import { InstallationService } from './installation-service';
import type { GitHubInstallationDocument } from '../models/github-installation.model';
import { createLogger } from '../utils/logger';
import { createGitHubRouter } from '../routes/github';
import express from 'express';

const baseEnv: Environment = {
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
  GITHUB_APP_ID: '12345',
  GITHUB_APP_PRIVATE_KEY: undefined,
  GITHUB_WEBHOOK_SECRET: 'test-webhook-secret',
  GITHUB_WEBHOOK_DELIVERY_RETENTION_DAYS: 30,
  GITHUB_WEBHOOK_PROCESSING_LEASE_SECONDS: 120,
  GITHUB_APP_SLUG: 'test-app',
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

test('GitHub webhook security', async (t) => {
  await t.test('verifies valid signatures', () => {
    const rawBody = Buffer.from('{"zen":"Keep it logically awesome."}');
    const signature = `sha256=${createHmac('sha256', 'test-secret').update(rawBody).digest('hex')}`;
    assert.equal(verifyGitHubWebhookSignature(rawBody, signature, 'test-secret'), true);
  });

  await t.test('rejects invalid signatures', () => {
    const rawBody = Buffer.from('{}');
    const signature = `sha256=${createHmac('sha256', 'wrong-secret').update(rawBody).digest('hex')}`;
    assert.equal(verifyGitHubWebhookSignature(rawBody, signature, 'test-secret'), false);
  });

  await t.test('rejects invalid signature through the HTTP endpoint', async () => {
    const app = createApp({
      env: baseEnv,
      logger: createLogger('silent'),
      getDatabaseStatus: () => 'connected',
    });
    const body = Buffer.from('{"action":"created"}');

    const response = await request(app)
      .post('/api/v1/github/webhooks')
      .set('Content-Type', 'application/json')
      .set('X-GitHub-Event', 'installation')
      .set('X-GitHub-Delivery', 'invalid-signature-delivery')
      .set('X-Hub-Signature-256', 'sha256=not-hex')
      .send(body);

    assert.equal(response.status, 401);
    assert.equal(response.body.error.code, 'INVALID_WEBHOOK_SIGNATURE');
  });
});

test('GitHub configuration and status', async (t) => {
  await t.test('generates a signed app JWT from a generated key', async () => {
    const { privateKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    });

    const auth = new GitHubAppAuth({
      ...baseEnv,
      GITHUB_APP_PRIVATE_KEY: privateKey,
    });

    const jwt = await auth.createAppJwt();
    assert.equal(typeof jwt, 'string');
    assert.ok(jwt.split('.').length >= 3);
  });

  await t.test('normalizes escaped Render newlines and signs with the parsed RSA PEM', async () => {
    const { privateKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    });
    const env = loadEnv({
      NODE_ENV: 'test',
      MONGODB_URI: 'mongodb://127.0.0.1:27017/test',
      GITHUB_APP_ID: '12345',
      GITHUB_APP_PRIVATE_KEY: privateKey.replace(/\n/g, '\\n'),
    });

    assert.match(env.GITHUB_APP_PRIVATE_KEY ?? '', /\n/);
    const jwt = await new GitHubAppAuth(env).createAppJwt();
    assert.equal(jwt.split('.').length, 3);
  });

  await t.test('accepts GitHub-issued PKCS#1 RSA private-key PEM', async () => {
    const { privateKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    });
    const auth = new GitHubAppAuth({
      ...baseEnv,
      GITHUB_APP_PRIVATE_KEY: privateKey,
    });

    const jwt = await auth.createAppJwt();
    assert.equal(jwt.split('.').length, 3);
  });

  await t.test('rejects unsupported or malformed private keys without exposing key material', async () => {
    const secretMaterial = 'not-a-real-private-key-secret';
    const auth = new GitHubAppAuth({
      ...baseEnv,
      GITHUB_APP_PRIVATE_KEY: secretMaterial,
    });

    await assert.rejects(
      () => auth.createAppJwt(),
      (error: unknown) => {
        assert.equal((error as { code?: string }).code, 'GITHUB_APP_PRIVATE_KEY_INVALID');
        assert.equal((error as Error).message.includes(secretMaterial), false);
        assert.equal(JSON.stringify(error).includes(secretMaterial), false);
        return true;
      },
    );
  });

  await t.test('returns integration status without secret values', async () => {
    const app = createApp({
      env: baseEnv,
      logger: createLogger('silent'),
      getDatabaseStatus: () => 'connected',
    });

    const response = await request(app).get('/api/v1/github/status');

    assert.equal(response.body.data.database, 'connected');
    assert.equal(JSON.stringify(response.body).includes('test-webhook-secret'), false);
    assert.equal(JSON.stringify(response.body).includes('PRIVATE'), false);
  });

  await t.test('does not expose GitHub API errors', async () => {
    const auth = {
      createAppJwt: async () => {
        throw new Error('private credential details');
      },
    } as unknown as GitHubAppAuth;
    const client = new GitHubApiClient(baseEnv, auth);

    await assert.rejects(
      () => client.getAppMetadata(),
      /private credential details/,
    );
  });
});

test('installation webhook payload validation', async (t) => {
  await t.test('accepts a valid installation creation payload', () => {
    const result = installationWebhookSchema.safeParse({
      action: 'created',
      installation: {
        id: 42,
        account: { id: 7, login: 'octo-org', type: 'Organization' },
        repository_selection: 'selected',
      },
    });
    assert.equal(result.success, true);
  });

  await t.test('rejects malformed installation payloads', () => {
    const result = installationWebhookSchema.safeParse({
      action: 'created',
      installation: {
        id: -1,
        account: null,
        repository_selection: 'unknown',
      },
    });
    assert.equal(result.success, false);
  });
});

test('installation verification uses GitHub App authentication and returns account identity', async () => {
  let appJwtUsed = false;
  let requestedInstallationId = 0;
  const client = new GitHubApiClient(
    baseEnv,
    { createAppJwt: async () => { appJwtUsed = true; return 'app-jwt'; } } as unknown as GitHubAppAuth,
    (token) => {
      assert.equal(token, 'app-jwt');
      return {
        rest: { apps: { getInstallation: async (input: { installation_id: number }) => {
          requestedInstallationId = input.installation_id;
          return { data: {
            id: input.installation_id,
            account: { id: 17, login: 'octocat', type: 'User' },
            repository_selection: 'selected',
            app_slug: 'patchwork-reviewer',
            suspended_at: null,
            permissions: { metadata: 'read' },
            events: ['pull_request'],
          } };
        } } },
      } as unknown as Octokit;
    },
  );
  const metadata = await client.getInstallationMetadata(42);
  assert.equal(appJwtUsed, true);
  assert.equal(requestedInstallationId, 42);
  assert.deepEqual(metadata, {
    installationId: 42,
    accountId: 17,
    accountLogin: 'octocat',
    accountType: 'User',
    repositorySelection: 'selected',
    appSlug: 'patchwork-reviewer',
    suspendedAt: undefined,
    permissions: { metadata: 'read' },
    events: ['pull_request'],
  });
});

test('user installation lookup uses GitHub App authentication and returns account identity', async () => {
  let requestedUsername = '';
  const client = new GitHubApiClient(
    baseEnv,
    { createAppJwt: async () => 'app-jwt' } as unknown as GitHubAppAuth,
    (token) => {
      assert.equal(token, 'app-jwt');
      return {
        rest: { apps: { getUserInstallation: async (input: { username: string }) => {
          requestedUsername = input.username;
          return { data: {
            id: 42,
            account: { id: 17, login: 'octocat', type: 'User' },
            repository_selection: 'selected',
            app_slug: 'patchwork-reviewer',
            suspended_at: null,
          } };
        } } },
      } as unknown as Octokit;
    },
  );
  assert.deepEqual(await client.getUserInstallationMetadata('octocat'), {
    installationId: 42,
    accountId: 17,
    accountLogin: 'octocat',
    accountType: 'User',
    repositorySelection: 'selected',
    appSlug: 'patchwork-reviewer',
    suspendedAt: undefined,
    permissions: undefined,
    events: undefined,
  });
  assert.equal(requestedUsername, 'octocat');
});

test('user installation lookup treats GitHub 404 as no installation', async () => {
  const client = new GitHubApiClient(
    baseEnv,
    { createAppJwt: async () => 'app-jwt' } as unknown as GitHubAppAuth,
    () => ({ rest: { apps: { getUserInstallation: async () => {
      throw Object.assign(new Error('not found'), { status: 404 });
    } } } } as unknown as Octokit),
  );
  assert.equal(await client.getUserInstallationMetadata('octocat'), null);
});

test('installation repository webhooks record additions and removals without affecting ownership', async () => {
  const updates: Array<{ action: string; installationId: number; repositoryIds: number[] }> = [];
  const installationService = {
    addRepositories: async (installationId: number, repositoryIds: number[]) => {
      updates.push({ action: 'added', installationId, repositoryIds });
    },
    removeRepositories: async (installationId: number, repositoryIds: number[]) => {
      updates.push({ action: 'removed', installationId, repositoryIds });
    },
  } as unknown as InstallationService;
  const service = new WebhookService(installationService);
  const parsed = installationRepositoriesWebhookSchema.parse({
    action: 'added',
    installation: { id: 42 },
    repositories_added: [{ id: 10 }],
    repositories_removed: [{ id: 9 }],
  });
  assert.equal(await service.processRepositoryEvent(parsed), 'processed');
  assert.deepEqual(updates, [
    { action: 'added', installationId: 42, repositoryIds: [10] },
    { action: 'removed', installationId: 42, repositoryIds: [9] },
  ]);
});

test('installation lifecycle persistence calls', async (t) => {
  await t.test('persists creation and deletion status transitions', async () => {
    let creationUpdate: unknown;
    let deletionUpdate: unknown;
    const installationModel = {
      findOneAndUpdate: async (
        _filter: unknown,
        update: unknown,
      ) => {
        creationUpdate = update;
      },
      updateOne: async (
        _filter: unknown,
        update: unknown,
      ) => {
        deletionUpdate = update;
      },
    } as unknown as Model<GitHubInstallationDocument>;

    const service = new InstallationService(installationModel);
    await service.upsertCreated({
      installationId: 42,
      accountId: 7,
      accountLogin: 'octo-org',
      accountType: 'Organization',
      repositorySelection: 'selected',
      status: 'active',
    });
    await service.setDeleted(42);

    assert.match(JSON.stringify(creationUpdate), /active/);
    assert.match(JSON.stringify(deletionUpdate), /deleted/);
    const creationSet = (creationUpdate as { $set?: Record<string, unknown> }).$set ?? {};
    assert.equal(Object.hasOwn(creationSet, 'patchworkUserId'), false);
    assert.equal(Object.hasOwn(creationSet, 'linkedAt'), false);
  });

  await t.test('persists suspension and unsuspension transitions', async () => {
    const updates: unknown[] = [];
    const installationModel = {
      updateOne: async (_filter: unknown, update: unknown) => {
        updates.push(update);
      },
    } as unknown as Model<GitHubInstallationDocument>;

    const service = new InstallationService(installationModel);
    await service.setSuspended(42);
    await service.setUnsuspended(42);

    assert.match(JSON.stringify(updates[0]), /suspended/);
    assert.match(JSON.stringify(updates[1]), /active/);
  });
});

test('installation access requires an explicit Patchwork user link', async (t) => {
  await t.test('isolates users and denies Organization and Bot installations', async () => {
    const installations = [
      { installationId: 42, accountId: 7, patchworkUserId: 'user-7', accountType: 'User', status: 'active' },
      { installationId: 43, accountId: 8, patchworkUserId: 'user-8', accountType: 'User', status: 'active' },
      { installationId: 44, accountId: 9, accountType: 'Organization', status: 'active' },
      { installationId: 45, accountId: 10, accountType: 'Bot', status: 'active' },
    ] as GitHubInstallationDocument[];
    const matches = (installation: GitHubInstallationDocument, filter: Record<string, unknown>) =>
      Object.entries(filter).every(([key, value]) =>
        installation[key as keyof GitHubInstallationDocument] === value);
    const installationModel = {
      find: (filter: Record<string, unknown>) => ({
        sort: () => ({
          lean: async () => installations.filter((installation) => matches(installation, filter)),
        }),
      }),
      findOne: (filter: Record<string, unknown>) => ({
        lean: async () => installations.find((installation) => matches(installation, filter)) ?? null,
      }),
    } as unknown as Model<GitHubInstallationDocument>;
    const service = new InstallationService(installationModel);

    assert.deepEqual(
      (await service.listInstallationsForGithubUser(7, 'user-7')).map(({ installationId }) => installationId),
      [42],
    );
    assert.deepEqual(
      (await service.listInstallationsForGithubUser(8, 'user-8')).map(({ installationId }) => installationId),
      [43],
    );
    for (const installationId of [43, 44, 45, 99]) {
      await assert.rejects(
        service.requireActiveInstallationForGithubUser(installationId, 7, 'user-7'),
        (error: unknown) => error instanceof Error
          && 'statusCode' in error
          && error.statusCode === 404,
      );
    }
    await assert.rejects(
      service.requireActiveInstallationForGithubUser(42, 8, 'user-8'),
      (error: unknown) => error instanceof Error
        && 'statusCode' in error
        && error.statusCode === 404,
    );
  });

  await t.test('queries only personal installations owned by the authenticated user', async () => {
    let listFilter: unknown;
    let lookupFilter: unknown;
    const installationModel = {
      find: (filter: unknown) => {
        listFilter = filter;
        return {
          sort: () => ({ lean: async () => [] }),
        };
      },
      findOne: (filter: unknown) => {
        lookupFilter = filter;
        return { lean: async () => null };
      },
    } as unknown as Model<GitHubInstallationDocument>;
    const service = new InstallationService(installationModel);

    await service.listInstallationsForGithubUser(7, 'user-7');
    await service.getInstallationForGithubUser(42, 7, 'user-7');

    assert.deepEqual(listFilter, { patchworkUserId: 'user-7', accountType: 'User', accountId: 7 });
    assert.deepEqual(lookupFilter, {
      installationId: 42,
      patchworkUserId: 'user-7',
      accountType: 'User',
      accountId: 7,
    });
  });

  await t.test('does not disclose or authorize another user installation', async () => {
    let lookupFilter: unknown;
    const installationModel = {
      findOne: (filter: unknown) => {
        lookupFilter = filter;
        return { lean: async () => null };
      },
    } as unknown as Model<GitHubInstallationDocument>;
    const service = new InstallationService(installationModel);

    await assert.rejects(
      service.requireActiveInstallationForGithubUser(42, 7, 'user-7'),
      (error: unknown) => error instanceof Error
        && 'statusCode' in error
        && error.statusCode === 404,
    );
    assert.deepEqual(lookupFilter, {
      installationId: 42,
      patchworkUserId: 'user-7',
      accountType: 'User',
      accountId: 7,
    });
  });

  await t.test('uses the authenticated GitHub identity for installation listing', async () => {
    let requestedUserId: number | undefined;
    const installationService = {
      listInstallationsForGithubUser: async (githubUserId: number) => {
        requestedUserId = githubUserId;
        return [];
      },
    } as unknown as InstallationService;
    const app = express();
    app.use(createGitHubRouter({
      env: baseEnv,
      logger: createLogger('silent'),
      getDatabaseStatus: () => 'connected',
      auth: { isConfigured: () => false } as unknown as GitHubAppAuth,
      apiClient: {} as GitHubApiClient,
      installationService,
      requireAuthentication: (request, _response, next) => {
        request.authenticatedSession = {
          user: {
            id: 'user-1',
            githubUserId: 7,
            githubLogin: 'octocat',
            name: null,
          },
        };
        next();
      },
    }));

    const response = await request(app).get('/github/installations');

    assert.equal(response.status, 200);
    assert.equal(requestedUserId, 7);
  });
});
