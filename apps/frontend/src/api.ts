import type {
  GitHubInstallation,
  IntegrationStatus,
  PullRequestDetail,
  PullRequestPage,
  RepositoryPage,
  ReviewHistoryRecord,
  ReviewHistorySummary,
  ReviewExecution,
  PullRequestState,
  Visibility,
  AuthenticatedUser,
} from './types';
import {
  authenticatedUserSchema,
  installationSchema,
  integrationStatusSchema,
  pullRequestPageSchema,
  pullRequestDetailSchema,
  repositoryPageSchema,
  reviewHistoryRecordSchema,
  reviewHistorySummarySchema,
  reviewExecutionSchema,
} from './types';
import {
  IndexedDbReviewHistoryStore,
  type ReviewHistoryReference,
  type ReviewHistoryStore,
} from './review-history-store';
import { z } from 'zod';

export const REVIEW_HISTORY_CAPABILITY_HEADER = 'x-review-history-capability';
const REVIEW_HISTORY_CAPABILITY_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const REVIEW_HISTORY_BATCH_SIZE = 50;

interface ApiEnvelope {
  success?: boolean;
  data?: unknown;
  error?: {
    code?: string;
    message?: string;
    details?: unknown;
  };
}

const reviewSubscriptionSchema = z.object({
  reviewId: z.string().uuid(),
  accessToken: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  expiresAt: z.string().datetime(),
}).strict();

export type ReviewSubscription = z.infer<typeof reviewSubscriptionSchema>;

