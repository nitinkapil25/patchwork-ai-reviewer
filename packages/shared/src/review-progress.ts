export type ReviewProgressAgentId =
  | 'code-analyzer'
  | 'bug-detection'
  | 'security-analysis';

export type ReviewProgressStatus = 'complete' | 'partial' | 'failed';

export type ReviewProgressErrorCode =
  | 'AI_INPUT_LIMIT_EXCEEDED'
  | 'AI_OUTPUT_INVALID'
  | 'AI_PROVIDER_NOT_CONFIGURED'
  | 'AI_PROVIDER_RATE_LIMITED'
  | 'AI_PROVIDER_TIMEOUT'
  | 'AI_PROVIDER_UNAVAILABLE'
  | 'AI_PROVIDER_INVALID_RESPONSE'
  | 'AI_PROVIDER_REJECTED'
  | 'AGENT_EXECUTION_FAILED'
  | 'AGENT_EXECUTION_INVALID'
  | 'ALL_AGENTS_FAILED'
  | 'REVIEW_EXECUTION_FAILED';

interface ReviewProgressBase {
  eventId: string;
  sequence: number;
  reviewId: string;
  installationId: number;
  repository: string;
  pullRequestNumber: number;
  timestamp: string;
}

export type ReviewProgressEvent =
  | (ReviewProgressBase & {
      type: 'review:started';
      status: 'running';
    })
  | (ReviewProgressBase & {
      type: 'agent:started';
      agentId: ReviewProgressAgentId;
      status: 'running';
    })
  | (ReviewProgressBase & {
      type: 'agent:completed';
      agentId: ReviewProgressAgentId;
      status: 'complete' | 'partial';
      durationMs: number;
      findingCount: number;
      invalidFindingCount: number;
      duplicateFindingCount: number;
    })
  | (ReviewProgressBase & {
      type: 'agent:failed';
      agentId: ReviewProgressAgentId;
      status: 'failed';
      durationMs: number;
      errorCode: ReviewProgressErrorCode;
    })
  | (ReviewProgressBase & {
      type: 'review:consolidating';
      status: 'running';
      findingCount: number;
    })
  | (ReviewProgressBase & {
      type: 'review:completed';
      status: 'complete';
      findingCount: number;
      durationMs: number;
    })
  | (ReviewProgressBase & {
      type: 'review:partial';
      status: 'partial';
      findingCount: number;
      durationMs: number;
    })
  | (ReviewProgressBase & {
      type: 'review:failed';
      status: 'failed';
      findingCount: number;
      durationMs: number;
      errorCode: ReviewProgressErrorCode;
    });

export interface ReviewSubscriptionRequest {
  reviewId: string;
}

export type ReviewSubscriptionAcknowledgement =
  | { ok: true }
  | { ok: false; code: 'INVALID_SUBSCRIPTION' };

export interface ReviewProgressServerToClientEvents {
  'review:started': (event: Extract<ReviewProgressEvent, { type: 'review:started' }>) => void;
  'agent:started': (event: Extract<ReviewProgressEvent, { type: 'agent:started' }>) => void;
  'agent:completed': (event: Extract<ReviewProgressEvent, { type: 'agent:completed' }>) => void;
  'agent:failed': (event: Extract<ReviewProgressEvent, { type: 'agent:failed' }>) => void;
  'review:consolidating': (event: Extract<ReviewProgressEvent, { type: 'review:consolidating' }>) => void;
  'review:completed': (event: Extract<ReviewProgressEvent, { type: 'review:completed' }>) => void;
  'review:partial': (event: Extract<ReviewProgressEvent, { type: 'review:partial' }>) => void;
  'review:failed': (event: Extract<ReviewProgressEvent, { type: 'review:failed' }>) => void;
}

export interface ReviewProgressClientToServerEvents {
  'review:subscribe': (
    request: ReviewSubscriptionRequest,
    acknowledge: (result: ReviewSubscriptionAcknowledgement) => void,
  ) => void;
}

export interface ReviewProgressSocketData {
  authorizedReviewId?: string;
  authenticatedUserId?: string;
}
