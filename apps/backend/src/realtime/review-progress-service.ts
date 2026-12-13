import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type {
  ReviewProgressAgentId,
  ReviewProgressErrorCode,
  ReviewProgressEvent,
  ReviewProgressStatus,
} from '@ai-pr-reviewer/shared/review-progress';
import { AppError } from '../utils/errors';
import type { ReviewAgentInput } from '../agents/review-input';

const MAX_ACTIVE_REVIEWS = 12;
const MAX_REVIEW_RECORDS = 100;
const PENDING_TTL_MS = 5 * 60 * 1000;
const COMPLETED_TTL_MS = 15 * 60 * 1000;
const ACCESS_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export interface ReviewProgressResource {
  installationId: number;
  repository: string;
  pullRequestNumber: number;
}

interface ReviewProgressRecord extends ReviewProgressResource {
  ownerUserId: string;
  reviewId: string;
  accessTokenHash: Buffer;
  input: ReviewAgentInput | null;
  state: 'pending' | 'running' | 'complete';
  expiresAt: number;
  events: ReviewProgressEvent[];
  sequence: number;
}

type ReviewProgressPayload = ReviewProgressEvent extends infer Event
  ? Event extends ReviewProgressEvent
    ? Omit<Event, 'eventId' | 'sequence' | 'reviewId' | 'installationId' | 'repository' | 'pullRequestNumber' | 'timestamp'>
    : never
  : never;

export interface ReviewProgressCredentials {
  reviewId: string;
  accessToken: string;
  expiresAt: string;
}

export interface ReviewProgressReporter {
  reviewStarted(): void;
  agentStarted(agentId: ReviewProgressAgentId): void;
  agentCompleted(
    agentId: ReviewProgressAgentId,
    status: 'complete' | 'partial',
    durationMs: number,
    findingCount: number,
    invalidFindingCount: number,
    duplicateFindingCount: number,
  ): void;
  agentFailed(
    agentId: ReviewProgressAgentId,
    durationMs: number,
    errorCode: ReviewProgressErrorCode,
  ): void;
  reviewConsolidating(findingCount: number): void;
  reviewFinished(
    status: ReviewProgressStatus,
    findingCount: number,
    durationMs: number,
    errorCode?: ReviewProgressErrorCode,
  ): void;
}

export class ReviewProgressService {
  private readonly records = new Map<string, ReviewProgressRecord>();
  private readonly listeners = new Set<(event: ReviewProgressEvent) => void>();

  constructor(private readonly now: () => number = Date.now) {}

  register(
    ownerUserId: string,
    resource: ReviewProgressResource,
    input: ReviewAgentInput,
  ): ReviewProgressCredentials {
    if (typeof ownerUserId !== 'string'
      || ownerUserId.length === 0
      || ownerUserId.length > 128) {
      throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required');
    }
    if (input.repository.fullName.toLowerCase() !== resource.repository.toLowerCase()
      || input.pullRequest.number !== resource.pullRequestNumber) {
      throw new AppError(400, 'INVALID_REVIEW_INPUT', 'Prepared review input does not match its resource');
    }
    this.pruneExpired();
    const activeCount = [...this.records.values()]
      .filter((record) => record.state !== 'complete').length;
    if (activeCount >= MAX_ACTIVE_REVIEWS || this.records.size >= MAX_REVIEW_RECORDS) {
      throw new AppError(429, 'REVIEW_CAPACITY_EXCEEDED', 'Review progress capacity is temporarily full');
    }

    const reviewId = randomUUID();
    const accessToken = randomBytes(32).toString('base64url');
    const expiresAt = this.now() + PENDING_TTL_MS;
    this.records.set(reviewId, {
      ...resource,
      ownerUserId,
      reviewId,
      accessTokenHash: hashToken(accessToken),
      input,
      state: 'pending',
      expiresAt,
      events: [],
      sequence: 0,
    });

    return {
      reviewId,
      accessToken,
      expiresAt: new Date(expiresAt).toISOString(),
    };
  }

  claim(
    ownerUserId: string,
    reviewId: string,
    accessToken: string,
    resource: ReviewProgressResource,
    pagination: { page: number; perPage: number },
  ): ReviewAgentInput {
    const record = this.authorize(ownerUserId, reviewId, accessToken);
    if (!record || !sameResource(record, resource)) {
      throw new AppError(403, 'REVIEW_SUBSCRIPTION_UNAUTHORIZED', 'Review subscription is invalid or expired');
    }
    if (record.state !== 'pending' || !record.input) {
      throw new AppError(409, 'REVIEW_EXECUTION_ALREADY_STARTED', 'This review execution has already started');
    }
    if (record.input.diff.page !== pagination.page
      || record.input.diff.perPage !== pagination.perPage) {
      throw new AppError(409, 'REVIEW_INPUT_MISMATCH', 'Review request does not match the prepared input');
    }

    record.state = 'running';
    record.expiresAt = Number.POSITIVE_INFINITY;
    return record.input;
  }