const apiEnvelopeSchema = z.object({
  success: z.boolean(),
  data: z.unknown().optional(),
  error: z.object({
    code: z.string().optional(),
    message: z.string().optional(),
    details: z.unknown().optional(),
  }).optional(),
});

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export class ApiClient {
  private csrfToken: string | null = null;

  constructor(
    private readonly baseUrl: string,
    private readonly fetcher: typeof fetch = fetch.bind(globalThis),
    private readonly historyStore: ReviewHistoryStore = new IndexedDbReviewHistoryStore(),
  ) {}

  getLoginUrl(): string {
    return `${this.baseUrl.replace(/\/+$/, '')}/auth/github`;
  }

  async beginInstallationConnect(): Promise<{ connected: true } | { connected: false; authorizationUrl: string }> {
    const data = await this.request('/github/installations/connect', { method: 'POST' });
    const parsed = z.discriminatedUnion('connected', [
      z.object({ connected: z.literal(true) }).strict(),
      z.object({ connected: z.literal(false), authorizationUrl: z.string().url() }).strict(),
    ]).safeParse(data);
    if (!parsed.success) {
      throw new ApiError('The server returned invalid GitHub installation data.', 502, 'INVALID_RESPONSE');
    }
    if (parsed.data.connected) return parsed.data;
    const url = new URL(parsed.data.authorizationUrl);
    if (url.origin !== 'https://github.com'
      || !/^\/apps\/[A-Za-z0-9-]+\/installations\/new$/.test(url.pathname)
      || !url.searchParams.has('state')) {
      throw new ApiError('The server returned an unsafe GitHub installation URL.', 502, 'INVALID_RESPONSE');
    }
    return { connected: false, authorizationUrl: url.toString() };
  }

  async getCurrentUser(): Promise<AuthenticatedUser> {
    const data = await this.request('/auth/me');
    const parsed = z.object({
      user: authenticatedUserSchema,
      csrfToken: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    }).strict().safeParse(data);
    if (!parsed.success) {
      throw new ApiError('The server returned invalid authenticated user data.', 502, 'INVALID_RESPONSE');
    }
    this.csrfToken = parsed.data.csrfToken;
    return parsed.data.user;
  }

  async logout(): Promise<void> {
    const data = await this.request('/auth/logout', { method: 'POST' });
    parseResponse(z.object({ loggedOut: z.literal(true) }).strict(), data, 'logout');
    this.csrfToken = null;
  }

  async getIntegrationStatus(): Promise<IntegrationStatus> {
    const data = await this.request('/github/status', {
      allowErrorData: true,
    });
    return parseResponse(integrationStatusSchema, data, 'integration status');
  }

  async getInstallations(): Promise<GitHubInstallation[]> {
    const data = await this.request('/github/installations');
    return parseResponse(z.array(installationSchema), data, 'installations');
  }

  async getRepositories(
    installationId: number,
    options: { page: number; perPage: number; search: string; visibility: Visibility | 'all' },
  ): Promise<RepositoryPage> {
    const query = new URLSearchParams({
      page: String(options.page),
      per_page: String(options.perPage),
      visibility: options.visibility,
    });
    if (options.search.trim()) query.set('q', options.search.trim());
    const data = await this.request(
      `/github/installations/${installationId}/repositories?${query}`,
    );
    return parseResponse(repositoryPageSchema, data, 'repositories');
  }

  async getPullRequests(
    installationId: number,
    owner: string,
    repo: string,
    options: { page: number; perPage: number; state: PullRequestState },
  ): Promise<PullRequestPage> {
    const query = new URLSearchParams({
      page: String(options.page),
      per_page: String(options.perPage),
      state: options.state,
      sort: 'updated',
      direction: 'desc',
    });
    const data = await this.request(
      `/github/installations/${installationId}/repositories/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls?${query}`,
    );
    return parseResponse(pullRequestPageSchema, data, 'pull requests');
  }

  async getPullRequestDetails(
    installationId: number,
    owner: string,
    repo: string,
    pullNumber: number,
  ): Promise<PullRequestDetail> {
    const data = await this.request(
      `/github/installations/${installationId}/repositories/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${pullNumber}`,
    );
    return parseResponse(pullRequestDetailSchema, data, 'pull request details');
  }

  async runReview(
    installationId: number,
    owner: string,
    repo: string,
    pullNumber: number,
    subscription?: Pick<ReviewSubscription, 'reviewId' | 'accessToken'>,
  ): Promise<ReviewExecution> {
    let historyCapability: string | null = null;
    let data: unknown;
    try {
      data = await this.request(
        `/reviews/installations/${installationId}/repositories/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${pullNumber}/review`,
        {
          method: 'POST',
          headers: subscription ? {
            'x-review-execution-id': subscription.reviewId,
            'x-review-access-token': subscription.accessToken,
          } : undefined,
          requireSecureTransport: true,
          onHistoryCapability: (value) => { historyCapability = value; },
        },
      );
    } catch (error) {
      const failedReview = error instanceof ApiError
        ? reviewExecutionSchema.safeParse(error.details)
        : undefined;
      if (failedReview?.success && historyCapability !== null) {
        await this.saveHistoryReference(failedReview.data, historyCapability);
      }
      throw error;
    }

    const execution = parseResponse(reviewExecutionSchema, data, 'review');
    if (historyCapability !== null) {
      await this.saveHistoryReference(execution, historyCapability);
    }
    return execution;
  }

  async prepareReview(
    installationId: number,
    owner: string,
    repo: string,
    pullNumber: number,
  ): Promise<ReviewSubscription> {
    const data = await this.request(
      `/reviews/installations/${installationId}/repositories/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${pullNumber}/review/subscriptions`,
      { method: 'POST' },
    );
    return parseResponse(reviewSubscriptionSchema, data, 'review subscription');
  }

  async getReviewHistorySummaries(): Promise<ReviewHistorySummary[]> {
    const references = await this.getStoredReferences();
    const summaries: ReviewHistorySummary[] = [];

    for (let offset = 0; offset < references.length; offset += REVIEW_HISTORY_BATCH_SIZE) {
      const batch = references.slice(offset, offset + REVIEW_HISTORY_BATCH_SIZE);
      const data = await this.request('/reviews/history/summaries', {
        method: 'POST',
        body: { references: batch },
        requireSecureTransport: true,
      });
      const batchSummaries = parseResponse(
        z.array(reviewHistorySummarySchema),
        data,
        'review history summaries',
      );
      const requestedIds = new Set(batch.map((reference) => reference.reviewId));
      const returnedIds = new Set(batchSummaries.map((summary) => summary.reviewId));
      if (returnedIds.size !== batchSummaries.length
        || [...returnedIds].some((reviewId) => !requestedIds.has(reviewId))) {
        throw new ApiError(
          'The server returned invalid review history summaries.',
          502,
          'INVALID_RESPONSE',
        );
      }
      summaries.push(...batchSummaries);
    }

    return summaries.sort(
      (left, right) => Date.parse(right.completedAt) - Date.parse(left.completedAt),
    );
  }

  async getReviewHistory(reviewId: string): Promise<ReviewHistoryRecord> {
    const reference = await this.getStoredReference(reviewId);
    const data = await this.request(
      `/reviews/history/${encodeURIComponent(reviewId)}`,
      {
        headers: { [REVIEW_HISTORY_CAPABILITY_HEADER]: reference.capability },
        requireSecureTransport: true,
      },
    );
    const record = parseResponse(reviewHistoryRecordSchema, data, 'review history');
    if (record.reviewId !== reviewId) {
      throw new ApiError('The server returned a different review history record.', 502, 'INVALID_RESPONSE');
    }
    return record;
  }

  async deleteReviewHistory(reviewId: string): Promise<void> {
    const reference = await this.getStoredReference(reviewId);
    const data = await this.request(
      `/reviews/history/${encodeURIComponent(reviewId)}`,
      {
        method: 'DELETE',
        headers: { [REVIEW_HISTORY_CAPABILITY_HEADER]: reference.capability },
        requireSecureTransport: true,
      },
    );
    parseResponse(z.object({ deleted: z.literal(true) }).strict(), data, 'review history deletion');
    try {
      await this.historyStore.delete(reviewId);
    } catch {
      throw new ApiError(
        'The review was deleted, but its local access reference could not be removed.',
        500,
        'HISTORY_STORAGE_FAILED',
      );
    }
  }

  private async request(
    path: string,
    options: {
      method?: 'GET' | 'POST' | 'DELETE';
      allowErrorData?: boolean;
      headers?: Record<string, string>;
      body?: unknown;
      requireSecureTransport?: boolean;
      onHistoryCapability?: (value: string | null) => void;
    } = {},
  ): Promise<unknown> {
    const url = `${this.baseUrl.replace(/\/+$/, '')}${path}`;
    if (options.requireSecureTransport) assertSecureCapabilityTransport(url);

    const headers: Record<string, string> = {
      accept: 'application/json',
      ...options.headers,
    };
    if (options.method && options.method !== 'GET' && this.csrfToken) {
      headers['x-csrf-token'] = this.csrfToken;
    }
    if (options.body !== undefined) headers['content-type'] = 'application/json';

    let response: Response;
    try {
      response = await this.fetcher(url, {
        method: options.method ?? 'GET',
        headers,
        credentials: 'include',
        ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      });
    } catch {
      throw new ApiError('Could not reach the reviewer API. Check the connection and try again.', 0, 'NETWORK_ERROR');
    }

    options.onHistoryCapability?.(response.headers.get(REVIEW_HISTORY_CAPABILITY_HEADER));

    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new ApiError('The reviewer API returned an unreadable response.', response.status, 'INVALID_RESPONSE');
    }
    const parsedEnvelope = apiEnvelopeSchema.safeParse(body);
    if (!parsedEnvelope.success) {
      throw new ApiError('The reviewer API returned an invalid response.', response.status, 'INVALID_RESPONSE');
    }

    const envelope: ApiEnvelope = parsedEnvelope.data;
    if ((!response.ok || envelope.success === false)
      && !(options.allowErrorData && envelope.data !== undefined)) {
      const details = envelope.error?.details;
      const parsedFailure = details === undefined
        ? undefined
        : reviewExecutionSchema.safeParse(details);
      const failedReview = parsedFailure?.success ? parsedFailure.data : undefined;
      throw new ApiError(
        envelope.error?.message ?? 'The request could not be completed.',
        response.status,
        envelope.error?.code ?? 'REQUEST_FAILED',
        failedReview ?? details,
      );
    }
    if (envelope.data === undefined) {
      throw new ApiError('The reviewer API response did not contain data.', response.status, 'INVALID_RESPONSE');
    }
    return envelope.data;
  }

  private async saveHistoryReference(
    execution: ReviewExecution,
    capability: string,
  ): Promise<void> {
    if (!REVIEW_HISTORY_CAPABILITY_PATTERN.test(capability)) {
      throw new ApiError(
        'The reviewer API returned invalid review-history credentials.',
        502,
        'INVALID_RESPONSE',
        execution,
      );
    }

    try {
      await this.historyStore.put({ reviewId: execution.reviewId, capability });
    } catch {
      throw new ApiError(
        'The review completed, but its history access could not be saved in this browser.',
        500,
        'HISTORY_STORAGE_FAILED',
        execution,
      );
    }
  }

  private async getStoredReferences(): Promise<ReviewHistoryReference[]> {
    try {
      return await this.historyStore.getAll();
    } catch {
      throw new ApiError(
        'Review-history storage is unavailable in this browser.',
        0,
        'HISTORY_STORAGE_UNAVAILABLE',
      );
    }
  }

  private async getStoredReference(reviewId: string): Promise<ReviewHistoryReference> {
    if (!z.string().uuid().safeParse(reviewId).success) {
      throw new ApiError('The review ID is invalid.', 400, 'INVALID_REVIEW_ID');
    }

    let reference: ReviewHistoryReference | undefined;
    try {
      reference = await this.historyStore.get(reviewId);
    } catch {
      throw new ApiError(
        'Review-history storage is unavailable in this browser.',
        0,
        'HISTORY_STORAGE_UNAVAILABLE',
      );
    }
    if (!reference) {
      throw new ApiError(
        'No saved access reference exists for this review in this browser.',
        404,
        'HISTORY_REFERENCE_NOT_FOUND',
      );
    }
    return reference;
  }
}

function parseResponse<T>(
  schema: z.ZodType<T>,
  value: unknown,
  label: string,
): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new ApiError(`The server returned invalid ${label} data.`, 502, 'INVALID_RESPONSE');
  }
  return parsed.data;
}

function assertSecureCapabilityTransport(url: string): void {
  const base = typeof window === 'undefined' ? 'http://localhost/' : window.location.href;
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url, base);
  } catch {
    throw new ApiError('Review-history credentials require a secure API URL.', 0, 'INSECURE_HISTORY_TRANSPORT');
  }

  const hostname = parsedUrl.hostname.toLowerCase();
  const isLoopback = hostname === 'localhost'
    || hostname === '127.0.0.1'
    || hostname === '[::1]';
  if (parsedUrl.protocol !== 'https:' && !isLoopback) {
    throw new ApiError('Review-history credentials require HTTPS.', 0, 'INSECURE_HISTORY_TRANSPORT');
  }
}

const apiBaseUrl = import.meta.env.VITE_API_BASE_URL || '/api/v1';
export const api = new ApiClient(apiBaseUrl);
