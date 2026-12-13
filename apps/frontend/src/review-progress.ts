import { z } from 'zod';
import type { ReviewProgressEvent } from '@ai-pr-reviewer/shared/review-progress';

const eventBase = {
  eventId: z.string().uuid(),
  sequence: z.number().int().positive(),
  reviewId: z.string().uuid(),
  installationId: z.number().int().positive(),
  repository: z.string().min(1),
  pullRequestNumber: z.number().int().positive(),
  timestamp: z.string().datetime(),
};

const agentIdSchema = z.enum(['code-analyzer', 'bug-detection', 'security-analysis']);
const errorCodeSchema = z.enum([
  'AI_INPUT_LIMIT_EXCEEDED',
  'AI_OUTPUT_INVALID',
  'AI_PROVIDER_NOT_CONFIGURED',
  'AI_PROVIDER_RATE_LIMITED',
  'AI_PROVIDER_TIMEOUT',
  'AI_PROVIDER_UNAVAILABLE',
  'AI_PROVIDER_INVALID_RESPONSE',
  'AI_PROVIDER_REJECTED',
  'AGENT_EXECUTION_FAILED',
  'AGENT_EXECUTION_INVALID',
  'ALL_AGENTS_FAILED',
  'REVIEW_EXECUTION_FAILED',
]);

export const reviewProgressEventSchema = z.discriminatedUnion('type', [
  z.object({ ...eventBase, type: z.literal('review:started'), status: z.literal('running') }).strict(),
  z.object({
    ...eventBase,
    type: z.literal('agent:started'),
    agentId: agentIdSchema,
    status: z.literal('running'),
  }).strict(),
  z.object({
    ...eventBase,
    type: z.literal('agent:completed'),
    agentId: agentIdSchema,
    status: z.enum(['complete', 'partial']),
    durationMs: z.number().int().nonnegative(),
    findingCount: z.number().int().nonnegative(),
    invalidFindingCount: z.number().int().nonnegative(),
    duplicateFindingCount: z.number().int().nonnegative(),
  }).strict(),
  z.object({
    ...eventBase,
    type: z.literal('agent:failed'),
    agentId: agentIdSchema,
    status: z.literal('failed'),
    durationMs: z.number().int().nonnegative(),
    errorCode: errorCodeSchema,
  }).strict(),
  z.object({
    ...eventBase,
    type: z.literal('review:consolidating'),
    status: z.literal('running'),
    findingCount: z.number().int().nonnegative(),
  }).strict(),
  z.object({
    ...eventBase,
    type: z.literal('review:completed'),
    status: z.literal('complete'),
    findingCount: z.number().int().nonnegative(),
    durationMs: z.number().int().nonnegative(),
  }).strict(),
  z.object({
    ...eventBase,
    type: z.literal('review:partial'),
    status: z.literal('partial'),
    findingCount: z.number().int().nonnegative(),
    durationMs: z.number().int().nonnegative(),
  }).strict(),
  z.object({
    ...eventBase,
    type: z.literal('review:failed'),
    status: z.literal('failed'),
    findingCount: z.number().int().nonnegative(),
    durationMs: z.number().int().nonnegative(),
    errorCode: errorCodeSchema,
  }).strict(),
]);

export type ParsedReviewProgressEvent = ReviewProgressEvent & z.infer<typeof reviewProgressEventSchema>;
