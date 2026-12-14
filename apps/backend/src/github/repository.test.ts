import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import request from 'supertest';
import type { Model } from 'mongoose';
import type { Environment } from '../config';
import { createErrorHandler } from '../middleware/error-handler';
import { notFoundHandler } from '../middleware/not-found';
import { createGitHubRouter } from '../routes/github';
import { GitHubAppAuth } from './github-auth';
import { GitHubApiClient, normalizeRepository } from './github-api';
import { mapGitHubApiError } from './github-errors';
import { InstallationService } from './installation-service';
import type { GitHubInstallationDocument } from '../models/github-installation.model';
import type { Octokit } from '@octokit/rest';
import { repositoryPaginationSchema } from './repository-validation';
import { createLogger } from '../utils/logger';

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
  GITHUB_APP_ID: '12345',
  GITHUB_APP_PRIVATE_KEY: 'test-private-key',
  GITHUB_WEBHOOK_SECRET: 'test-secret',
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

const rawRepository = {
  id: 100,
  name: 'reviewer',
  full_name: 'octo-org/reviewer',
  owner: {
    id: 7,
    login: 'octo-org',
    type: 'Organization',
  },
  description: 'Review service',
  default_branch: 'main',
  private: true,
  visibility: 'private',
  url: 'https://api.github.com/repos/octo-org/reviewer',
  html_url: 'https://github.com/octo-org/reviewer',
  language: 'TypeScript',
  fork: false,
  archived: false,
  permissions: {
    admin: false,
    push: true,
    pull: true,
  },
};

test('repository metadata normalization', () => {
  const repository = normalizeRepository(rawRepository);

  assert.deepEqual(repository, {
    id: 100,
    name: 'reviewer',
    fullName: 'octo-org/reviewer',
    owner: {
      id: 7,
      login: 'octo-org',
      type: 'Organization',
    },
    description: 'Review service',
    defaultBranch: 'main',
    visibility: 'private',
    url: 'https://api.github.com/repos/octo-org/reviewer',
    htmlUrl: 'https://github.com/octo-org/reviewer',
    language: 'TypeScript',
    isFork: false,
    isArchived: false,
    permissions: {
      admin: false,
      push: true,
      pull: true,
    },
  });
});

test('repository pagination validation', async (t) => {
  await t.test('accepts valid pagination and filters', () => {
    const result = repositoryPaginationSchema.parse({
      page: '2',
      per_page: '50',
      q: 'review',
      visibility: 'private',
    });
    assert.deepEqual(result, {
      page: 2,
      per_page: 50,
      q: 'review',
      visibility: 'private',
    });
  });

  await t.test('rejects page zero', () => {
    const result = repositoryPaginationSchema.safeParse({ page: 0 });
    assert.equal(result.success, false);
  });

  await t.test('rejects oversized page sizes', () => {
    const result = repositoryPaginationSchema.safeParse({ per_page: 101 });
    assert.equal(result.success, false);
  });
});

