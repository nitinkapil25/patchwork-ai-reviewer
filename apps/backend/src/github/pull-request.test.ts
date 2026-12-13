import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import request from 'supertest';
import type { Model } from 'mongoose';
import type { Octokit } from '@octokit/rest';
import type { Environment } from '../config';
import type { GitHubInstallationDocument } from '../models/github-installation.model';
import type {
  CodeAnalyzerExecution,
} from '../agents/code-analyzer/code-analyzer-schema';
import type { CodeAnalyzerInput, CodeAnalyzerRunner } from '../agents/code-analyzer/code-analyzer-service';
import type { BugDetectionExecution } from '../agents/bug-detection/bug-detection-schema';
import type { BugDetectionRunner } from '../agents/bug-detection/bug-detection-service';
import type { SecurityAnalysisExecution } from '../agents/security-analysis/security-analysis-schema';
import type { SecurityAnalysisRunner } from '../agents/security-analysis/security-analysis-service';
import {
  ReviewHistoryService,
  type NewReviewHistoryRecord,
  type ReviewHistoryRepository,
  type StoredReviewHistoryRecord,
} from '../review-history/review-history-service';
import { createErrorHandler } from '../middleware/error-handler';
import { notFoundHandler } from '../middleware/not-found';
import { createGitHubRouter } from '../routes/github';
import { createCodeAnalysisRouter } from '../routes/code-analysis';
import { REVIEW_HISTORY_CAPABILITY_HEADER } from '../routes/review-history';
import { createLogger } from '../utils/logger';
import { GitHubAppAuth } from './github-auth';
import { GitHubApiClient, normalizePullRequest, normalizePullRequestFile } from './github-api';
import { InstallationService } from './installation-service';
import type { RepositoryMetadata } from './types';
import { AppError } from '../utils/errors';
import {
  pullRequestFilesQuerySchema,
  pullRequestListQuerySchema,
} from './pull-request-validation';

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

const repository: RepositoryMetadata = {
  id: 100,
  name: 'reviewer',
  fullName: 'octo-org/reviewer',
  owner: { id: 7, login: 'octo-org', type: 'Organization' },
  description: 'Repository description',
  defaultBranch: 'main',
  visibility: 'private',
  url: 'https://api.github.com/repos/octo-org/reviewer',
  htmlUrl: 'https://github.com/octo-org/reviewer',
  language: 'TypeScript',
  isFork: false,
  isArchived: false,
  permissions: { pull: true },
};

const rawRepository = {
  id: repository.id,
  name: repository.name,
  full_name: repository.fullName,
  owner: repository.owner,
  description: repository.description,
  default_branch: repository.defaultBranch,
  private: true,
  visibility: repository.visibility,
  url: repository.url,
  html_url: repository.htmlUrl,
  language: repository.language,
  fork: false,
  archived: false,
  permissions: { pull: true },
};

const rawPullRequest = {
  number: 12,
  title: 'Improve validation',
  body: 'Adds input validation.',
  state: 'open',
  user: { id: 8, login: 'octocat', type: 'User' },
  head: { ref: 'feature/validation', sha: 'a'.repeat(40) },
  base: { ref: 'main', sha: 'b'.repeat(40) },
  created_at: '2026-11-28T10:00:00Z',
  updated_at: '2026-11-28T11:00:00Z',
  closed_at: null,
  merged_at: null,
  draft: true,
  merged: false,
  mergeable: null,
  additions: 5,
  deletions: 2,
  changed_files: 3,
  html_url: 'https://github.com/octo-org/reviewer/pull/12',
  labels: [{ name: 'bug', color: 'ff0000' }],
  assignees: [{ id: 9, login: 'octo-assignee', type: 'User' }],
  diff_url: 'https://sensitive.example/diff',
  patch_url: 'https://sensitive.example/patch',
};

function createAuth(overrides: Partial<GitHubAppAuth> = {}): GitHubAppAuth {
  return {
    getInstallationAccessToken: async () => 'installation-token',
    clearInstallationToken: () => undefined,
    ...overrides,
  } as unknown as GitHubAppAuth;
}

function createMockOctokit(rest: Record<string, unknown>): Octokit {
  return { rest } as unknown as Octokit;
}

function repositoryGet(rest: Record<string, unknown>) {
  return {
    ...rest,
    repos: {
      get: async () => ({ data: rawRepository }),
      ...(rest.repos as Record<string, unknown> | undefined),
    },
  };
}

class RouteHistoryRepository implements ReviewHistoryRepository {
  readonly records = new Map<string, StoredReviewHistoryRecord>();
  failInsert = false;

  async insert(record: NewReviewHistoryRecord): Promise<StoredReviewHistoryRecord> {
    if (this.failInsert) throw new Error('test persistence failure');
    if (this.records.has(record.reviewId)) {
      throw Object.assign(new Error('duplicate key'), { code: 11000 });
    }
    const now = new Date();
    const saved = { ...record, createdAt: now, updatedAt: now };
    this.records.set(record.reviewId, saved);
    return saved;
  }

  async findByReviewId(
    reviewId: string,
    ownerUserId: string,
  ): Promise<StoredReviewHistoryRecord | null> {
    const record = this.records.get(reviewId);
    return record?.ownerUserId === ownerUserId ? record : null;
  }

  async findByReviewIds(
    reviewIds: string[],
    ownerUserId: string,
  ): Promise<StoredReviewHistoryRecord[]> {
    return reviewIds.flatMap((reviewId) => {
      const record = this.records.get(reviewId);
      return record?.ownerUserId === ownerUserId ? [record] : [];
    });
  }

  async deleteByReviewIdAndCapabilityHash(
    reviewId: string,
    ownerUserId: string,
    capabilityHash: string,
  ): Promise<boolean> {
    const record = this.records.get(reviewId);
    if (!record || record.ownerUserId !== ownerUserId || record.capabilityHash !== capabilityHash) return false;
    return this.records.delete(reviewId);
  }
}

function createRouteApp(
  status: 'active' | 'suspended' | 'deleted',
  apiClient: Partial<GitHubApiClient>,
  codeAnalyzer?: CodeAnalyzerRunner,
  bugDetection?: BugDetectionRunner,
  securityAnalysis?: SecurityAnalysisRunner,
  reviewHistory?: ReviewHistoryService,
  authenticatedUser: {
    id: string;
    githubUserId: number;
    githubLogin: string;
    name: string | null;
  } = {
    id: 'test-user',
    githubUserId: 7,
    githubLogin: 'octocat',
    name: null,
  },
) {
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
  const logger = createLogger('silent');
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  const installationService = new InstallationService(installationModel);
  app.use('/api/v1', createGitHubRouter({
    env,
    logger,
    getDatabaseStatus: () => 'connected',
    auth: new GitHubAppAuth(env),
    apiClient: apiClient as GitHubApiClient,
    installationService,
    requireAuthentication: (request, _response, next) => {
      request.authenticatedSession = { user: authenticatedUser };
      next();
    },
  }));
  app.use('/api/v1/reviews', createCodeAnalysisRouter({
    env,
    apiClient: apiClient as GitHubApiClient,
    installationService,
    codeAnalyzer,
    bugDetection,
    securityAnalysis,
    reviewHistory: reviewHistory ?? new ReviewHistoryService(new RouteHistoryRepository()),
    requireAuthentication: (request, _response, next) => {
      request.authenticatedSession = { user: authenticatedUser };
      next();
    },
  }));
  app.use(notFoundHandler);
  app.use(createErrorHandler(logger, false));
  return app;
}

function emptyCodeAnalyzerExecution(
  status: 'complete' | 'partial' | 'failed' = 'complete',
  failureCode?: string,
): CodeAnalyzerExecution {
  return {
    agentId: 'code-analyzer',
    status,
    provider: 'mock-provider',
    model: 'mock-model',
    durationMs: 1,
    attempts: 1,
    findingCount: 0,
    validFindingCount: 0,
    invalidFindingCount: 0,
    inputBytes: 1200,
    findings: [],
    invalidFindings: [],
    ...(failureCode ? { failureCode } : {}),
  };
}

function emptyBugDetectionExecution(
  status: 'complete' | 'partial' | 'failed' = 'complete',
  failureCode?: string,
): BugDetectionExecution {
  return {
    agentId: 'bug-detection',
    status,
    provider: 'mock-provider',
    model: 'mock-model',
    durationMs: 1,
    attempts: 1,
    findingCount: 0,
    validFindingCount: 0,
    invalidFindingCount: 0,
    duplicateFindingCount: 0,
    inputBytes: 1200,
    findings: [],
    invalidFindings: [],
    ...(failureCode ? { failureCode } : {}),
  };
}

