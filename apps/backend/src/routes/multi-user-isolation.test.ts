import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import request from 'supertest';
import type { Model } from 'mongoose';
import { loadEnv } from '../config/env';
import { AuthService, hashToken } from '../auth/auth-service';
import type { AuthRepository, GitHubIdentity } from '../auth/auth-repository';
import type { AuthenticatedSession, AuthenticatedUser } from '../auth/auth-types';
import { createAuthenticationMiddleware } from '../auth/auth-middleware';
import type { GitHubInstallationDocument } from '../models/github-installation.model';
import { createGitHubRouter } from './github';
import { InstallationService } from '../github/installation-service';
import { GitHubAppAuth } from '../github/github-auth';
import type { GitHubApiClient } from '../github/github-api';
import { createErrorHandler } from '../middleware/error-handler';
import { createLogger } from '../utils/logger';
import { createCodeAnalysisRouter } from './code-analysis';
import { ReviewProgressService } from '../realtime/review-progress-service';
import { ReviewHistoryService, type NewReviewHistoryRecord, type ReviewHistoryRepository, type StoredReviewHistoryRecord } from '../review-history/review-history-service';
import type { ReviewAgentInput } from '../agents/review-input';
import type { ReviewOrchestrationExecution } from '../agents/review-orchestration/review-orchestration-schema';
import { REVIEW_HISTORY_CAPABILITY_HEADER } from './review-history';

const env = loadEnv({
  NODE_ENV: 'test',
  MONGODB_URI: 'mongodb://127.0.0.1:27017/patchwork-isolation-tests',
  CORS_ORIGINS: 'http://localhost:5173',
  FRONTEND_URL: 'http://localhost:5173',
  AUTH_CSRF_SECRET: 'isolation-test-csrf-secret-'.repeat(2),
});

const userA: AuthenticatedUser = { id: 'patchwork-user-a', githubUserId: 101, githubLogin: 'alice', name: null };
const userB: AuthenticatedUser = { id: 'patchwork-user-b', githubUserId: 202, githubLogin: 'bob', name: null };
const sessions = new Map<string, AuthenticatedSession>([
  [hashToken('A'.repeat(43)), { user: userA }],
  [hashToken('B'.repeat(43)), { user: userB }],
]);

class SessionRepository implements AuthRepository {
  async createOAuthState(): Promise<void> { throw new Error('not used'); }
  async consumeOAuthState(): Promise<boolean> { return false; }
  async findOrCreateUser(_identity: GitHubIdentity): Promise<AuthenticatedUser> { throw new Error('not used'); }
  async createSession(): Promise<void> { throw new Error('not used'); }
  async findSession(tokenHash: string): Promise<AuthenticatedSession | null> { return sessions.get(tokenHash) ?? null; }
  async deleteSession(): Promise<void> { throw new Error('not used'); }
}

const installations = [
  { installationId: 11, patchworkUserId: userA.id, accountType: 'User', accountId: userA.githubUserId, accountLogin: 'alice', repositorySelection: 'all', status: 'active' },
  { installationId: 22, patchworkUserId: userB.id, accountType: 'User', accountId: userB.githubUserId, accountLogin: 'bob', repositorySelection: 'all', status: 'active' },
  { installationId: 33, patchworkUserId: userA.id, accountType: 'Organization', accountId: 303, accountLogin: 'acme', repositorySelection: 'all', status: 'active' },
  { installationId: 44, patchworkUserId: userA.id, accountType: 'Bot', accountId: 404, accountLogin: 'review-bot', repositorySelection: 'all', status: 'active' },
] as unknown as GitHubInstallationDocument[];

function createApp() {
  const find = (filter: Record<string, unknown>) => installations.filter((item) =>
    Object.entries(filter).every(([key, value]) => (item as unknown as Record<string, unknown>)[key] === value));
  const model = {
    find: (filter: Record<string, unknown>) => ({ sort: () => ({ lean: async () => find(filter) }) }),
    findOne: (filter: Record<string, unknown>) => ({ lean: async () => find(filter)[0] ?? null }),
  } as unknown as Model<GitHubInstallationDocument>;
  const calls: number[] = [];
  const apiClient = {
    listRepositories: async (id: number) => { calls.push(id); return { repositories: [{ fullName: `owner-${id}/repo` }] }; },
    getRepository: async (id: number, owner: string, repo: string) => { calls.push(id); return { fullName: `${owner}/${repo}` }; },
    listPullRequests: async (id: number, owner: string, repo: string) => { calls.push(id); return { pullRequests: [{ number: id, repository: `${owner}/${repo}` }] }; },
  } as unknown as GitHubApiClient;
  const authService = new AuthService(env, new SessionRepository());
  const logger = createLogger('silent');
  const app = express();
  app.use(express.json());
  app.use('/api/v1', createGitHubRouter({
    env, logger, getDatabaseStatus: () => 'connected', auth: new GitHubAppAuth(env), apiClient,
    installationService: new InstallationService(model),
    requireAuthentication: createAuthenticationMiddleware(authService, env),
  }));
  app.use(createErrorHandler(logger, false));
  return { app, calls, authService };
}