test('repository routes validate installation state', async (t) => {
  const logger = createLogger('silent');
  const auth = new GitHubAppAuth(env);
  const apiClient = {
    listRepositories: async () => ({
      repositories: [normalizeRepository(rawRepository)],
      pagination: {
        page: 1,
        perPage: 30,
        totalCount: 1,
        hasNextPage: false,
      },
    }),
    getRepository: async () => normalizeRepository(rawRepository),
  } as unknown as GitHubApiClient;

  const createRouterApp = (status: 'active' | 'suspended' | 'deleted') => {
    const installationModel = {
      findOne: (filter: { accountType?: string; accountId?: number }) => ({
        lean: async () => filter.accountType === 'User' && filter.accountId === 7 ? ({
          installationId: 42,
          status,
          accountId: 7,
          accountLogin: 'octocat',
          accountType: 'User',
          repositorySelection: 'selected',
        }) : null,
      }),
    } as unknown as Model<GitHubInstallationDocument>;
    const installationService = new InstallationService(installationModel);
    const app = express();
    app.use('/api/v1', createGitHubRouter({
      env,
      logger,
      getDatabaseStatus: () => 'connected',
      auth,
      apiClient,
      installationService,
      requireAuthentication: (request, _response, next) => {
        request.authenticatedSession = {
          user: {
            id: 'test-user',
            githubUserId: 7,
            githubLogin: 'octocat',
            name: null,
          },
        };
        next();
      },
    }));
    app.use(notFoundHandler);
    app.use(createErrorHandler(logger, false));
    return app;
  };

  await t.test('lists repositories for an active installation', async () => {
    const response = await request(createRouterApp('active'))
      .get('/api/v1/github/installations/42/repositories?page=1&per_page=30');

    assert.equal(response.status, 200, JSON.stringify(response.body));
    assert.equal(response.body.success, true);
    assert.equal(response.body.data.repositories[0].fullName, 'octo-org/reviewer');
  });

  await t.test('rejects suspended installations', async () => {
    const response = await request(createRouterApp('suspended'))
      .get('/api/v1/github/installations/42/repositories');

    assert.equal(response.status, 409);
    assert.equal(response.body.error.code, 'GITHUB_INSTALLATION_SUSPENDED');
  });

  await t.test('rejects deleted installations', async () => {
    const response = await request(createRouterApp('deleted'))
      .get('/api/v1/github/installations/42/repositories');

    assert.equal(response.status, 410);
    assert.equal(response.body.error.code, 'GITHUB_INSTALLATION_DELETED');
  });

  await t.test('rejects invalid pagination', async () => {
    const response = await request(createRouterApp('active'))
      .get('/api/v1/github/installations/42/repositories?page=0&per_page=101');

    assert.equal(response.status, 400);
    assert.equal(response.body.error.code, 'VALIDATION_ERROR');
  });

  await t.test('retrieves repository metadata', async () => {
    const response = await request(createRouterApp('active'))
      .get('/api/v1/github/installations/42/repositories/octo-org/reviewer');

    assert.equal(response.status, 200);
    assert.equal(response.body.data.fullName, 'octo-org/reviewer');
  });

  await t.test('does not return sensitive values', async () => {
    const response = await request(createRouterApp('active'))
      .get('/api/v1/github/installations/42/repositories');
    const serialized = JSON.stringify(response.body);

    assert.equal(serialized.includes('test-private-key'), false);
    assert.equal(serialized.includes('test-secret'), false);
  });
});