function emptySecurityExecution(
  status: 'complete' | 'partial' | 'failed' = 'complete',
  failureCode?: string,
): SecurityAnalysisExecution {
  return {
    agentId: 'security-analysis',
    status,
    provider: 'mock-provider',
    model: 'mock-model',
    durationMs: 1,
    attempts: 1,
    findingCount: 0,
    validFindingCount: 0,
    invalidFindingCount: 0,
    duplicateFindingCount: 0,
    inputBytes: 1200,
    findings: [],
    invalidFindings: [],
    ...(failureCode ? { failureCode } : {}),
  };
}

test('pull request query validation', async (t) => {
  await t.test('provides defaults and accepts supported filters', () => {
    assert.deepEqual(pullRequestListQuerySchema.parse({}), {
      page: 1,
      per_page: 30,
      state: 'open',
      sort: 'created',
      direction: 'desc',
    });
    assert.deepEqual(pullRequestListQuerySchema.parse({
      page: '2',
      per_page: '50',
      state: 'closed',
      sort: 'updated',
      direction: 'asc',
    }), {
      page: 2,
      per_page: 50,
      state: 'closed',
      sort: 'updated',
      direction: 'asc',
    });
  });

  await t.test('rejects invalid pagination and filters', () => {
    assert.equal(pullRequestListQuerySchema.safeParse({ page: 0 }).success, false);
    assert.equal(pullRequestListQuerySchema.safeParse({ per_page: 101 }).success, false);
    assert.equal(pullRequestListQuerySchema.safeParse({ state: 'merged' }).success, false);
    assert.equal(pullRequestListQuerySchema.safeParse({ sort: 'unknown' }).success, false);
  });

  await t.test('validates changed-file pagination with the shared limits', () => {
    assert.deepEqual(pullRequestFilesQuerySchema.parse({}), { page: 1, per_page: 30 });
    assert.deepEqual(pullRequestFilesQuerySchema.parse({ page: '4', per_page: '100' }), {
      page: 4,
      per_page: 100,
    });
    assert.equal(pullRequestFilesQuerySchema.safeParse({ page: 0 }).success, false);
    assert.equal(pullRequestFilesQuerySchema.safeParse({ per_page: 101 }).success, false);
  });
});

const rawPullRequestFile = {
  filename: 'src/feature.ts',
  previous_filename: 'src/old-feature.ts',
  status: 'renamed',
  additions: 3,
  deletions: 1,
  changes: 4,
  sha: 'c'.repeat(40),
  contents_url: 'https://api.github.com/repos/octo-org/reviewer/contents/src/feature.ts',
  raw_url: 'https://github.com/octo-org/reviewer/raw/feature/src/feature.ts',
  patch: '@@ -1 +1,3 @@\n+new',
  url: 'https://api.github.com/repos/octo-org/reviewer/pulls/12/files',
  token: 'must-not-be-exposed',
};

test('changed-file normalization', async (t) => {
  await t.test('normalizes rename metadata and excludes unapproved API fields', () => {
    const file = normalizePullRequestFile(rawPullRequestFile);
    assert.equal(file.filename, rawPullRequestFile.filename);
    assert.equal(file.previousFilename, rawPullRequestFile.previous_filename);
    assert.equal(file.status, 'renamed');
    assert.equal(file.patchAvailable, true);
    assert.equal(file.patch, rawPullRequestFile.patch);
    assert.equal(JSON.stringify(file).includes('must-not-be-exposed'), false);
    assert.equal(JSON.stringify(file).includes('"url"'), false);
  });

  await t.test('represents patches omitted by GitHub explicitly', () => {
    const { patch: _patch, ...withoutPatch } = rawPullRequestFile;
    const file = normalizePullRequestFile(withoutPatch);
    assert.equal(file.patch, null);
    assert.equal(file.patchAvailable, false);
    assert.equal(file.patchOmittedReason, 'not_provided_by_github');
    assert.equal(file.isBinary, null);
  });

  await t.test('preserves supported file statuses', () => {
    for (const status of ['added', 'modified', 'removed', 'renamed', 'copied', 'changed', 'unchanged'] as const) {
      assert.equal(normalizePullRequestFile({
        ...rawPullRequestFile,
        status,
      }).status, status);
    }
  });

  await t.test('rejects malformed GitHub file responses', () => {
    assert.throws(
      () => normalizePullRequestFile({ ...rawPullRequestFile, changes: -1 }),
      (error: unknown) => typeof error === 'object'
        && error !== null
        && 'code' in error
        && error.code === 'GITHUB_API_INVALID_RESPONSE',
    );
  });
});

test('pull request metadata normalization', () => {
  const normalized = normalizePullRequest(rawPullRequest, repository);

  assert.deepEqual(normalized, {
    number: 12,
    title: 'Improve validation',
    body: 'Adds input validation.',
    state: 'open',
    author: { id: 8, login: 'octocat', type: 'User' },
    head: { branch: 'feature/validation', sha: 'a'.repeat(40) },
    base: { branch: 'main', sha: 'b'.repeat(40) },
    createdAt: '2026-11-28T10:00:00Z',
    updatedAt: '2026-11-28T11:00:00Z',
    closedAt: null,
    mergedAt: null,
    draft: true,
    merged: false,
    mergeable: null,
    additions: 5,
    deletions: 2,
    changedFiles: 3,
    repository: {
      id: 100,
      name: 'reviewer',
      fullName: 'octo-org/reviewer',
      htmlUrl: 'https://github.com/octo-org/reviewer',
    },
    htmlUrl: 'https://github.com/octo-org/reviewer/pull/12',
    labels: [{ name: 'bug', color: 'ff0000' }],
    assignees: [{ id: 9, login: 'octo-assignee' }],
  });
});