class HistoryRepository implements ReviewHistoryRepository {
  records = new Map<string, StoredReviewHistoryRecord>();
  async insert(record: NewReviewHistoryRecord): Promise<StoredReviewHistoryRecord> {
    const now = new Date();
    const saved = { ...record, createdAt: now, updatedAt: now };
    this.records.set(record.reviewId, saved);
    return saved;
  }
  async findByReviewId(id: string, owner: string) {
    const found = this.records.get(id);
    return found?.ownerUserId === owner ? found : null;
  }
  async findByReviewIds(ids: string[], owner: string) {
    return ids.flatMap((id) => {
      const found = this.records.get(id);
      return found?.ownerUserId === owner ? [found] : [];
    });
  }
  async deleteByReviewIdAndCapabilityHash(id: string, owner: string, hash: string) {
    const found = this.records.get(id);
    if (!found || found.ownerUserId !== owner || found.capabilityHash !== hash) return false;
    return this.records.delete(id);
  }
}

function createReviewApp() {
  const { app } = createApp();
  const historyRepository = new HistoryRepository();
  const history = new ReviewHistoryService(historyRepository);
  const progress = new ReviewProgressService();
  const calls = { github: [] as number[], ai: [] as string[] };
  const makePull = (installationId: number) => ({
    number: 12, title: `PR for ${installationId}`, body: null, state: 'open', author: { id: 999, login: 'author', type: 'User' },
    head: { branch: 'feature', sha: 'a'.repeat(40) }, base: { branch: 'main', sha: 'b'.repeat(40) },
    createdAt: '2026-11-28T10:00:00Z', updatedAt: '2026-11-28T11:00:00Z', closedAt: null, mergedAt: null,
    draft: false, merged: false, mergeable: null, additions: 1, deletions: 0, changedFiles: 1,
    repository: { id: installationId, name: 'repo', fullName: `owner-${installationId}/repo`, htmlUrl: `https://github.com/owner-${installationId}/repo` },
    htmlUrl: `https://github.com/owner-${installationId}/repo/pull/12`, labels: [], assignees: [],
  });
  const apiClient = {
    getPullRequest: async (id: number) => { calls.github.push(id); return makePull(id); },
    getPullRequestFiles: async (id: number) => {
      calls.github.push(id);
      return {
        files: [{ filename: 'src/index.ts', previousFilename: null, status: 'modified', additions: 1, deletions: 0, changes: 1, blobSha: 'c'.repeat(40), contentsUrl: null, rawUrl: null, patch: '@@ -1 +1,2 @@\n old\n+new', patchAvailable: true, patchTruncated: false, patchOmittedReason: null, isBinary: false }],
        pagination: { page: 1, perPage: 30, totalCount: 1, hasNextPage: false, githubFileLimitReached: false, complete: true },
        limits: { maxFilesPerRequest: 100, maxPatchBytesPerFile: 131072, maxTotalPatchBytes: 1048576, maxResponseBytes: 2097152, patchBytesIncluded: 20, patchesTruncated: 0, patchesOmittedByResponseLimit: 0, responseBytes: 100, responseSizeLimitReached: false },
      };
    },
  } as unknown as GitHubApiClient;
  const emptyAgent = (agentId: string) => ({ execute: async (_input: ReviewAgentInput) => {
    calls.ai.push(agentId);
    return { agentId, status: 'complete', provider: 'test', model: 'test', durationMs: 1, attempts: 1, findingCount: 0, validFindingCount: 0, invalidFindingCount: 0, duplicateFindingCount: 0, inputBytes: 1, findings: [], invalidFindings: [] };
  } });
  // Both route families share the same authenticated installation service; pass a fresh fixture with exact ownership filters.
  const find = (filter: Record<string, unknown>) => installations.filter((item) => Object.entries(filter).every(([key, value]) => (item as unknown as Record<string, unknown>)[key] === value));
  const model = {
    find: (filter: Record<string, unknown>) => ({ sort: () => ({ lean: async () => find(filter) }) }),
    findOne: (filter: Record<string, unknown>) => ({ lean: async () => find(filter)[0] ?? null }),
  } as unknown as Model<GitHubInstallationDocument>;
  const reviewRouter = createCodeAnalysisRouter({
    env, apiClient, installationService: new InstallationService(model), reviewProgress: progress, reviewHistory: history,
    requireAuthentication: createAuthenticationMiddleware(new AuthService(env, new SessionRepository()), env),
    codeAnalyzer: emptyAgent('code-analyzer') as never,
    bugDetection: emptyAgent('bug-detection') as never,
    securityAnalysis: emptyAgent('security-analysis') as never,
  });
  app.use('/api/v1/reviews', reviewRouter);
  return { app, calls, progress, history, historyRepository };
}