test('mocked repository API operations', async (t) => {
  await t.test('paginates installation repositories', async () => {
    const auth = {
      getInstallationAccessToken: async (installationId: number) => {
        assert.equal(installationId, 42);
        return 'installation-token';
      },
      clearInstallationToken: () => undefined,
    } as unknown as GitHubAppAuth;
    const octokit = {
      rest: {
        apps: {
          listReposAccessibleToInstallation: async (parameters: unknown) => {
            assert.deepEqual(parameters, { page: 2, per_page: 50 });
            return {
              data: {
                total_count: 75,
                repositories: [rawRepository],
              },
            };
          },
        },
      },
    } as unknown as Octokit;
    const client = new GitHubApiClient(env, auth, () => octokit);

    const page = await client.listRepositories(42, 2, 50);

    assert.equal(page.repositories.length, 1);
    assert.equal(page.pagination.page, 2);
    assert.equal(page.pagination.perPage, 50);
    assert.equal(page.pagination.totalCount, 75);
    assert.equal(page.pagination.hasNextPage, false);
  });

  await t.test('clears and refreshes a rejected installation token once', async () => {
    let cleared = 0;
    let calls = 0;
    const auth = {
      getInstallationAccessToken: async () => 'installation-token',
      clearInstallationToken: () => {
        cleared += 1;
      },
    } as unknown as GitHubAppAuth;
    const octokit = {
      rest: {
        apps: {
          listReposAccessibleToInstallation: async () => {
            calls += 1;
            if (calls === 1) throw { status: 401 };
            return {
              data: {
                total_count: 1,
                repositories: [rawRepository],
              },
            };
          },
        },
      },
    } as unknown as Octokit;
    const client = new GitHubApiClient(env, auth, () => octokit);

    const page = await client.listRepositories(42, 1, 30);

    assert.equal(page.repositories.length, 1);
    assert.equal(cleared, 1);
  });

  await t.test('preserves safe upstream diagnostics when repository listing fails', async () => {
    const auth = {
      getInstallationAccessToken: async () => 'installation-token',
      clearInstallationToken: () => undefined,
    } as unknown as GitHubAppAuth;
    const upstreamError = Object.assign(new Error('GitHub request failed'), {
      status: 500,
      code: 'INTERNAL_SERVER_ERROR',
      response: {
        data: { message: 'Upstream temporarily failed; token=ghp_abcdefghijklmnop123456' },
        headers: {},
      },
    });
    const octokit = {
      rest: {
        apps: {
          listReposAccessibleToInstallation: async () => { throw upstreamError; },
        },
      },
    } as unknown as Octokit;
    const client = new GitHubApiClient(env, auth, () => octokit);

    await assert.rejects(
      () => client.listRepositories(42, 1, 30),
      (error: unknown) => {
        assert.equal((error as { code: string }).code, 'GITHUB_API_UNAVAILABLE');
        assert.deepEqual((error as { details: unknown }).details, {
          upstreamStatus: 500,
          upstreamMessage: 'Upstream temporarily failed; token=[REDACTED]',
          upstreamCode: 'INTERNAL_SERVER_ERROR',
          stage: 'github-request',
        });
        return true;
      },
    );
  });

  await t.test('retrieves normalized repository metadata', async () => {
    const auth = {
      getInstallationAccessToken: async () => 'installation-token',
      clearInstallationToken: () => undefined,
    } as unknown as GitHubAppAuth;
    const octokit = {
      rest: {
        repos: {
          get: async (parameters: unknown) => {
            assert.deepEqual(parameters, {
              owner: 'octo-org',
              repo: 'reviewer',
            });
            return { data: rawRepository };
          },
        },
      },
    } as unknown as Octokit;
    const client = new GitHubApiClient(env, auth, () => octokit);

    const repository = await client.getRepository(42, 'octo-org', 'reviewer');
    assert.equal(repository.fullName, 'octo-org/reviewer');
  });

  await t.test('filters across source pages and reports filtered pagination honestly', async () => {
    const sourcePages = [
      [
        repositoryFixture(201, 'octo-org/match-alpha', 'private'),
        repositoryFixture(202, 'octo-org/other', 'private'),
      ],
      [
        repositoryFixture(203, 'octo-org/match-beta', 'private'),
        repositoryFixture(204, 'octo-org/match-public', 'public'),
      ],
      [
        repositoryFixture(205, 'octo-org/match-delta', 'private'),
      ],
    ];
    const requestedPages: number[] = [];
    const auth = {
      getInstallationAccessToken: async () => 'installation-token',
      clearInstallationToken: () => undefined,
    } as unknown as GitHubAppAuth;
    const octokit = {
      rest: {
        apps: {
          listReposAccessibleToInstallation: async (parameters: { page: number }) => {
            requestedPages.push(parameters.page);
            return {
              data: {
                total_count: 5,
                repositories: sourcePages[parameters.page - 1] ?? [],
              },
            };
          },
        },
      },
    } as unknown as Octokit;
    const client = new GitHubApiClient(env, auth, () => octokit);

    const result = await client.listRepositories(42, 2, 1, 'match', 'private');

    assert.deepEqual(requestedPages, [1, 2, 3]);
    assert.deepEqual(result.repositories.map((repository) => repository.fullName), [
      'octo-org/match-beta',
    ]);
    assert.equal(result.pagination.totalCount, null);
    assert.equal(result.pagination.hasNextPage, true);
    assert.equal(result.pagination.sourcePagesScanned, 3);
  });

  await t.test('returns exact count and no next page after filtered source is exhausted', async () => {
    const sourcePages = [
      [
        repositoryFixture(301, 'octo-org/match-one', 'private'),
        repositoryFixture(302, 'octo-org/other', 'private'),
      ],
      [
        repositoryFixture(303, 'octo-org/match-two', 'private'),
        repositoryFixture(304, 'octo-org/match-three', 'private'),
      ],
    ];
    const auth = {
      getInstallationAccessToken: async () => 'installation-token',
      clearInstallationToken: () => undefined,
    } as unknown as GitHubAppAuth;
    const octokit = {
      rest: {
        apps: {
          listReposAccessibleToInstallation: async (parameters: { page: number }) => ({
            data: {
              total_count: 4,
              repositories: sourcePages[parameters.page - 1] ?? [],
            },
          }),
        },
      },
    } as unknown as Octokit;
    const client = new GitHubApiClient(env, auth, () => octokit);

    const result = await client.listRepositories(42, 2, 2, 'match', 'private');

    assert.deepEqual(result.repositories.map((repository) => repository.fullName), [
      'octo-org/match-three',
    ]);
    assert.equal(result.pagination.totalCount, 3);
    assert.equal(result.pagination.hasNextPage, false);
    assert.equal(result.pagination.sourcePagesScanned, 2);
  });

  await t.test('marks filtered pagination unknown when the scan limit is reached', async () => {
    let pagesFetched = 0;
    const auth = {
      getInstallationAccessToken: async () => 'installation-token',
      clearInstallationToken: () => undefined,
    } as unknown as GitHubAppAuth;
    const octokit = {
      rest: {
        apps: {
          listReposAccessibleToInstallation: async () => {
            pagesFetched += 1;
            return {
              data: {
                total_count: 2000,
                repositories: [repositoryFixture(pagesFetched, `octo-org/other-${pagesFetched}`, 'private')],
              },
            };
          },
        },
      },
    } as unknown as Octokit;
    const client = new GitHubApiClient(env, auth, () => octokit);

    const result = await client.listRepositories(42, 1, 1, 'no-match');

    assert.equal(pagesFetched, 1000);
    assert.equal(result.repositories.length, 0);
    assert.equal(result.pagination.totalCount, null);
    assert.equal(result.pagination.hasNextPage, null);
    assert.equal(result.pagination.sourcePagesScanned, 1000);
  });
});

