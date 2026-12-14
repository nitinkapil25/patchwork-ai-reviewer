import { describe, expect, it, vi } from 'vitest';
import { ApiClient, ApiError, REVIEW_HISTORY_CAPABILITY_HEADER } from './api';
import type { ReviewHistoryReference, ReviewHistoryStore } from './review-history-store';

const reviewResult = {
  reviewId: '01234567-89ab-4cde-8fab-0123456789ab',
  status: 'failed',
  startedAt: '2026-11-29T10:00:00.000Z',
  durationMs: 12,
  repository: { fullName: 'octo-org/repo' },
  pullRequest: {
    number: 7,
    title: 'Update validation',
    state: 'open',
    headBranch: 'feature/validation',
    baseBranch: 'main',
  },
  diff: {
    rawRetrievalStatus: 'complete',
    parsingStatus: 'complete',
    complete: true,
    page: 1,
    perPage: 30,
    totalCount: 1,
    hasNextPage: false,
    githubFileLimitReached: false,
  },
  agentExecutions: [
    { agentId: 'code-analyzer', status: 'failed', durationMs: 2, attempts: 1, findingCount: 0, validFindingCount: 0, invalidFindingCount: 0, duplicateFindingCount: 0, failureCode: 'AI_PROVIDER_TIMEOUT' },
    { agentId: 'bug-detection', status: 'failed', durationMs: 3, attempts: 1, findingCount: 0, validFindingCount: 0, invalidFindingCount: 0, duplicateFindingCount: 0, failureCode: 'AI_PROVIDER_TIMEOUT' },
    { agentId: 'security-analysis', status: 'failed', durationMs: 4, attempts: 1, findingCount: 0, validFindingCount: 0, invalidFindingCount: 0, duplicateFindingCount: 0, failureCode: 'AI_PROVIDER_TIMEOUT' },
  ],
  findings: [],
  findingCounts: {
    agentReported: 0,
    consolidated: 0,
    invalid: 0,
    duplicates: { withinAgents: 0, acrossAgents: 0, total: 0 },
    bySeverity: { Critical: 0, High: 0, Medium: 0, Low: 0, Informational: 0 },
    byAgent: { 'code-analyzer': 0, 'bug-detection': 0, 'security-analysis': 0 },
  },
  errors: [
    { agentId: 'code-analyzer', code: 'AI_PROVIDER_TIMEOUT' },
    { agentId: 'bug-detection', code: 'AI_PROVIDER_TIMEOUT' },
    { agentId: 'security-analysis', code: 'AI_PROVIDER_TIMEOUT' },
  ],
  partialReasons: ['ALL_AGENTS_FAILED'],
};

function response(
  body: unknown,
  options: { status?: number; ok?: boolean; headers?: HeadersInit } = {},
): Response {
  return {
    ok: options.ok ?? (options.status === undefined || options.status < 400),
    status: options.status ?? 200,
    headers: new Headers(options.headers),
    json: async () => body,
  } as Response;
}

class MemoryReviewHistoryStore implements ReviewHistoryStore {
  readonly references = new Map<string, ReviewHistoryReference>();
  failPut = false;
  failDelete = false;

  async getAll(): Promise<ReviewHistoryReference[]> {
    return [...this.references.values()];
  }

  async get(reviewId: string): Promise<ReviewHistoryReference | undefined> {
    return this.references.get(reviewId);
  }

  async put(reference: ReviewHistoryReference): Promise<void> {
    if (this.failPut) throw new Error('Storage unavailable');
    this.references.set(reference.reviewId, reference);
  }

  async delete(reviewId: string): Promise<void> {
    if (this.failDelete) throw new Error('Storage unavailable');
    this.references.delete(reviewId);
  }
}

const historyCapability = 'H'.repeat(43);
const historySummary = {
  reviewId: reviewResult.reviewId,
  repository: { fullName: 'octo-org/repo' },
  pullRequest: { number: 7, title: 'Update validation' },
  status: 'failed',
  completedAt: '2026-11-29T10:00:00.012Z',
  durationMs: 12,
  findingCount: 0,
};
const historyRecord = {
  reviewId: reviewResult.reviewId,
  schemaVersion: 1,
  installationId: 44,
  repository: { fullName: 'octo-org/repo' },
  pullRequest: { number: 7, title: 'Update validation' },
  status: 'failed',
  completedAt: '2026-11-29T10:00:00.012Z',
  durationMs: 12,
  findingCount: 0,
  execution: reviewResult,
  createdAt: '2026-11-29T10:00:00.100Z',
  updatedAt: '2026-11-29T10:00:00.100Z',
};