function get(app: express.Express, session: 'A' | 'B', path: string) {
  return request(app).get(path).set('Cookie', `patchwork_session=${session.repeat(43)}`);
}

function post(app: express.Express, session: 'A' | 'B', path: string) {
  const token = session.repeat(43);
  const csrf = new AuthService(env, new SessionRepository()).createCsrfToken(token)!;
  return request(app).post(path)
    .set('Cookie', `patchwork_session=${token}`)
    .set('Origin', 'http://localhost:5173')
    .set('x-csrf-token', csrf);
}

test('authenticated users are isolated across GitHub installation, repository, and pull request routes', async () => {
  const { app, calls } = createApp();

  const aInstallations = await get(app, 'A', '/api/v1/github/installations');
  assert.equal(aInstallations.status, 200);
  assert.deepEqual(aInstallations.body.data.map((i: { installationId: number }) => i.installationId), [11]);
  const bInstallations = await get(app, 'B', '/api/v1/github/installations');
  assert.equal(bInstallations.status, 200);
  assert.deepEqual(bInstallations.body.data.map((i: { installationId: number }) => i.installationId), [22]);

  assert.equal((await get(app, 'A', '/api/v1/github/installations/11')).status, 200);
  assert.equal((await get(app, 'B', '/api/v1/github/installations/22')).status, 200);
  for (const id of [11, 33, 44]) {
    assert.equal((await get(app, 'B', `/api/v1/github/installations/${id}`)).status, 404);
    assert.equal((await get(app, 'B', `/api/v1/github/installations/${id}/repositories`)).status, 404);
    assert.equal((await get(app, 'B', `/api/v1/github/installations/${id}/repositories/acme/repo/pulls`)).status, 404);
  }
  assert.deepEqual(calls, [], 'unauthorized installation IDs must be rejected before GitHub API calls');

  const aRepos = await get(app, 'A', '/api/v1/github/installations/11/repositories');
  assert.equal(aRepos.status, 200);
  assert.equal(aRepos.body.data.repositories[0].fullName, 'owner-11/repo');
  const bRepos = await get(app, 'B', '/api/v1/github/installations/22/repositories');
  assert.equal(bRepos.status, 200);
  assert.equal(bRepos.body.data.repositories[0].fullName, 'owner-22/repo');
  const aPulls = await get(app, 'A', '/api/v1/github/installations/11/repositories/acme/repo/pulls');
  assert.equal(aPulls.status, 200);
  assert.equal(aPulls.body.data.pullRequests[0].number, 11);
  const bPulls = await get(app, 'B', '/api/v1/github/installations/22/repositories/acme/repo/pulls');
  assert.equal(bPulls.status, 200);
  assert.equal(bPulls.body.data.pullRequests[0].number, 22);
  assert.deepEqual(calls, [11, 22, 11, 22]);
});