test('GitHub API error normalization', async (t) => {
  await t.test('maps rate limits to a 429', () => {
    const error = {
      status: 403,
      response: {
        headers: { 'x-ratelimit-remaining': '0', 'retry-after': '30' },
      },
    };
    const mapped = mapGitHubApiError(error, 'repository-list');

    assert.equal(mapped.statusCode, 429);
    assert.equal(mapped.code, 'GITHUB_RATE_LIMITED');
  });

  await t.test('maps authentication failures safely', () => {
    const mapped = mapGitHubApiError({ status: 401 }, 'repository');
    assert.equal(mapped.statusCode, 502);
    assert.equal(mapped.code, 'GITHUB_AUTH_ERROR');
  });

  await t.test('maps permission failures safely', () => {
    const mapped = mapGitHubApiError({ status: 403 }, 'repository');
    assert.equal(mapped.statusCode, 502);
    assert.equal(mapped.code, 'GITHUB_PERMISSION_ERROR');
  });

  await t.test('maps network failures safely', () => {
    const mapped = mapGitHubApiError(new Error('ECONNRESET'), 'repository');
    assert.equal(mapped.statusCode, 502);
    assert.equal(mapped.code, 'GITHUB_API_UNAVAILABLE');
  });
});

function repositoryFixture(
  id: number,
  fullName: string,
  visibility: 'public' | 'private',
) {
  const [owner, name] = fullName.split('/');
  return {
    ...rawRepository,
    id,
    name,
    full_name: fullName,
    owner: { ...rawRepository.owner, login: owner },
    private: visibility === 'private',
    visibility,
  };
}