describe('ApiClient', () => {
  it('calls the default fetch implementation with the global receiver', async () => {
    vi.stubGlobal('fetch', function (this: unknown) {
      if (this !== globalThis) throw new TypeError('Illegal invocation');
      return Promise.resolve(response({
        success: true,
        data: {
          status: 'healthy',
          configured: true,
          connectivity: 'connected',
          database: 'connected',
        },
      }));
    } as typeof fetch);

    try {
      const client = new ApiClient('/api/v1');

      await expect(client.getIntegrationStatus()).resolves.toEqual({
        status: 'healthy',
        configured: true,
        connectivity: 'connected',
        database: 'connected',
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('uses the configured base URL and existing repository query parameters', async () => {
    const fetcher = vi.fn(async () => response({ success: true, data: {
      repositories: [],
      pagination: {
        page: 2,
        perPage: 20,
        totalCount: null,
        hasNextPage: false,
        sourcePagesScanned: 3,
      },
    } }));
    const client = new ApiClient('https://reviewer.example/api/v1/', fetcher);

    await client.getRepositories(44, {
      page: 2,
      perPage: 20,
      search: 'web api',
      visibility: 'private',
    });

    expect(fetcher).toHaveBeenCalledWith(
      'https://reviewer.example/api/v1/github/installations/44/repositories?page=2&per_page=20&visibility=private&q=web+api',
      { method: 'GET', headers: { accept: 'application/json' }, credentials: 'include' },
    );
  });

  it('parses normalized Pull Requests from the API data envelope', async () => {
    const fetcher = vi.fn(async () => response({
      success: true,
      data: {
        pullRequests: [{
          number: 7,
          title: 'Update validation',
          body: null,
          state: 'open',
          author: { id: 8, login: 'octocat', type: 'User' },
          head: { branch: 'feature/validation', sha: 'a'.repeat(40) },
          base: { branch: 'main', sha: 'b'.repeat(40) },
          createdAt: '2026-11-20T10:00:00Z',
          updatedAt: '2026-11-29T10:00:00Z',
          closedAt: null,
          mergedAt: null,
          draft: false,
          merged: false,
          mergeable: null,
          additions: 4,
          deletions: 1,
          changedFiles: 2,
          repository: {
            id: 2,
            name: 'repo',
            fullName: 'octo-org/repo',
            htmlUrl: 'https://github.com/octo-org/repo',
          },
          htmlUrl: 'https://github.com/octo-org/repo/pull/7',
          labels: [],
          assignees: [],
        }],
        pagination: {
          page: 1,
          perPage: 20,
          totalCount: null,
          hasNextPage: false,
        },
      },
    }));
    const client = new ApiClient('/api/v1', fetcher);

    await expect(client.getPullRequests(44, 'octo-org', 'repo', {
      page: 1,
      perPage: 20,
      state: 'open',
    })).resolves.toMatchObject({
      pullRequests: [{
        number: 7,
        title: 'Update validation',
        author: { login: 'octocat' },
        head: { branch: 'feature/validation' },
        htmlUrl: 'https://github.com/octo-org/repo/pull/7',
      }],
      pagination: { page: 1, perPage: 20, hasNextPage: false },
    });
  });

  it('submits the unified review and returns validated backend data', async () => {
    const fetcher = vi.fn(async () => response({ success: true, data: reviewResult }));
    const client = new ApiClient('/api/v1', fetcher);

    await expect(client.runReview(44, 'octo-org', 'repo', 7)).resolves.toMatchObject({
      reviewId: reviewResult.reviewId,
      status: 'failed',
    });
    expect(fetcher).toHaveBeenCalledWith(
      '/api/v1/reviews/installations/44/repositories/octo-org/repo/pulls/7/review',
      { method: 'POST', headers: { accept: 'application/json' }, credentials: 'include' },
    );
  });

  it('stores the backend capability against the validated review ID', async () => {
    const store = new MemoryReviewHistoryStore();
    const fetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => response(
      { success: true, data: reviewResult },
      { headers: { [REVIEW_HISTORY_CAPABILITY_HEADER]: historyCapability } },
    ));
    const client = new ApiClient('/api/v1', fetcher, store);
    const setItem = vi.spyOn(window.localStorage, 'setItem');

    await client.runReview(44, 'octo-org', 'repo', 7);

    expect(store.references.get(reviewResult.reviewId)).toEqual({
      reviewId: reviewResult.reviewId,
      capability: historyCapability,
    });
    expect(fetcher.mock.calls[0][0]).not.toContain(historyCapability);
    expect(fetcher.mock.calls[0][1]?.headers).not.toHaveProperty(REVIEW_HISTORY_CAPABILITY_HEADER);
    expect(setItem).not.toHaveBeenCalled();
    setItem.mockRestore();
  });

  it('stores a capability for a persisted all-agents-failed result before rethrowing the API error', async () => {
    const store = new MemoryReviewHistoryStore();
    const fetcher = vi.fn(async () => response({
      success: false,
      error: {
        code: 'REVIEW_EXECUTION_FAILED',
        message: 'All review agents failed',
        details: reviewResult,
      },
    }, {
      status: 502,
      headers: { [REVIEW_HISTORY_CAPABILITY_HEADER]: historyCapability },
    }));
    const client = new ApiClient('/api/v1', fetcher, store);

    await expect(client.runReview(44, 'octo-org', 'repo', 7))
      .rejects.toMatchObject({ code: 'REVIEW_EXECUTION_FAILED' });
    expect(store.references.get(reviewResult.reviewId)?.capability).toBe(historyCapability);
  });

  it('rejects malformed capabilities and reports IndexedDB write failures without hiding the review result', async () => {
    const malformedStore = new MemoryReviewHistoryStore();
    const malformedClient = new ApiClient('/api/v1', async () => response(
      { success: true, data: reviewResult },
      { headers: { [REVIEW_HISTORY_CAPABILITY_HEADER]: 'short' } },
    ), malformedStore);
    await expect(malformedClient.runReview(44, 'octo-org', 'repo', 7))
      .rejects.toMatchObject({ code: 'INVALID_RESPONSE', details: reviewResult });

    const failedStore = new MemoryReviewHistoryStore();
    failedStore.failPut = true;
    const failedClient = new ApiClient('/api/v1', async () => response(
      { success: true, data: reviewResult },
      { headers: { [REVIEW_HISTORY_CAPABILITY_HEADER]: historyCapability } },
    ), failedStore);
    await expect(failedClient.runReview(44, 'octo-org', 'repo', 7))
      .rejects.toMatchObject({ code: 'HISTORY_STORAGE_FAILED', details: reviewResult });
  });

  it('prepares an authorized progress subscription and attaches its capability only to the matching review run', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(response({ success: true, data: {
        reviewId: '01234567-89ab-4cde-8fab-0123456789ab',
        accessToken: 'A'.repeat(43),
        expiresAt: '2026-11-29T10:05:00.000Z',
      } }))
      .mockResolvedValueOnce(response({ success: true, data: reviewResult }));
    const client = new ApiClient('/api/v1', fetcher);

    const subscription = await client.prepareReview(44, 'octo-org', 'repo', 7);
    await client.runReview(44, 'octo-org', 'repo', 7, subscription);

    expect(fetcher).toHaveBeenNthCalledWith(
      1,
      '/api/v1/reviews/installations/44/repositories/octo-org/repo/pulls/7/review/subscriptions',
      { method: 'POST', headers: { accept: 'application/json' }, credentials: 'include' },
    );
    expect(fetcher).toHaveBeenNthCalledWith(
      2,
      '/api/v1/reviews/installations/44/repositories/octo-org/repo/pulls/7/review',
      {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'x-review-execution-id': subscription.reviewId,
          'x-review-access-token': subscription.accessToken,
        },
        credentials: 'include',
      },
    );
  });

  it('loads the normalized Pull Request detail endpoint', async () => {
    const fetcher = vi.fn(async () => response({
      success: true,
      data: {
        number: 7,
        title: 'Update validation',
        body: null,
        state: 'open',
        author: { id: 8, login: 'octocat', type: 'User' },
        head: { branch: 'feature/validation', sha: 'a'.repeat(40) },
        base: { branch: 'main', sha: 'b'.repeat(40) },
        createdAt: '2026-11-20T10:00:00Z',
        updatedAt: '2026-11-29T10:00:00Z',
        closedAt: null,
        mergedAt: null,
        draft: false,
        merged: false,
        mergeable: true,
        additions: 4,
        deletions: 1,
        changedFiles: 2,
        repository: {
          id: 2,
          name: 'repo',
          fullName: 'octo-org/repo',
          htmlUrl: 'https://github.com/octo-org/repo',
        },
        htmlUrl: 'https://github.com/octo-org/repo/pull/7',
        labels: [],
        assignees: [],
      },
    }));
    const client = new ApiClient('/api/v1', fetcher);

    await expect(client.getPullRequestDetails(44, 'octo-org', 'repo', 7))
      .resolves.toMatchObject({ number: 7, head: { branch: 'feature/validation' } });
    expect(fetcher).toHaveBeenCalledWith(
      '/api/v1/github/installations/44/repositories/octo-org/repo/pulls/7',
      { method: 'GET', headers: { accept: 'application/json' }, credentials: 'include' },
    );
  });

  it('loads the signed-in user and includes its CSRF token on logout', async () => {
    const csrfToken = 'C'.repeat(43);
    const fetcher = vi.fn()
      .mockResolvedValueOnce(response({
        success: true,
        data: {
          user: {
            id: 'user-88',
            githubUserId: 88,
            githubLogin: 'octocat',
            name: 'Octo Cat',
          },
          csrfToken,
        },
      }))
      .mockResolvedValueOnce(response({
        success: true,
        data: { loggedOut: true },
      }));
    const client = new ApiClient('/api/v1', fetcher);

    await expect(client.getCurrentUser()).resolves.toEqual({
      id: 'user-88',
      githubUserId: 88,
      githubLogin: 'octocat',
      name: 'Octo Cat',
    });
    await expect(client.logout()).resolves.toBeUndefined();
    expect(fetcher).toHaveBeenNthCalledWith(
      1,
      '/api/v1/auth/me',
      { method: 'GET', headers: { accept: 'application/json' }, credentials: 'include' },
    );
    expect(fetcher).toHaveBeenNthCalledWith(
      2,
      '/api/v1/auth/logout',
      {
        method: 'POST',
        headers: { accept: 'application/json', 'x-csrf-token': csrfToken },
        credentials: 'include',
      },
    );
  });

  it('sends session credentials when checking auth and preserves a normal unauthenticated 401', async () => {
    const fetcher = vi.fn(async () => response({
      success: false,
      error: { code: 'AUTHENTICATION_REQUIRED', message: 'Authentication is required' },
    }, { status: 401 }));
    const client = new ApiClient('https://api.example.com/api/v1', fetcher);

    await expect(client.getCurrentUser()).rejects.toMatchObject({
      status: 401,
      code: 'AUTHENTICATION_REQUIRED',
    });
    expect(fetcher).toHaveBeenCalledWith(
      'https://api.example.com/api/v1/auth/me',
      { method: 'GET', headers: { accept: 'application/json' }, credentials: 'include' },
    );
  });

  it('starts a user initiated GitHub installation flow with the session CSRF token', async () => {
    const csrfToken = 'C'.repeat(43);
    const authorizationUrl = `https://github.com/apps/patchwork/installations/new?state=${'S'.repeat(43)}`;
    const fetcher = vi.fn()
      .mockResolvedValueOnce(response({
        success: true,
        data: {
          user: { id: 'user-88', githubUserId: 88, githubLogin: 'octocat', name: null },
          csrfToken,
        },
      }))
      .mockResolvedValueOnce(response({ success: true, data: { connected: false, authorizationUrl } }));
    const client = new ApiClient('/api/v1', fetcher);
    await client.getCurrentUser();

    await expect(client.beginInstallationConnect()).resolves.toEqual({ connected: false, authorizationUrl });
    expect(fetcher).toHaveBeenNthCalledWith(2, '/api/v1/github/installations/connect', {
      method: 'POST',
      headers: { accept: 'application/json', 'x-csrf-token': csrfToken },
      credentials: 'include',
    });
  });

  it('preserves a validated failed review from sanitized API error details', async () => {
    const fetcher = vi.fn(async () => response({
      success: false,
      error: {
        code: 'REVIEW_EXECUTION_FAILED',
        message: 'All review agents failed',
        details: reviewResult,
      },
    }, { status: 502 }));
    const client = new ApiClient('/api/v1', fetcher);

    try {
      await client.runReview(44, 'octo-org', 'repo', 7);
      throw new Error('Expected review to fail');
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      expect(error.status).toBe(502);
      expect(error.code).toBe('REVIEW_EXECUTION_FAILED');
      expect(error.details).toMatchObject({
        status: 'failed',
        errors: expect.arrayContaining([
          expect.objectContaining({ code: 'AI_PROVIDER_TIMEOUT' }),
        ]),
      });
    }
  });

  it('sends stored capabilities in the authorized batch contract and sorts returned summaries', async () => {
    const store = new MemoryReviewHistoryStore();
    const olderId = '11234567-89ab-4cde-8fab-0123456789ab';
    store.references.set(reviewResult.reviewId, {
      reviewId: reviewResult.reviewId,
      capability: historyCapability,
    });
    store.references.set(olderId, { reviewId: olderId, capability: 'I'.repeat(43) });
    const olderSummary = { ...historySummary, reviewId: olderId, completedAt: '2026-11-28T10:00:00.000Z' };
    const fetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      response({ success: true, data: [olderSummary, historySummary] }));
    const client = new ApiClient('/api/v1', fetcher, store);
    const setItem = vi.spyOn(window.localStorage, 'setItem');

    await expect(client.getReviewHistorySummaries()).resolves.toEqual([historySummary, olderSummary]);

    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe('/api/v1/reviews/history/summaries');
    expect(url).not.toContain(historyCapability);
    expect(init?.method).toBe('POST');
    expect(init?.headers).toMatchObject({ 'content-type': 'application/json' });
    expect(JSON.parse(String(init?.body))).toEqual({
      references: [...store.references.values()],
    });
    expect(setItem).not.toHaveBeenCalled();
    setItem.mockRestore();
  });

  it('accepts only the saved-history summaries authorized for the current account', async () => {
    const store = new MemoryReviewHistoryStore();
    const otherId = '11234567-89ab-4cde-8fab-0123456789ab';
    store.references.set(reviewResult.reviewId, {
      reviewId: reviewResult.reviewId,
      capability: historyCapability,
    });
    store.references.set(otherId, {
      reviewId: otherId,
      capability: 'I'.repeat(43),
    });
    const fetcher = vi.fn(async () => response({
      success: true,
      data: [historySummary],
    }));
    const client = new ApiClient('/api/v1', fetcher, store);

    await expect(client.getReviewHistorySummaries()).resolves.toEqual([historySummary]);
  });

  it('splits summary requests into batches of at most fifty references', async () => {
    const store = new MemoryReviewHistoryStore();
    for (let index = 1; index <= 51; index += 1) {
      const suffix = String(index).padStart(12, '0');
      const reviewId = `00000000-0000-4000-8000-${suffix}`;
      store.references.set(reviewId, { reviewId, capability: 'B'.repeat(43) });
    }
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as {
        references: Array<{ reviewId: string }>;
      };
      return response({
        success: true,
        data: body.references.map(({ reviewId }) => ({ ...historySummary, reviewId })),
      });
    });
    const client = new ApiClient('/api/v1', fetcher, store);

    await expect(client.getReviewHistorySummaries()).resolves.toHaveLength(51);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body)).references).toHaveLength(50);
    expect(JSON.parse(String(fetcher.mock.calls[1][1]?.body)).references).toHaveLength(1);
  });

  it('uses the capability header for retrieval and validates the returned snapshot', async () => {
    const store = new MemoryReviewHistoryStore();
    store.references.set(reviewResult.reviewId, {
      reviewId: reviewResult.reviewId,
      capability: historyCapability,
    });
    const fetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      response({ success: true, data: historyRecord }));
    const client = new ApiClient('/api/v1', fetcher, store);

    await expect(client.getReviewHistory(reviewResult.reviewId)).resolves.toMatchObject({
      reviewId: reviewResult.reviewId,
      execution: { status: 'failed' },
    });
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe(`/api/v1/reviews/history/${reviewResult.reviewId}`);
    expect(url).not.toContain(historyCapability);
    expect(init?.headers).toMatchObject({
      [REVIEW_HISTORY_CAPABILITY_HEADER]: historyCapability,
    });
  });

  it('retains the local reference after failed deletion and removes it only after confirmation', async () => {
    const store = new MemoryReviewHistoryStore();
    store.references.set(reviewResult.reviewId, {
      reviewId: reviewResult.reviewId,
      capability: historyCapability,
    });
    const failedClient = new ApiClient('/api/v1', async () => response({
      success: false,
      error: { code: 'REVIEW_HISTORY_NOT_FOUND', message: 'Review history record not found' },
    }, { status: 404 }), store);

    await expect(failedClient.deleteReviewHistory(reviewResult.reviewId))
      .rejects.toMatchObject({ code: 'REVIEW_HISTORY_NOT_FOUND' });
    expect(store.references.has(reviewResult.reviewId)).toBe(true);

    const successfulClient = new ApiClient('/api/v1', async () => response({
      success: true,
      data: { deleted: true },
    }), store);
    await successfulClient.deleteReviewHistory(reviewResult.reviewId);
    expect(store.references.has(reviewResult.reviewId)).toBe(false);
  });

  it('retains a reference when the backend reports an expired or unauthorized capability', async () => {
    const store = new MemoryReviewHistoryStore();
    store.references.set(reviewResult.reviewId, {
      reviewId: reviewResult.reviewId,
      capability: historyCapability,
    });
    const client = new ApiClient('/api/v1', async () => response({
      success: false,
      error: { code: 'REVIEW_HISTORY_NOT_FOUND', message: 'Review history record not found' },
    }, { status: 404 }), store);

    await expect(client.getReviewHistory(reviewResult.reviewId))
      .rejects.toMatchObject({ code: 'REVIEW_HISTORY_NOT_FOUND' });
    expect(store.references.has(reviewResult.reviewId)).toBe(true);
  });

  it('leaves credentials untouched when history responses are malformed or local storage is unavailable', async () => {
    const store = new MemoryReviewHistoryStore();
    store.references.set(reviewResult.reviewId, {
      reviewId: reviewResult.reviewId,
      capability: historyCapability,
    });
    const malformedClient = new ApiClient('/api/v1', async () => response({
      success: true,
      data: [{ ...historySummary, findingCount: -1 }],
    }), store);
    await expect(malformedClient.getReviewHistorySummaries())
      .rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
    expect(store.references.has(reviewResult.reviewId)).toBe(true);

    const unavailableStore = new MemoryReviewHistoryStore();
    unavailableStore.failDelete = true;
    unavailableStore.references.set(reviewResult.reviewId, {
      reviewId: reviewResult.reviewId,
      capability: historyCapability,
    });
    const deleteClient = new ApiClient('/api/v1', async () => response({
      success: true,
      data: { deleted: true },
    }), unavailableStore);
    await expect(deleteClient.deleteReviewHistory(reviewResult.reviewId))
      .rejects.toMatchObject({ code: 'HISTORY_STORAGE_FAILED' });
    expect(unavailableStore.references.has(reviewResult.reviewId)).toBe(true);
  });

  it('refuses to send history capabilities to a non-HTTPS non-local API', async () => {
    const store = new MemoryReviewHistoryStore();
    store.references.set(reviewResult.reviewId, {
      reviewId: reviewResult.reviewId,
      capability: historyCapability,
    });
    const fetcher = vi.fn(async () => response({ success: true, data: historyRecord }));
    const client = new ApiClient('http://reviewer.example/api/v1', fetcher, store);

    await expect(client.getReviewHistory(reviewResult.reviewId))
      .rejects.toMatchObject({ code: 'INSECURE_HISTORY_TRANSPORT' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('rejects malformed responses and sanitizes network errors', async () => {
    const malformedClient = new ApiClient('/api/v1', async () => response({
      success: true,
      data: { repositories: [], pagination: {} },
    }));
    await expect(malformedClient.getRepositories(44, {
      page: 1,
      perPage: 20,
      search: '',
      visibility: 'all',
    })).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });

    const offlineClient = new ApiClient('/api/v1', async () => {
      throw new Error('socket details and local environment');
    });
    await expect(offlineClient.getInstallations()).rejects.toBeInstanceOf(ApiError);
    await expect(offlineClient.getInstallations()).rejects.toMatchObject({
      code: 'NETWORK_ERROR',
      message: 'Could not reach the reviewer API. Check the connection and try again.',
    });
  });
});