test('authenticated history routes bind reads, summaries, and deletion to their Patchwork owner', async () => {
  const { app, calls, history } = createReviewApp();
  const response = await post(app, 'A', '/api/v1/reviews/installations/11/repositories/owner-11/repo/pulls/12/review');
  assert.equal(response.status, 200);
  const reviewId = response.body.data.reviewId as string;
  const capability = response.headers[REVIEW_HISTORY_CAPABILITY_HEADER];
  assert.ok(reviewId && capability);

  assert.equal((await get(app, 'A', `/api/v1/reviews/history/${reviewId}`).set(REVIEW_HISTORY_CAPABILITY_HEADER, capability)).status, 200);
  const ownerSummary = await post(app, 'A', '/api/v1/reviews/history/summaries').send({ references: [{ reviewId, capability }] });
  assert.equal(ownerSummary.status, 200);
  assert.equal(ownerSummary.body.data[0].reviewId, reviewId);
  assert.equal((await get(app, 'B', `/api/v1/reviews/history/${reviewId}`).set(REVIEW_HISTORY_CAPABILITY_HEADER, capability)).status, 404);
  assert.equal((await request(app).delete(`/api/v1/reviews/history/${reviewId}`).set('Cookie', `patchwork_session=${'B'.repeat(43)}`).set(REVIEW_HISTORY_CAPABILITY_HEADER, capability).set('Origin', 'http://localhost:5173').set('x-csrf-token', new AuthService(env, new SessionRepository()).createCsrfToken('B'.repeat(43))!)).status, 404);
  const summary = await post(app, 'B', '/api/v1/reviews/history/summaries').send({ references: [{ reviewId, capability }] });
  assert.equal(summary.status, 200);
  assert.deepEqual(summary.body.data, []);
  assert.equal((await post(app, 'B', '/api/v1/reviews/history/summaries').send({ references: [{ reviewId: '00000000-0000-4000-8000-000000000000', capability }] })).status, 200);
  assert.equal(history !== undefined, true);
  assert.equal((await get(app, 'A', `/api/v1/reviews/history/${reviewId}`).set(REVIEW_HISTORY_CAPABILITY_HEADER, capability)).status, 200, 'failed cross-user deletion must preserve the owner record');
  assert.equal(calls.ai.length, 3);
  assert.equal(calls.github.length, 2);
});

test('review progress and AI initiation require both installation ownership and owner-bound review credentials', async () => {
  const { app, calls } = createReviewApp();
  const aPath = '/api/v1/reviews/installations/11/repositories/owner-11/repo/pulls/12';
  const bPath = '/api/v1/reviews/installations/22/repositories/owner-22/repo/pulls/12';
  const aSubscription = await post(app, 'A', `${aPath}/review/subscriptions`);
  assert.equal(aSubscription.status, 201);
  const aCredentials = aSubscription.body.data as { reviewId: string; accessToken: string };
  const callsBeforeAttacks = { github: calls.github.length, ai: calls.ai.length };

  const stolenAtAResource = await post(app, 'B', `${aPath}/review`)
    .set('x-review-execution-id', aCredentials.reviewId)
    .set('x-review-access-token', aCredentials.accessToken);
  assert.equal(stolenAtAResource.status, 404);
  const stolenAtBResource = await post(app, 'B', `${bPath}/review`)
    .set('x-review-execution-id', aCredentials.reviewId)
    .set('x-review-access-token', aCredentials.accessToken);
  assert.equal(stolenAtBResource.status, 403);
  const stolenRepositoryAndPull = await post(app, 'B', '/api/v1/reviews/installations/22/repositories/owner-11/repo/pulls/12/review')
    .set('x-review-execution-id', aCredentials.reviewId)
    .set('x-review-access-token', aCredentials.accessToken);
  assert.equal(stolenRepositoryAndPull.status, 403);
  assert.equal((await post(app, 'B', `${aPath}/review/subscriptions`)).status, 404);
  assert.deepEqual({ github: calls.github.length, ai: calls.ai.length }, callsBeforeAttacks, 'unauthorized review attempts must not reach GitHub or AI');

  const aExecution = await post(app, 'A', `${aPath}/review`)
    .set('x-review-execution-id', aCredentials.reviewId)
    .set('x-review-access-token', aCredentials.accessToken);
  assert.equal(aExecution.status, 200);
  assert.equal(calls.ai.length, callsBeforeAttacks.ai + 3);

  const bSubscription = await post(app, 'B', `${bPath}/review/subscriptions`);
  assert.equal(bSubscription.status, 201);
  const bCredentials = bSubscription.body.data as { reviewId: string; accessToken: string };
  const bExecution = await post(app, 'B', `${bPath}/review`)
    .set('x-review-execution-id', bCredentials.reviewId)
    .set('x-review-access-token', bCredentials.accessToken);
  assert.equal(bExecution.status, 200);
  assert.equal(calls.ai.length, callsBeforeAttacks.ai + 6);
  const bHistoryId = bExecution.body.data.reviewId as string;
  const bHistoryCapability = bExecution.headers[REVIEW_HISTORY_CAPABILITY_HEADER] as string;
  assert.equal((await get(app, 'B', `/api/v1/reviews/history/${bHistoryId}`).set(REVIEW_HISTORY_CAPABILITY_HEADER, bHistoryCapability)).status, 200);
  assert.equal((await get(app, 'A', `/api/v1/reviews/history/${bHistoryId}`).set(REVIEW_HISTORY_CAPABILITY_HEADER, bHistoryCapability)).status, 404);
});