  getSubscription(
    ownerUserId: string,
    reviewId: string,
    accessToken: string,
  ): { roomName: string; events: ReviewProgressEvent[] } | undefined {
    const record = this.authorize(ownerUserId, reviewId, accessToken);
    if (!record) return undefined;
    return {
      roomName: roomName(record.reviewId),
      events: [...record.events],
    };
  }

  createReporter(reviewId: string): ReviewProgressReporter {
    const emit = (
      event: ReviewProgressPayload,
    ) => this.publish(reviewId, event);

    return {
      reviewStarted: () => emit({ type: 'review:started', status: 'running' }),
      agentStarted: (agentId) => emit({ type: 'agent:started', agentId, status: 'running' }),
      agentCompleted: (
        agentId,
        status,
        durationMs,
        findingCount,
        invalidFindingCount,
        duplicateFindingCount,
      ) => emit({
        type: 'agent:completed',
        agentId,
        status,
        durationMs,
        findingCount,
        invalidFindingCount,
        duplicateFindingCount,
      }),
      agentFailed: (agentId, durationMs, errorCode) => emit({
        type: 'agent:failed',
        agentId,
        status: 'failed',
        durationMs,
        errorCode,
      }),
      reviewConsolidating: (findingCount) => emit({
        type: 'review:consolidating',
        status: 'running',
        findingCount,
      }),
      reviewFinished: (status, findingCount, durationMs, errorCode) => {
        if (status === 'failed') {
          emit({
            type: 'review:failed',
            status,
            findingCount,
            durationMs,
            errorCode: errorCode ?? 'ALL_AGENTS_FAILED',
          });
        } else if (status === 'partial') {
          emit({ type: 'review:partial', status, findingCount, durationMs });
        } else {
          emit({ type: 'review:completed', status, findingCount, durationMs });
        }
        this.finish(reviewId);
      },
    };
  }

  onEvent(listener: (event: ReviewProgressEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private authorize(
    ownerUserId: string,
    reviewId: string,
    accessToken: string,
  ): ReviewProgressRecord | undefined {
    this.pruneExpired();
    const record = this.records.get(reviewId);
    const providedHash = hashToken(ACCESS_TOKEN_PATTERN.test(accessToken) ? accessToken : '');
    if (!record
      || record.ownerUserId !== ownerUserId
      || !timingSafeEqual(record.accessTokenHash, providedHash)) return undefined;
    return record;
  }

  private publish(
    reviewId: string,
    event: ReviewProgressPayload,
  ): void {
    const record = this.records.get(reviewId);
    if (!record || record.state !== 'running') return;

    const metadata = {
      eventId: randomUUID(),
      sequence: ++record.sequence,
      reviewId: record.reviewId,
      installationId: record.installationId,
      repository: record.repository,
      pullRequestNumber: record.pullRequestNumber,
      timestamp: new Date(this.now()).toISOString(),
    };
    const progressEvent = { ...event, ...metadata } as ReviewProgressEvent;
    record.events.push(progressEvent);
    for (const listener of this.listeners) listener(progressEvent);
  }

  private finish(reviewId: string): void {
    const record = this.records.get(reviewId);
    if (!record) return;
    record.input = null;
    record.state = 'complete';
    record.expiresAt = this.now() + COMPLETED_TTL_MS;
  }

  private pruneExpired(): void {
    const now = this.now();
    for (const [reviewId, record] of this.records) {
      if (record.expiresAt <= now) this.records.delete(reviewId);
    }
  }
}

export function reviewRoomName(reviewId: string): string {
  return roomName(reviewId);
}

function roomName(reviewId: string): string {
  return `review:${reviewId}`;
}

function hashToken(token: string): Buffer {
  return createHash('sha256').update(token).digest();
}

function sameResource(
  expected: ReviewProgressResource,
  received: ReviewProgressResource,
): boolean {
  return expected.installationId === received.installationId
    && expected.repository.toLowerCase() === received.repository.toLowerCase()
    && expected.pullRequestNumber === received.pullRequestNumber;
}