test('pull request routes', async (t) => {
  const apiClient = {
    listPullRequests: async (
      _installationId: number,
      _owner: string,
      _repo: string,
      options: {
        page: number;
        perPage: number;
        state: 'open' | 'closed' | 'all';
        sort: 'created' | 'updated' | 'popularity' | 'long-running';
        direction: 'asc' | 'desc';
      },
    ) => ({
      pullRequests: [normalizePullRequest(rawPullRequest, repository)],
      pagination: {
        page: options.page,
        perPage: options.perPage,
        totalCount: null,
        hasNextPage: true,
      },
    }),
    getPullRequest: async () => normalizePullRequest(rawPullRequest, repository),
    getPullRequestFiles: async () => ({
      files: [normalizePullRequestFile({
        ...rawPullRequestFile,
        additions: 1,
        deletions: 1,
        changes: 2,
        patch: '@@ -1 +1 @@\n-old\n+new\n',
      })],
      pagination: {
        page: 1,
        perPage: 30,
        totalCount: 1,
        hasNextPage: false,
        githubFileLimitReached: false,
        complete: true,
      },
      limits: {
        maxFilesPerRequest: 100,
        maxPatchBytesPerFile: 131072,
        maxTotalPatchBytes: 1048576,
        maxResponseBytes: 2097152,
        patchBytesIncluded: Buffer.byteLength(rawPullRequestFile.patch),
        patchesTruncated: 0,
        patchesOmittedByResponseLimit: 0,
        responseBytes: 1000,
        responseSizeLimitReached: false,
      },
    }),
  };

  await t.test('lists pull requests with normalized metadata and pagination', async () => {
    const response = await request(createRouteApp('active', apiClient))
      .get('/api/v1/github/installations/42/repositories/octo-org/reviewer/pulls?state=all&page=2');

    assert.equal(response.status, 200);
    assert.equal(response.body.data.pullRequests[0].number, 12);
    assert.equal(response.body.data.pagination.page, 2);
    assert.equal(response.body.data.pagination.hasNextPage, true);
    assert.equal(JSON.stringify(response.body).includes('installation-token'), false);
    assert.equal(JSON.stringify(response.body).includes('diff_url'), false);
  });

  await t.test('retrieves a pull request by number', async () => {
    const response = await request(createRouteApp('active', apiClient))
      .get('/api/v1/github/installations/42/repositories/octo-org/reviewer/pulls/12');

    assert.equal(response.status, 200);
    assert.equal(response.body.data.number, 12);
    assert.equal(response.body.data.head.sha, 'a'.repeat(40));
  });

  await t.test('lists changed files and returns explicit pagination and resource metadata', async () => {
    const response = await request(createRouteApp('active', apiClient))
      .get('/api/v1/github/installations/42/repositories/octo-org/reviewer/pulls/12/files?page=1&per_page=30');

    assert.equal(response.status, 200);
    assert.equal(response.body.data.files[0].status, 'renamed');
    assert.equal(response.body.data.pagination.complete, true);
    assert.equal(response.body.data.files[0].patchAvailable, true);
    assert.equal(JSON.stringify(response.body).includes('must-not-be-exposed'), false);
    assert.equal(JSON.stringify(response.body).includes('installation-token'), false);
  });

  await t.test('exposes validated parsed diffs separately from raw patches', async () => {
    const response = await request(createRouteApp('active', apiClient))
      .get('/api/v1/github/installations/42/repositories/octo-org/reviewer/pulls/12/diff?page=1&per_page=30');

    assert.equal(response.status, 200);
    assert.equal(response.body.data.rawRetrieval.status, 'complete');
    assert.equal(response.body.data.parsing.status, 'complete');
    assert.equal(response.body.data.files[0].hunks[0].lines[0].type, 'deletion');
    assert.equal(response.body.data.files[0].hunks[0].lines[0].commentSide, 'LEFT');
    assert.equal(response.body.data.files[0].hunks[0].lines[0].commentLineNumber, 1);
    assert.equal(response.body.data.files[0].hunks[0].lines[1].newLineNumber, 1);
    assert.equal('patch' in response.body.data.files[0], false);
    assert.equal(JSON.stringify(response.body).includes('-old\\n+new'), false);
  });

  await t.test('executes the Code Analyzer with bounded parsed diff input', async () => {
    let receivedInput: CodeAnalyzerInput | undefined;
    const analyzer: CodeAnalyzerRunner = {
      execute: async (input) => {
        receivedInput = input;
        return {
          agentId: 'code-analyzer',
          status: 'complete',
          provider: 'mock-provider',
          model: 'mock-model',
          durationMs: 12,
          attempts: 1,
          findingCount: 0,
          validFindingCount: 0,
          invalidFindingCount: 0,
          inputBytes: 1200,
          findings: [],
          invalidFindings: [],
        };
      },
    };

    const response = await request(createRouteApp('active', apiClient, analyzer))
      .post('/api/v1/reviews/installations/42/repositories/octo-org/reviewer/pulls/12/agents/code-analyzer?page=1&per_page=30');

    assert.equal(response.status, 200);
    assert.equal(response.body.data.execution.status, 'complete');
    assert.equal(response.body.data.pullRequest.number, 12);
    assert.equal(response.body.data.diff.complete, true);
    assert.equal(receivedInput?.repository.fullName, 'octo-org/reviewer');
    assert.equal(receivedInput?.pullRequest.title, 'Improve validation');
    assert.equal(receivedInput?.diff.files[0]?.filename, 'src/feature.ts');
    assert.equal(receivedInput?.diff.files[0]?.hunks[0]?.lines[1]?.commentSide, 'RIGHT');
    assert.equal('patch' in (receivedInput?.diff.files[0] ?? {}), false);
    assert.equal(JSON.stringify(response.body).includes('installation-token'), false);
  });

  await t.test('reports failed agent execution without exposing provider details', async () => {
    const analyzer: CodeAnalyzerRunner = {
      execute: async () => ({
        agentId: 'code-analyzer',
        status: 'failed',
        provider: 'mock-provider',
        model: 'mock-model',
        durationMs: 3,
        attempts: 2,
        findingCount: 0,
        validFindingCount: 0,
        invalidFindingCount: 0,
        inputBytes: 1200,
        findings: [],
        invalidFindings: [],
        failureCode: 'AI_PROVIDER_RATE_LIMITED',
      }),
    };

    const response = await request(createRouteApp('active', apiClient, analyzer))
      .post('/api/v1/reviews/installations/42/repositories/octo-org/reviewer/pulls/12/agents/code-analyzer');

    assert.equal(response.status, 503);
    assert.equal(response.body.success, false);
    assert.equal(response.body.error.code, 'CODE_ANALYZER_FAILED');
    assert.equal(response.body.error.details.failureCode, 'AI_PROVIDER_RATE_LIMITED');
    assert.equal(JSON.stringify(response.body).includes('test-provider-secret'), false);
  });

  await t.test('validates Code Analyzer pagination and identifiers before fetching data', async () => {
    let githubCalled = false;
    let analyzerCalled = false;
    const response = await request(createRouteApp('active', {
      getPullRequest: async () => {
        githubCalled = true;
        throw new Error('must not fetch invalid request');
      },
      getPullRequestFiles: async () => {
        githubCalled = true;
        throw new Error('must not fetch invalid request');
      },
    }, {
      execute: async () => {
        analyzerCalled = true;
        throw new Error('must not analyze invalid request');
      },
    }))
      .post('/api/v1/reviews/installations/42/repositories/octo-org/reviewer/pulls/12/agents/code-analyzer?per_page=101');

    assert.equal(response.status, 400);
    assert.equal(response.body.error.code, 'VALIDATION_ERROR');
    assert.equal(githubCalled, false);
    assert.equal(analyzerCalled, false);
  });

  await t.test('rejects inactive installations before GitHub or AI access', async () => {
    let called = false;
    const response = await request(createRouteApp('suspended', {
      getPullRequest: async () => {
        called = true;
        throw new Error('must not be called');
      },
      getPullRequestFiles: async () => {
        called = true;
        throw new Error('must not be called');
      },
    }, {
      execute: async () => {
        called = true;
        throw new Error('must not be called');
      },
    }))
      .post('/api/v1/reviews/installations/42/repositories/octo-org/reviewer/pulls/12/agents/code-analyzer');

    assert.equal(response.status, 409);
    assert.equal(response.body.error.code, 'GITHUB_INSTALLATION_SUSPENDED');
    assert.equal(called, false);
  });

  await t.test('executes Bug Detection with the shared parsed diff input', async () => {
    let receivedInput: CodeAnalyzerInput | undefined;
    const bugDetection: BugDetectionRunner = {
      execute: async (input) => {
        receivedInput = input;
        return {
          agentId: 'bug-detection',
          status: 'partial',
          provider: 'mock-provider',
          model: 'mock-model',
          durationMs: 8,
          attempts: 1,
          findingCount: 0,
          validFindingCount: 0,
          invalidFindingCount: 0,
          duplicateFindingCount: 0,
          inputBytes: 1400,
          findings: [],
          invalidFindings: [],
        };
      },
    };

    const response = await request(createRouteApp('active', apiClient, undefined, bugDetection))
      .post('/api/v1/reviews/installations/42/repositories/octo-org/reviewer/pulls/12/agents/bug-detection?page=1&per_page=30');

    assert.equal(response.status, 200);
    assert.equal(response.body.data.execution.agentId, 'bug-detection');
    assert.equal(response.body.data.execution.status, 'partial');
    assert.equal(response.body.data.diff.complete, true);
    assert.equal(receivedInput?.repository.fullName, 'octo-org/reviewer');
    assert.equal(receivedInput?.diff.files[0]?.hunks[0]?.lines[0]?.isChanged, true);
    assert.equal('patch' in (receivedInput?.diff.files[0] ?? {}), false);
  });

  await t.test('reports Bug Detection provider failure through centralized errors', async () => {
    const bugDetection: BugDetectionRunner = {
      execute: async () => ({
        agentId: 'bug-detection',
        status: 'failed',
        provider: 'mock-provider',
        model: 'mock-model',
        durationMs: 5,
        attempts: 2,
        findingCount: 0,
        validFindingCount: 0,
        invalidFindingCount: 0,
        duplicateFindingCount: 0,
        inputBytes: 1400,
        findings: [],
        invalidFindings: [],
        failureCode: 'AI_PROVIDER_RATE_LIMITED',
      }),
    };

    const response = await request(createRouteApp('active', apiClient, undefined, bugDetection))
      .post('/api/v1/reviews/installations/42/repositories/octo-org/reviewer/pulls/12/agents/bug-detection');

    assert.equal(response.status, 503);
    assert.equal(response.body.success, false);
    assert.equal(response.body.error.code, 'BUG_DETECTION_FAILED');
    assert.equal(response.body.error.details.failureCode, 'AI_PROVIDER_RATE_LIMITED');
    assert.equal(JSON.stringify(response.body).includes('test-provider-secret'), false);
  });

  await t.test('rejects invalid Bug Detection pagination before GitHub and agent calls', async () => {
    let called = false;
    const response = await request(createRouteApp('active', {
      getPullRequest: async () => {
        called = true;
        throw new Error('must not fetch invalid request');
      },
      getPullRequestFiles: async () => {
        called = true;
        throw new Error('must not fetch invalid request');
      },
    }, undefined, {
      execute: async () => {
        called = true;
        throw new Error('must not analyze invalid request');
      },
    })).post(
      '/api/v1/reviews/installations/42/repositories/octo-org/reviewer/pulls/12/agents/bug-detection?page=0',
    );

    assert.equal(response.status, 400);
    assert.equal(response.body.error.code, 'VALIDATION_ERROR');
    assert.equal(called, false);
  });

  await t.test('does not execute Bug Detection when the Pull Request is unavailable', async () => {
    let analyzerCalled = false;
    const response = await request(createRouteApp('active', {
      getPullRequest: async () => {
        throw new AppError(404, 'GITHUB_PULL_REQUEST_NOT_FOUND', 'Pull Request not found');
      },
      getPullRequestFiles: async () => ({
        files: [],
        pagination: {
          page: 1,
          perPage: 30,
          totalCount: 0,
          hasNextPage: false,
          githubFileLimitReached: false,
          complete: true,
        },
        limits: {
          maxFilesPerRequest: 100,
          maxPatchBytesPerFile: 131072,
          maxTotalPatchBytes: 1048576,
          maxResponseBytes: 2097152,
          patchBytesIncluded: 0,
          patchesTruncated: 0,
          patchesOmittedByResponseLimit: 0,
          responseBytes: 0,
          responseSizeLimitReached: false,
        },
      }),
    }, undefined, {
      execute: async () => {
        analyzerCalled = true;
        throw new Error('must not analyze unavailable PR');
      },
    })).post(
      '/api/v1/reviews/installations/42/repositories/octo-org/reviewer/pulls/12/agents/bug-detection',
    );

    assert.equal(response.status, 404);
    assert.equal(response.body.error.code, 'GITHUB_PULL_REQUEST_NOT_FOUND');
    assert.equal(analyzerCalled, false);
  });

  await t.test('executes Security Analysis using shared provider and parsed-diff route infrastructure', async () => {
    let receivedInput: CodeAnalyzerInput | undefined;
    const securityAnalysis: SecurityAnalysisRunner = {
      execute: async (input) => {
        receivedInput = input;
        return {
          agentId: 'security-analysis',
          status: 'complete',
          provider: 'mock-provider',
          model: 'mock-model',
          durationMs: 9,
          attempts: 1,
          findingCount: 1,
          validFindingCount: 1,
          invalidFindingCount: 0,
          duplicateFindingCount: 0,
          inputBytes: 1400,
          findings: [{
            agentId: 'security-analysis',
            findingId: 'f74fdb29-29fc-4db4-bf76-864ea8114ce6',
            category: 'injection',
            severity: 'High',
            title: 'Untrusted input reaches a query',
            description: 'Untrusted input can alter the query.',
            reasoningSummary: 'The changed query construction leaves user data unbound.',
            securityImpact: 'An attacker may read or alter records.',
            attackSurface: 'A request parameter handled by this route.',
            filePath: 'src/feature.ts',
            lineNumber: 1,
            side: 'RIGHT',
            confidence: 0.9,
            evidence: 'new',
            suggestedRemediation: 'Use parameterized query inputs.',
            cweIds: ['CWE-89'],
          }],
          invalidFindings: [],
        };
      },
    };

    const response = await request(createRouteApp(
      'active',
      apiClient,
      undefined,
      undefined,
      securityAnalysis,
    )).post(
      '/api/v1/reviews/installations/42/repositories/octo-org/reviewer/pulls/12/agents/security-analysis?page=1&per_page=30',
    );

    assert.equal(response.status, 200);
    assert.equal(response.body.data.execution.agentId, 'security-analysis');
    assert.equal(response.body.data.execution.findings[0].securityImpact, 'An attacker may read or alter records.');
    assert.deepEqual(response.body.data.execution.findings[0].cweIds, ['CWE-89']);
    assert.equal(receivedInput?.repository.fullName, 'octo-org/reviewer');
    assert.equal(receivedInput?.diff.files[0]?.hunks[0]?.lines[1]?.commentSide, 'RIGHT');
  });

  await t.test('rejects invalid Security Analysis pagination before GitHub or agent calls', async () => {
    let called = false;
    const response = await request(createRouteApp('active', {
      getPullRequest: async () => {
        called = true;
        throw new Error('must not fetch invalid request');
      },
      getPullRequestFiles: async () => {
        called = true;
        throw new Error('must not fetch invalid request');
      },
    }, undefined, undefined, {
      execute: async () => {
        called = true;
        throw new Error('must not analyze invalid request');
      },
    })).post(
      '/api/v1/reviews/installations/42/repositories/octo-org/reviewer/pulls/12/agents/security-analysis?page=0',
    );

    assert.equal(response.status, 400);
    assert.equal(response.body.error.code, 'VALIDATION_ERROR');
    assert.equal(called, false);
  });

  await t.test('reports Security Analysis provider failure with sanitized metadata', async () => {
    const securityAnalysis: SecurityAnalysisRunner = {
      execute: async () => ({
        agentId: 'security-analysis',
        status: 'failed',
        provider: 'mock-provider',
        model: 'mock-model',
        durationMs: 4,
        attempts: 2,
        findingCount: 0,
        validFindingCount: 0,
        invalidFindingCount: 0,
        duplicateFindingCount: 0,
        inputBytes: 1400,
        findings: [],
        invalidFindings: [],
        failureCode: 'AI_PROVIDER_TIMEOUT',
      }),
    };

    const response = await request(createRouteApp(
      'active',
      apiClient,
      undefined,
      undefined,
      securityAnalysis,
    )).post(
      '/api/v1/reviews/installations/42/repositories/octo-org/reviewer/pulls/12/agents/security-analysis',
    );

    assert.equal(response.status, 503);
    assert.equal(response.body.error.code, 'SECURITY_ANALYSIS_FAILED');
    assert.equal(response.body.error.details.failureCode, 'AI_PROVIDER_TIMEOUT');
    assert.equal(response.body.error.details.validFindingCount, 0);
    assert.equal(response.body.error.details.invalidFindingCount, 0);
    assert.equal(response.body.error.details.diff.complete, true);
    assert.equal(JSON.stringify(response.body).includes('test-provider-secret'), false);
  });

  await t.test('runs the unified review with one shared GitHub diff and one shared review input', async () => {
    let pullRequestRequests = 0;
    let diffRequests = 0;
    const inputs: CodeAnalyzerInput[] = [];
    const countedApiClient = {
      ...apiClient,
      getPullRequest: async () => {
        pullRequestRequests += 1;
        return apiClient.getPullRequest();
      },
      getPullRequestFiles: async () => {
        diffRequests += 1;
        return apiClient.getPullRequestFiles();
      },
    };
    const codeAnalyzer: CodeAnalyzerRunner = {
      execute: async (input) => {
        inputs.push(input);
        return emptyCodeAnalyzerExecution();
      },
    };
    const bugDetection: BugDetectionRunner = {
      execute: async (input) => {
        inputs.push(input);
        return emptyBugDetectionExecution();
      },
    };
    const securityAnalysis: SecurityAnalysisRunner = {
      execute: async (input) => {
        inputs.push(input);
        return emptySecurityExecution();
      },
    };
    const response = await request(createRouteApp(
      'active',
      countedApiClient,
      codeAnalyzer,
      bugDetection,
      securityAnalysis,
    )).post(
      '/api/v1/reviews/installations/42/repositories/octo-org/reviewer/pulls/12/review?page=1&per_page=30',
    );

    assert.equal(response.status, 200);
    assert.equal(response.body.data.status, 'complete');
    assert.equal(response.body.data.repository.fullName, 'octo-org/reviewer');
    assert.equal(response.body.data.pullRequest.number, 12);
    assert.equal(response.body.data.agentExecutions.length, 3);
    assert.equal(response.body.data.findingCounts.consolidated, 0);
    assert.equal(pullRequestRequests, 1);
    assert.equal(diffRequests, 1);
    assert.equal(inputs.length, 3);
    assert.ok(inputs.every((input) => input === inputs[0]));
  });

  await t.test('prepares an authorized stream and reuses its validated input in the legacy review response', async () => {
    let pullRequestRequests = 0;
    let diffRequests = 0;
    const countedApiClient = {
      ...apiClient,
      getPullRequest: async () => {
        pullRequestRequests += 1;
        return apiClient.getPullRequest();
      },
      getPullRequestFiles: async () => {
        diffRequests += 1;
        return apiClient.getPullRequestFiles();
      },
    };
    const app = createRouteApp(
      'active',
      countedApiClient,
      { execute: async () => emptyCodeAnalyzerExecution() },
      { execute: async () => emptyBugDetectionExecution() },
      { execute: async () => emptySecurityExecution() },
    );
    const basePath = '/api/v1/reviews/installations/42/repositories/octo-org/reviewer/pulls/12';
    const prepared = await request(app).post(`${basePath}/review/subscriptions?page=1&per_page=30`);

    assert.equal(prepared.status, 201);
    assert.match(prepared.body.data.reviewId, /^[0-9a-f-]{36}$/i);
    assert.match(prepared.body.data.accessToken, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(pullRequestRequests, 1);
    assert.equal(diffRequests, 1);

    const response = await request(app)
      .post(`${basePath}/review?page=1&per_page=30`)
      .set('x-review-execution-id', prepared.body.data.reviewId)
      .set('x-review-access-token', prepared.body.data.accessToken);

    assert.equal(response.status, 200);
    assert.equal(response.body.data.reviewId, prepared.body.data.reviewId);
    assert.equal(response.body.data.status, 'complete');
    assert.equal(pullRequestRequests, 1);
    assert.equal(diffRequests, 1);
    assert.equal(JSON.stringify(response.body).includes(prepared.body.data.accessToken), false);
    assert.match(String(response.headers[REVIEW_HISTORY_CAPABILITY_HEADER]), /^[A-Za-z0-9_-]{43}$/);
    assert.notEqual(
      response.headers[REVIEW_HISTORY_CAPABILITY_HEADER],
      prepared.body.data.accessToken,
      'History and Socket.IO capabilities must be separate',
    );
    assert.equal(
      Object.prototype.hasOwnProperty.call(response.body.data, 'historyCapability'),
      false,
      'The REST response body must remain unchanged',
    );
  });

  await t.test('rejects invalid stream credentials before executing review agents', async () => {
    let agentCalls = 0;
    const response = await request(createRouteApp(
      'active',
      apiClient,
      {
        execute: async () => {
          agentCalls += 1;
          return emptyCodeAnalyzerExecution();
        },
      },
      { execute: async () => emptyBugDetectionExecution() },
      { execute: async () => emptySecurityExecution() },
    )).post(
      '/api/v1/reviews/installations/42/repositories/octo-org/reviewer/pulls/12/review',
    ).set('x-review-execution-id', '01234567-89ab-4cde-8fab-0123456789ab')
      .set('x-review-access-token', 'A'.repeat(43));

    assert.equal(response.status, 403);
    assert.equal(response.body.error.code, 'REVIEW_SUBSCRIPTION_UNAUTHORIZED');
    assert.equal(agentCalls, 0);
  });

  await t.test('returns partial unified results when one agent fails', async () => {
    const response = await request(createRouteApp(
      'active',
      apiClient,
      {
        execute: async () => emptyCodeAnalyzerExecution('failed', 'AI_PROVIDER_TIMEOUT'),
      },
      { execute: async () => emptyBugDetectionExecution() },
      { execute: async () => emptySecurityExecution() },
    )).post(
      '/api/v1/reviews/installations/42/repositories/octo-org/reviewer/pulls/12/review',
    );

    assert.equal(response.status, 200);
    assert.equal(response.body.data.status, 'partial');
    assert.equal(response.body.data.errors[0].code, 'AI_PROVIDER_TIMEOUT');
    assert.equal(response.body.data.partialReasons.includes('AGENT_FAILURE'), true);
  });

  await t.test('returns a sanitized failure response when every review agent fails', async () => {
    const historyRepository = new RouteHistoryRepository();
    const reviewHistory = new ReviewHistoryService(historyRepository);
    const response = await request(createRouteApp(
      'active',
      apiClient,
      {
        execute: async () => emptyCodeAnalyzerExecution('failed', 'AI_OUTPUT_INVALID'),
      },
      {
        execute: async () => emptyBugDetectionExecution('failed', 'AI_PROVIDER_TIMEOUT'),
      },
      {
        execute: async () => emptySecurityExecution('failed', 'AI_PROVIDER_UNAVAILABLE'),
      },
      reviewHistory,
    )).post(
      '/api/v1/reviews/installations/42/repositories/octo-org/reviewer/pulls/12/review',
    );

    assert.equal(response.status, 502);
    assert.equal(response.body.error.code, 'REVIEW_EXECUTION_FAILED');
    assert.equal(response.body.error.details.status, 'failed');
    assert.equal(response.body.error.details.errors.length, 3);
    assert.deepEqual(response.body.error.details.findings, []);
    assert.match(String(response.headers[REVIEW_HISTORY_CAPABILITY_HEADER]), /^[A-Za-z0-9_-]{43}$/);
    assert.equal(historyRepository.records.size, 1);
    assert.equal(historyRepository.records.get(response.body.error.details.reviewId)?.status, 'failed');
  });

  await t.test('returns review unavailable when every AI provider is exhausted', async () => {
    const response = await request(createRouteApp(
      'active',
      apiClient,
      {
        execute: async () => emptyCodeAnalyzerExecution('failed', 'AI_PROVIDER_RATE_LIMITED'),
      },
      {
        execute: async () => emptyBugDetectionExecution('failed', 'AI_PROVIDER_UNAVAILABLE'),
      },
      {
        execute: async () => emptySecurityExecution('failed', 'AI_PROVIDER_TIMEOUT'),
      },
    )).post(
      '/api/v1/reviews/installations/42/repositories/octo-org/reviewer/pulls/12/review',
    );

    assert.equal(response.status, 503);
    assert.equal(response.body.error.code, 'REVIEW_UNAVAILABLE');
    assert.equal(response.body.error.details.status, 'failed');
  });

  await t.test('persists complete and partial outcomes before returning unchanged review bodies', async (t) => {
    await t.test('persists a complete review and exposes its capability only in a header', async () => {
      const historyRepository = new RouteHistoryRepository();
      const reviewHistory = new ReviewHistoryService(historyRepository);
      const response = await request(createRouteApp(
        'active',
        apiClient,
        { execute: async () => emptyCodeAnalyzerExecution() },
        { execute: async () => emptyBugDetectionExecution() },
        { execute: async () => emptySecurityExecution() },
        reviewHistory,
      )).post(
        '/api/v1/reviews/installations/42/repositories/octo-org/reviewer/pulls/12/review',
      );

      const reviewId = response.body.data.reviewId as string;
      const capability = response.headers[REVIEW_HISTORY_CAPABILITY_HEADER] as string;
      const saved = historyRepository.records.get(reviewId);
      assert.equal(response.status, 200);
      assert.match(capability, /^[A-Za-z0-9_-]{43}$/);
      assert.equal(response.body.data.status, 'complete');
      assert.deepEqual(Object.keys(response.body.data).sort(), [
        'agentExecutions',
        'diff',
        'durationMs',
        'errors',
        'findingCounts',
        'findings',
        'partialReasons',
        'pullRequest',
        'repository',
        'reviewId',
        'startedAt',
        'status',
      ].sort());
      assert.ok(saved);
      assert.equal(saved.status, 'complete');
      assert.equal(saved.capabilityHash.length, 64);
      assert.equal(JSON.stringify(saved).includes(capability), false);

      const loaded = await request(createRouteApp(
        'active',
        apiClient,
        undefined,
        undefined,
        undefined,
        reviewHistory,
      )).get(`/api/v1/reviews/history/${reviewId}`)
        .set(REVIEW_HISTORY_CAPABILITY_HEADER, capability);
      assert.equal(loaded.status, 200);
      assert.equal(loaded.body.data.reviewId, reviewId);
      assert.equal('capabilityHash' in loaded.body.data, false);
    });

    await t.test('persists a partial result', async () => {
      const historyRepository = new RouteHistoryRepository();
      const response = await request(createRouteApp(
        'active',
        apiClient,
        { execute: async () => emptyCodeAnalyzerExecution('failed', 'AI_PROVIDER_TIMEOUT') },
        { execute: async () => emptyBugDetectionExecution() },
        { execute: async () => emptySecurityExecution() },
        new ReviewHistoryService(historyRepository),
      )).post(
        '/api/v1/reviews/installations/42/repositories/octo-org/reviewer/pulls/12/review',
      );

      assert.equal(response.status, 200);
      assert.equal(response.body.data.status, 'partial');
      assert.equal(historyRepository.records.get(response.body.data.reviewId)?.status, 'partial');
      assert.match(String(response.headers[REVIEW_HISTORY_CAPABILITY_HEADER]), /^[A-Za-z0-9_-]{43}$/);
    });
  });

  await t.test('reports persistence failure without claiming the review was saved', async () => {
    const historyRepository = new RouteHistoryRepository();
    historyRepository.failInsert = true;
    const response = await request(createRouteApp(
      'active',
      apiClient,
      { execute: async () => emptyCodeAnalyzerExecution() },
      { execute: async () => emptyBugDetectionExecution() },
      { execute: async () => emptySecurityExecution() },
      new ReviewHistoryService(historyRepository),
    )).post(
      '/api/v1/reviews/installations/42/repositories/octo-org/reviewer/pulls/12/review',
    );

    assert.equal(response.status, 503);
    assert.equal(response.body.error.code, 'REVIEW_HISTORY_PERSISTENCE_FAILED');
    assert.equal(response.body.error.details.status, 'complete');
    assert.equal(response.headers[REVIEW_HISTORY_CAPABILITY_HEADER], undefined);
    assert.equal(historyRepository.records.size, 0);
  });

  await t.test('does not save or issue a capability when no terminal execution exists', async () => {
    const historyRepository = new RouteHistoryRepository();
    const response = await request(createRouteApp(
      'active',
      {
        ...apiClient,
        getPullRequest: async () => {
          throw new AppError(404, 'GITHUB_PULL_REQUEST_NOT_FOUND', 'Pull Request not found');
        },
      },
      { execute: async () => emptyCodeAnalyzerExecution() },
      { execute: async () => emptyBugDetectionExecution() },
      { execute: async () => emptySecurityExecution() },
      new ReviewHistoryService(historyRepository),
    )).post(
      '/api/v1/reviews/installations/42/repositories/octo-org/reviewer/pulls/12/review',
    );

    assert.equal(response.status, 404);
    assert.equal(historyRepository.records.size, 0);
    assert.equal(response.headers[REVIEW_HISTORY_CAPABILITY_HEADER], undefined);
  });

  await t.test('rejects unauthorized history access and permits permanent deletion', async () => {
    const historyRepository = new RouteHistoryRepository();
    const historyService = new ReviewHistoryService(historyRepository);
    const app = createRouteApp(
      'active',
      apiClient,
      { execute: async () => emptyCodeAnalyzerExecution() },
      { execute: async () => emptyBugDetectionExecution() },
      { execute: async () => emptySecurityExecution() },
      historyService,
    );
    const basePath = '/api/v1/reviews/installations/42/repositories/octo-org/reviewer/pulls/12/review';
    const first = await request(app).post(basePath);
    const firstId = first.body.data.reviewId as string;
    const firstCapability = first.headers[REVIEW_HISTORY_CAPABILITY_HEADER] as string;
    const second = await request(app).post(basePath);
    const secondId = second.body.data.reviewId as string;
    const secondCapability = second.headers[REVIEW_HISTORY_CAPABILITY_HEADER] as string;

    const unauthorized = await request(app).get(`/api/v1/reviews/history/${firstId}`);
    assert.equal(unauthorized.status, 404);
    const crossRecord = await request(app).get(`/api/v1/reviews/history/${firstId}`)
      .set(REVIEW_HISTORY_CAPABILITY_HEADER, secondCapability);
    assert.equal(crossRecord.status, 404);

    const summaries = await request(app).post('/api/v1/reviews/history/summaries')
      .send({
        references: [
          { reviewId: firstId, capability: firstCapability },
          { reviewId: secondId, capability: secondCapability },
        ],
      });
    assert.equal(summaries.status, 200);
    assert.equal(summaries.body.data.length, 2);
    assert.equal('execution' in summaries.body.data[0], false);
    assert.equal('capabilityHash' in summaries.body.data[0], false);

    const userBApp = createRouteApp(
      'active',
      apiClient,
      undefined,
      undefined,
      undefined,
      historyService,
      {
        id: 'user-b',
        githubUserId: 8,
        githubLogin: 'octocat-b',
        name: null,
      },
    );
    const crossUserRead = await request(userBApp).get(`/api/v1/reviews/history/${firstId}`)
      .set(REVIEW_HISTORY_CAPABILITY_HEADER, firstCapability);
    assert.equal(crossUserRead.status, 404);
    const crossUserSummaries = await request(userBApp).post('/api/v1/reviews/history/summaries')
      .send({ references: [{ reviewId: firstId, capability: firstCapability }] });
    assert.equal(crossUserSummaries.status, 200);
    assert.deepEqual(crossUserSummaries.body.data, []);
    const crossUserDelete = await request(userBApp).delete(`/api/v1/reviews/history/${firstId}`)
      .set(REVIEW_HISTORY_CAPABILITY_HEADER, firstCapability);
    assert.equal(crossUserDelete.status, 404);
    assert.equal(historyRepository.records.has(firstId), true);

    const deniedBatch = await request(app).post('/api/v1/reviews/history/summaries')
      .send({ references: [{ reviewId: firstId, capability: secondCapability }] });
    assert.equal(deniedBatch.status, 404);

    const installationOnly = await request(app).get('/api/v1/reviews/history?installationId=42');
    assert.equal(installationOnly.status, 404);

    const deleted = await request(app).delete(`/api/v1/reviews/history/${firstId}`)
      .set(REVIEW_HISTORY_CAPABILITY_HEADER, firstCapability);
    assert.equal(deleted.status, 200);
    assert.deepEqual(deleted.body.data, { deleted: true });
    assert.equal(historyRepository.records.has(firstId), false);
    const afterDelete = await request(app).get(`/api/v1/reviews/history/${firstId}`)
      .set(REVIEW_HISTORY_CAPABILITY_HEADER, firstCapability);
    assert.equal(afterDelete.status, 404);
  });

  await t.test('rejects duplicate prepared review requests without saving twice', async () => {
    const historyRepository = new RouteHistoryRepository();
    const app = createRouteApp(
      'active',
      apiClient,
      { execute: async () => emptyCodeAnalyzerExecution() },
      { execute: async () => emptyBugDetectionExecution() },
      { execute: async () => emptySecurityExecution() },
      new ReviewHistoryService(historyRepository),
    );
    const basePath = '/api/v1/reviews/installations/42/repositories/octo-org/reviewer/pulls/12';
    const prepared = await request(app).post(`${basePath}/review/subscriptions`);
    const run = () => request(app).post(`${basePath}/review`)
      .set('x-review-execution-id', prepared.body.data.reviewId)
      .set('x-review-access-token', prepared.body.data.accessToken);

    const first = await run();
    const duplicate = await run();
    assert.equal(first.status, 200);
    assert.equal(duplicate.status, 409);
    assert.equal(historyRepository.records.size, 1);
  });

  await t.test('validates unified review pagination and installation before running agents', async () => {
    let calls = 0;
    const agent: CodeAnalyzerRunner = {
      execute: async () => {
        calls += 1;
        return emptyCodeAnalyzerExecution();
      },
    };
    const invalidPagination = await request(createRouteApp(
      'active',
      apiClient,
      agent,
      { execute: async () => emptyBugDetectionExecution() },
      { execute: async () => emptySecurityExecution() },
    )).post(
      '/api/v1/reviews/installations/42/repositories/octo-org/reviewer/pulls/12/review?page=0',
    );
    assert.equal(invalidPagination.status, 400);
    assert.equal(invalidPagination.body.error.code, 'VALIDATION_ERROR');
    assert.equal(calls, 0);

    const suspendedInstallation = await request(createRouteApp(
      'suspended',
      apiClient,
      agent,
      { execute: async () => emptyBugDetectionExecution() },
      { execute: async () => emptySecurityExecution() },
    )).post(
      '/api/v1/reviews/installations/42/repositories/octo-org/reviewer/pulls/12/review',
    );
    assert.equal(suspendedInstallation.status, 409);
    assert.equal(suspendedInstallation.body.error.code, 'GITHUB_INSTALLATION_SUSPENDED');
    assert.equal(calls, 0);
  });

  await t.test('does not execute unified review agents when the Pull Request is unavailable', async () => {
    let agentCalls = 0;
    const response = await request(createRouteApp(
      'active',
      {
        ...apiClient,
        getPullRequest: async () => {
          throw new AppError(404, 'GITHUB_PULL_REQUEST_NOT_FOUND', 'Pull Request not found');
        },
      },
      {
        execute: async () => {
          agentCalls += 1;
          return emptyCodeAnalyzerExecution();
        },
      },
      {
        execute: async () => {
          agentCalls += 1;
          return emptyBugDetectionExecution();
        },
      },
      {
        execute: async () => {
          agentCalls += 1;
          return emptySecurityExecution();
        },
      },
    )).post(
      '/api/v1/reviews/installations/42/repositories/octo-org/reviewer/pulls/12/review',
    );

    assert.equal(response.status, 404);
    assert.equal(response.body.error.code, 'GITHUB_PULL_REQUEST_NOT_FOUND');
    assert.equal(agentCalls, 0);
  });

  await t.test('rejects invalid changed-file pagination', async () => {
    const response = await request(createRouteApp('active', apiClient))
      .get('/api/v1/github/installations/42/repositories/octo-org/reviewer/pulls/12/files?per_page=101');

    assert.equal(response.status, 400);
    assert.equal(response.body.error.code, 'VALIDATION_ERROR');
  });

  await t.test('rejects invalid parsed-diff pagination', async () => {
    const response = await request(createRouteApp('active', apiClient))
      .get('/api/v1/github/installations/42/repositories/octo-org/reviewer/pulls/12/diff?page=0');

    assert.equal(response.status, 400);
    assert.equal(response.body.error.code, 'VALIDATION_ERROR');
  });

  await t.test('rejects invalid pull request numbers', async () => {
    const response = await request(createRouteApp('active', apiClient))
      .get('/api/v1/github/installations/42/repositories/octo-org/reviewer/pulls/0');

    assert.equal(response.status, 400);
    assert.equal(response.body.error.code, 'VALIDATION_ERROR');
  });

  await t.test('rejects suspended installations before GitHub access', async () => {
    let called = false;
    const response = await request(createRouteApp('suspended', {
      listPullRequests: async () => {
        called = true;
        throw new Error('must not be called');
      },
      getPullRequestFiles: async () => {
        called = true;
        throw new Error('must not be called');
      },
    })).get('/api/v1/github/installations/42/repositories/octo-org/reviewer/pulls');

    assert.equal(response.status, 409);
    assert.equal(called, false);

    const filesResponse = await request(createRouteApp('suspended', {
      getPullRequestFiles: async () => {
        called = true;
        throw new Error('must not be called');
      },
    })).get('/api/v1/github/installations/42/repositories/octo-org/reviewer/pulls/12/files');

    assert.equal(filesResponse.status, 409);
    assert.equal(called, false);

    const diffResponse = await request(createRouteApp('suspended', {
      getPullRequestFiles: async () => {
        called = true;
        throw new Error('must not be called');
      },
    })).get('/api/v1/github/installations/42/repositories/octo-org/reviewer/pulls/12/diff');

    assert.equal(diffResponse.status, 409);
    assert.equal(called, false);
  });
});

test('installation-scoped Octokit pull request operations', async (t) => {
  await t.test('validates repository access and sends state/sort/pagination to GitHub', async () => {
    let repositoryCheckCount = 0;
    let requestOptions: unknown;
    const octokit = createMockOctokit(repositoryGet({
      pulls: {
        list: async (options: unknown) => {
          requestOptions = options;
          return {
            data: [rawPullRequest],
            headers: { link: '<https://api.github.com/next>; rel="next"' },
          };
        },
      },
    }));
    const rest = octokit.rest as unknown as Record<string, unknown>;
    const originalRepos = rest.repos as Record<string, unknown>;
    rest.repos = {
      ...originalRepos,
      get: async () => {
        repositoryCheckCount += 1;
        return { data: rawRepository };
      },
    };
    const client = new GitHubApiClient(env, createAuth(), () => octokit);

    const result = await client.listPullRequests(42, 'octo-org', 'reviewer', {
      page: 2,
      perPage: 50,
      state: 'closed',
      sort: 'updated',
      direction: 'asc',
    });

    assert.equal(repositoryCheckCount, 1);
    assert.deepEqual(requestOptions, {
      owner: 'octo-org',
      repo: 'reviewer',
      page: 2,
      per_page: 50,
      state: 'closed',
      sort: 'updated',
      direction: 'asc',
    });
    assert.equal(result.pagination.hasNextPage, true);
    assert.equal(result.pagination.totalCount, null);
  });

  await t.test('reports empty results and no next page', async () => {
    const octokit = createMockOctokit(repositoryGet({
      pulls: {
        list: async () => ({ data: [], headers: {} }),
      },
    }));
    const client = new GitHubApiClient(env, createAuth(), () => octokit);

    const result = await client.listPullRequests(42, 'octo-org', 'reviewer', {
      page: 1,
      perPage: 30,
      state: 'open',
      sort: 'created',
      direction: 'desc',
    });

    assert.deepEqual(result.pullRequests, []);
    assert.equal(result.pagination.hasNextPage, false);
    assert.equal(result.pagination.totalCount, null);
  });

  await t.test('retrieves and normalizes one pull request', async () => {
    let requestOptions: unknown;
    const octokit = createMockOctokit(repositoryGet({
      pulls: {
        get: async (options: unknown) => {
          requestOptions = options;
          return { data: rawPullRequest };
        },
      },
    }));
    const client = new GitHubApiClient(env, createAuth(), () => octokit);

    const pullRequest = await client.getPullRequest(42, 'octo-org', 'reviewer', 12);

    assert.deepEqual(requestOptions, {
      owner: 'octo-org',
      repo: 'reviewer',
      pull_number: 12,
    });
    assert.equal(pullRequest.number, 12);
    assert.equal(pullRequest.repository.fullName, 'octo-org/reviewer');
    assert.equal(JSON.stringify(pullRequest).includes('diff_url'), false);
  });

  await t.test('uses a bounded lookahead when GitHub omits Link headers', async () => {
    const requestedPages: Array<{ page?: number; per_page?: number }> = [];
    const octokit = createMockOctokit(repositoryGet({
      pulls: {
        list: async (options: { page?: number; per_page?: number }) => {
          requestedPages.push(options);
          return {
            data: options.page === 4 ? [] : [rawPullRequest],
            headers: {},
          };
        },
      },
    }));
    const client = new GitHubApiClient(env, createAuth(), () => octokit);

    const result = await client.listPullRequests(42, 'octo-org', 'reviewer', {
      page: 3,
      perPage: 1,
      state: 'all',
      sort: 'popularity',
      direction: 'asc',
    });

    assert.deepEqual(requestedPages, [
      { owner: 'octo-org', repo: 'reviewer', page: 3, per_page: 1, state: 'all', sort: 'popularity', direction: 'asc' },
      { owner: 'octo-org', repo: 'reviewer', page: 4, per_page: 1, state: 'all', sort: 'popularity', direction: 'asc' },
    ]);
    assert.equal(result.pagination.hasNextPage, false);
  });

  await t.test('does not request pull requests when repository is inaccessible', async () => {
    let pullRequestsRequested = false;
    const octokit = createMockOctokit({
      repos: { get: async () => { throw { status: 404 }; } },
      pulls: { list: async () => { pullRequestsRequested = true; return { data: [] }; } },
    });
    const client = new GitHubApiClient(env, createAuth(), () => octokit);

    await assert.rejects(
      () => client.listPullRequests(42, 'other-owner', 'private-repo', {
        page: 1,
        perPage: 30,
        state: 'open',
        sort: 'created',
        direction: 'desc',
      }),
      (error: unknown) => typeof error === 'object'
        && error !== null
        && 'code' in error
        && error.code === 'GITHUB_REPOSITORY_NOT_ACCESSIBLE',
    );
    assert.equal(pullRequestsRequested, false);
  });

  await t.test('maps nonexistent pull requests to a safe 404', async () => {
    const octokit = createMockOctokit(repositoryGet({
      pulls: { get: async () => { throw { status: 404 }; } },
    }));
    const client = new GitHubApiClient(env, createAuth(), () => octokit);

    await assert.rejects(
      () => client.getPullRequest(42, 'octo-org', 'reviewer', 999),
      (error: unknown) => typeof error === 'object'
        && error !== null
        && 'code' in error
        && error.code === 'GITHUB_PULL_REQUEST_NOT_FOUND',
    );
  });

  await t.test('refreshes an expired installation token after authentication failure', async () => {
    let tokenCleared = 0;
    let repoChecks = 0;
    const auth = createAuth({
      clearInstallationToken: () => {
        tokenCleared += 1;
      },
    });
    const octokit = createMockOctokit({
      repos: {
        get: async () => {
          repoChecks += 1;
          if (repoChecks === 1) throw { status: 401 };
          return { data: rawRepository };
        },
      },
      pulls: {
        list: async () => ({
          data: [rawPullRequest],
          headers: { link: '' },
        }),
      },
    });
    const client = new GitHubApiClient(env, auth, () => octokit);

    const result = await client.listPullRequests(42, 'octo-org', 'reviewer', {
      page: 1,
      perPage: 30,
      state: 'open',
      sort: 'created',
      direction: 'desc',
    });

    assert.equal(result.pullRequests.length, 1);
    assert.equal(repoChecks, 2);
    assert.equal(tokenCleared, 1);
  });

  await t.test('normalizes GitHub rate-limit errors', async () => {
    const octokit = createMockOctokit(repositoryGet({
      pulls: {
        list: async () => {
          throw {
            status: 403,
            response: {
              headers: { 'x-ratelimit-remaining': '0', 'retry-after': '60' },
            },
          };
        },
      },
    }));
    const client = new GitHubApiClient(env, createAuth(), () => octokit);

    await assert.rejects(
      () => client.listPullRequests(42, 'octo-org', 'reviewer', {
        page: 1,
        perPage: 30,
        state: 'open',
        sort: 'created',
        direction: 'desc',
      }),
      (error: unknown) => typeof error === 'object'
        && error !== null
        && 'code' in error
        && error.code === 'GITHUB_RATE_LIMITED',
    );
  });

  await t.test('retrieves changed files with bounded patch data and honest pagination', async () => {
    const limitedEnv: Environment = {
      ...env,
      GITHUB_PR_FILE_PATCH_MAX_BYTES: 4,
      GITHUB_PR_TOTAL_PATCH_MAX_BYTES: 6,
    };
    let fileRequest: unknown;
    const octokit = createMockOctokit(repositoryGet({
      pulls: {
        get: async () => ({ data: { ...rawPullRequest, changed_files: 3001 } }),
        listFiles: async (options: unknown) => {
          fileRequest = options;
          return {
            data: [
              { ...rawPullRequestFile, patch: '12345' },
              { ...rawPullRequestFile, filename: 'src/other.ts', patch: 'abcde' },
            ],
            headers: { link: '<https://api.github.com/next>; rel="next"' },
          };
        },
      },
    }));
    const client = new GitHubApiClient(limitedEnv, createAuth(), () => octokit);

    const result = await client.getPullRequestFiles(42, 'octo-org', 'reviewer', 12, 1, 2);

    assert.deepEqual(fileRequest, {
      owner: 'octo-org',
      repo: 'reviewer',
      pull_number: 12,
      page: 1,
      per_page: 2,
    });
    const [firstFile, secondFile] = result.files;
    assert.ok(firstFile);
    assert.ok(secondFile);
    assert.equal(firstFile.patch, '1234');
    assert.equal(firstFile.patchOmittedReason, 'per_file_limit');
    assert.equal(secondFile.patch, 'ab');
    assert.equal(secondFile.patchOmittedReason, 'total_limit');
    assert.equal(result.limits.patchBytesIncluded, 6);
    assert.equal(result.limits.patchesTruncated, 2);
    assert.equal(result.pagination.totalCount, 3001);
    assert.equal(result.pagination.hasNextPage, true);
    assert.equal(result.pagination.githubFileLimitReached, true);
    assert.equal(result.pagination.complete, false);

    const lastAccessiblePage = await client.getPullRequestFiles(
      42,
      'octo-org',
      'reviewer',
      12,
      30,
      100,
    );
    assert.equal(lastAccessiblePage.pagination.hasNextPage, false);
    assert.equal(lastAccessiblePage.pagination.githubFileLimitReached, true);
    assert.equal(lastAccessiblePage.pagination.complete, false);
  });

  await t.test('omits patches rather than exceeding the response size cap', async () => {
    const limitedEnv: Environment = {
      ...env,
      GITHUB_PR_FILES_RESPONSE_MAX_BYTES: 1200,
    };
    const octokit = createMockOctokit(repositoryGet({
      pulls: {
        get: async () => ({ data: rawPullRequest }),
        listFiles: async () => ({
          data: [{ ...rawPullRequestFile, patch: 'x'.repeat(1500) }],
          headers: {},
        }),
      },
    }));
    const client = new GitHubApiClient(limitedEnv, createAuth(), () => octokit);

    const result = await client.getPullRequestFiles(42, 'octo-org', 'reviewer', 12, 1, 30);

    const file = result.files[0];
    assert.ok(file);
    assert.equal(file.patch, null);
    assert.equal(file.patchAvailable, true);
    assert.equal(file.patchOmittedReason, 'response_limit');
    assert.equal(result.limits.patchesOmittedByResponseLimit, 1);
    assert.equal(result.limits.responseSizeLimitReached, true);
    assert.ok(result.limits.responseBytes <= limitedEnv.GITHUB_PR_FILES_RESPONSE_MAX_BYTES);
  });

  await t.test('does not request files for an inaccessible repository', async () => {
    let filesRequested = false;
    const octokit = createMockOctokit({
      repos: { get: async () => { throw { status: 404 }; } },
      pulls: {
        get: async () => ({ data: rawPullRequest }),
        listFiles: async () => { filesRequested = true; return { data: [] }; },
      },
    });
    const client = new GitHubApiClient(env, createAuth(), () => octokit);

    await assert.rejects(
      () => client.getPullRequestFiles(42, 'other-owner', 'private-repo', 12, 1, 30),
      (error: unknown) => typeof error === 'object'
        && error !== null
        && 'code' in error
        && error.code === 'GITHUB_REPOSITORY_NOT_ACCESSIBLE',
    );
    assert.equal(filesRequested, false);
  });

  await t.test('returns empty pages without claiming missing records', async () => {
    const octokit = createMockOctokit(repositoryGet({
      pulls: {
        get: async () => ({ data: { ...rawPullRequest, changed_files: 0 } }),
        listFiles: async () => ({ data: [], headers: {} }),
      },
    }));
    const client = new GitHubApiClient(env, createAuth(), () => octokit);

    const result = await client.getPullRequestFiles(42, 'octo-org', 'reviewer', 12, 1, 30);

    assert.deepEqual(result.files, []);
    assert.equal(result.pagination.totalCount, 0);
    assert.equal(result.pagination.hasNextPage, false);
    assert.equal(result.pagination.complete, true);
  });

  await t.test('maps a missing Pull Request to a safe 404 before listing files', async () => {
    let filesRequested = false;
    const octokit = createMockOctokit(repositoryGet({
      pulls: {
        get: async () => { throw { status: 404, message: 'private repository detail' }; },
        listFiles: async () => { filesRequested = true; return { data: [] }; },
      },
    }));
    const client = new GitHubApiClient(env, createAuth(), () => octokit);

    await assert.rejects(
      () => client.getPullRequestFiles(42, 'octo-org', 'reviewer', 999, 1, 30),
      (error: unknown) => typeof error === 'object'
        && error !== null
        && 'code' in error
        && error.code === 'GITHUB_PULL_REQUEST_NOT_FOUND',
    );
    assert.equal(filesRequested, false);
  });

  await t.test('refreshes installation credentials after file API authentication failure', async () => {
    let tokenCleared = 0;
    let fileRequests = 0;
    const auth = createAuth({ clearInstallationToken: () => { tokenCleared += 1; } });
    const octokit = createMockOctokit(repositoryGet({
      pulls: {
        get: async () => ({ data: rawPullRequest }),
        listFiles: async () => {
          fileRequests += 1;
          if (fileRequests === 1) throw { status: 401 };
          return { data: [rawPullRequestFile], headers: {} };
        },
      },
    }));
    const client = new GitHubApiClient(env, auth, () => octokit);

    const result = await client.getPullRequestFiles(42, 'octo-org', 'reviewer', 12, 1, 30);

    assert.equal(result.files.length, 1);
    assert.equal(fileRequests, 2);
    assert.equal(tokenCleared, 1);
  });

  await t.test('normalizes changed-file rate limits without leaking GitHub errors', async () => {
    const octokit = createMockOctokit(repositoryGet({
      pulls: {
        get: async () => ({ data: rawPullRequest }),
        listFiles: async () => {
          throw {
            status: 403,
            message: 'internal rate details',
            response: { headers: { 'x-ratelimit-remaining': '0', 'retry-after': '30' } },
          };
        },
      },
    }));
    const client = new GitHubApiClient(env, createAuth(), () => octokit);

    await assert.rejects(
      () => client.getPullRequestFiles(42, 'octo-org', 'reviewer', 12, 1, 30),
      (error: unknown) => typeof error === 'object'
        && error !== null
        && 'code' in error
        && error.code === 'GITHUB_RATE_LIMITED'
        && !JSON.stringify(error).includes('internal rate details'),
    );
  });

  await t.test('fails explicitly when metadata alone exceeds the response limit', async () => {
    const limitedEnv: Environment = {
      ...env,
      GITHUB_PR_FILES_RESPONSE_MAX_BYTES: 100,
    };
    const octokit = createMockOctokit(repositoryGet({
      pulls: {
        get: async () => ({ data: rawPullRequest }),
        listFiles: async () => ({ data: [{ ...rawPullRequestFile, patch: undefined }], headers: {} }),
      },
    }));
    const client = new GitHubApiClient(limitedEnv, createAuth(), () => octokit);

    await assert.rejects(
      () => client.getPullRequestFiles(42, 'octo-org', 'reviewer', 12, 1, 30),
      (error: unknown) => typeof error === 'object'
        && error !== null
        && 'code' in error
        && error.code === 'GITHUB_RESPONSE_LIMIT_EXCEEDED',
    );
  });

  await t.test('rejects unexpected pull request API payloads', async () => {
    const octokit = createMockOctokit(repositoryGet({
      pulls: { list: async () => ({ data: [{ number: -1 }] }) },
    }));
    const client = new GitHubApiClient(env, createAuth(), () => octokit);

    await assert.rejects(
      () => client.listPullRequests(42, 'octo-org', 'reviewer', {
        page: 1,
        perPage: 30,
        state: 'open',
        sort: 'created',
        direction: 'desc',
      }),
      (error: unknown) => typeof error === 'object'
        && error !== null
        && 'code' in error
        && error.code === 'GITHUB_API_INVALID_RESPONSE',
    );
  });
});
