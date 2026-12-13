import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import test from 'node:test';
import type { ReviewOrchestrationExecution } from '../agents/review-orchestration/review-orchestration-schema';
import {
  MAX_REVIEW_HISTORY_DOCUMENT_BYTES,
  REVIEW_HISTORY_SCHEMA_VERSION,
  ReviewHistoryModel,
} from './review-history.model';

const reviewId = 'c0a80123-4567-489a-8abc-1234567890ab';
const failureCodes = [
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
] as const;

function execution(
  overrides: Partial<ReviewOrchestrationExecution> = {},
): ReviewOrchestrationExecution {
  return {
    reviewId,
    status: 'complete',
    startedAt: '2026-01-02T03:04:05.000Z',
    durationMs: 30,
    repository: { fullName: 'octo-org/reviewer' },
    pullRequest: {
      number: 42,
      title: 'Handle review history',
      state: 'open',
      headBranch: 'feature/history',
      baseBranch: 'main',
    },
    diff: {
      rawRetrievalStatus: 'complete',
      parsingStatus: 'complete',
      complete: true,
      page: 1,
      perPage: 30,
      totalCount: 0,
      hasNextPage: false,
      githubFileLimitReached: false,
    },
    agentExecutions: [
      'code-analyzer',
      'bug-detection',
      'security-analysis',
    ].map((agentId) => ({
      agentId,
      status: 'complete',
      durationMs: 10,
      attempts: 1,
      findingCount: 0,
      validFindingCount: 0,
      invalidFindingCount: 0,
      duplicateFindingCount: 0,
    })) as ReviewOrchestrationExecution['agentExecutions'],
    findings: [],
    findingCounts: {
      agentReported: 0,
      consolidated: 0,
      invalid: 0,
      duplicates: { withinAgents: 0, acrossAgents: 0, total: 0 },
      bySeverity: {
        Critical: 0,
        High: 0,
        Medium: 0,
        Low: 0,
        Informational: 0,
      },
      byAgent: {
        'code-analyzer': 0,
        'bug-detection': 0,
        'security-analysis': 0,
      },
    },
    errors: [],
    partialReasons: [],
    ...overrides,
  };
}

function historyRecord(
  options: {
    execution?: ReviewOrchestrationExecution;
    reviewId?: string;
    status?: 'complete' | 'partial' | 'failed';
    capabilityHash?: string;
    schemaVersion?: number;
    extra?: Record<string, unknown>;
  } = {},
) {
  const reviewExecution = options.execution ?? execution({
    ...(options.status ? { status: options.status } : {}),
  });
  return new ReviewHistoryModel({
    reviewId: options.reviewId ?? reviewExecution.reviewId,
    schemaVersion: options.schemaVersion ?? REVIEW_HISTORY_SCHEMA_VERSION,
    installationId: 123456,
    ownerUserId: 'patchwork-user-a',
    repository: { fullName: reviewExecution.repository.fullName },
    pullRequest: {
      number: reviewExecution.pullRequest.number,
      title: reviewExecution.pullRequest.title,
    },
    status: options.status ?? reviewExecution.status,
    completedAt: new Date('2026-01-02T03:04:06.000Z'),
    durationMs: reviewExecution.durationMs,
    findingCount: reviewExecution.findingCounts.consolidated,
    capabilityHash: options.capabilityHash ?? 'a'.repeat(64),
    execution: reviewExecution,
    ...options.extra,
  });
}

test('ReviewHistoryModel validates complete, partial, and failed snapshots', async (t) => {
  await t.test('accepts a complete review with no findings', async () => {
    await assert.doesNotReject(historyRecord().validate());
  });

  await t.test('accepts a valid partial review', async () => {
    const partialExecution = execution({
      status: 'partial',
      agentExecutions: execution().agentExecutions.map((agent, index) =>
        index === 0 ? { ...agent, status: 'partial' } : agent),
      partialReasons: ['AGENT_PARTIAL'],
    });
    await assert.doesNotReject(historyRecord({
      execution: partialExecution,
      status: 'partial',
    }).validate());
  });

  await t.test('accepts a valid all-agents-failed result', async () => {
    const failedAgents = execution().agentExecutions.map((agent, index) => ({
      ...agent,
      status: 'failed' as const,
      failureCode: failureCodes[index] ?? 'AGENT_EXECUTION_FAILED',
    }));
    const failedExecution = execution({
      status: 'failed',
      agentExecutions: failedAgents,
      errors: failedAgents.map((agent) => ({
        agentId: agent.agentId,
        code: agent.failureCode,
      })),
      partialReasons: ['ALL_AGENTS_FAILED'],
    });
    await assert.doesNotReject(historyRecord({
      execution: failedExecution,
      status: 'failed',
    }).validate());
  });
});

test('ReviewHistoryModel enforces metadata, capability hash, and schema version', async (t) => {
  await t.test('rejects a review ID that does not match the execution', async () => {
    const doc = historyRecord({
      reviewId: 'd0d80123-4567-489a-8abc-1234567890ab',
    });
    await assert.rejects(doc.validate(), mongoose.Error.ValidationError);
  });

  await t.test('rejects inconsistent top-level status', async () => {
    const doc = historyRecord({ status: 'partial' });
    await assert.rejects(doc.validate(), mongoose.Error.ValidationError);
  });

  await t.test('rejects a non-SHA-256 capability hash', async () => {
    const doc = historyRecord({ capabilityHash: 'not-a-hash' });
    await assert.rejects(doc.validate(), mongoose.Error.ValidationError);
  });

  await t.test('requires an immutable Patchwork owner ID', async () => {
    const doc = historyRecord({ extra: { ownerUserId: undefined } });
    await assert.rejects(doc.validate(), mongoose.Error.ValidationError);
    assert.equal(ReviewHistoryModel.schema.path('ownerUserId')?.options.immutable, true);
  });

  await t.test('rejects unsupported schema versions', async () => {
    const doc = historyRecord({ schemaVersion: REVIEW_HISTORY_SCHEMA_VERSION + 1 });
    await assert.rejects(doc.validate(), mongoose.Error.ValidationError);
  });

  await t.test('rejects unrecognized top-level capability fields', () => {
    assert.throws(() => historyRecord({
      extra: { historyCapability: 'raw-capability-value' },
    }), /historyCapability/);
  });
});

test('ReviewHistoryModel rejects provider errors and unknown execution fields', async (t) => {
  await t.test('rejects raw provider error data without echoing it in validation errors', async () => {
    const sensitiveProviderError = 'provider-secret-error-detail';
    const doc = historyRecord({
      execution: {
        ...execution(),
        rawProviderError: sensitiveProviderError,
      } as ReviewOrchestrationExecution,
    });

    await assert.rejects(doc.validate(), (error: unknown) => {
      assert.ok(error instanceof mongoose.Error.ValidationError);
      assert.equal(error.message.includes(sensitiveProviderError), false);
      return true;
    });
  });

  await t.test('does not select the capability hash by default', () => {
    assert.equal(ReviewHistoryModel.schema.path('capabilityHash')?.options.select, false);
  });
});

test('ReviewHistoryModel enforces the BSON document-size limit', async () => {
  const oversizedTitle = 'x'.repeat(
    Math.floor(MAX_REVIEW_HISTORY_DOCUMENT_BYTES / 2) + 32 * 1024,
  );
  const oversizedExecution = execution({
    pullRequest: {
      ...execution().pullRequest,
      title: oversizedTitle,
    },
  });
  const doc = historyRecord({ execution: oversizedExecution });
  doc.pullRequest.title = oversizedTitle;

  await assert.rejects(doc.validate(), (error: unknown) => {
    assert.ok(error instanceof mongoose.Error.ValidationError);
    assert.match(error.message, /document exceeds the .*byte limit/);
    assert.equal(error.message.includes(oversizedTitle), false);
    return true;
  });
});

test('ReviewHistoryModel has a unique direct-lookup index and strict schema settings', () => {
  const indexes = ReviewHistoryModel.schema.indexes();
  assert.ok(indexes.some(([keys, options]) =>
    keys.reviewId === 1 && options.unique === true));
  assert.equal(ReviewHistoryModel.schema.options.strict, 'throw');
  assert.equal(ReviewHistoryModel.schema.options.versionKey, false);
  assert.equal(ReviewHistoryModel.schema.path('schemaVersion')?.options.immutable, true);
  assert.equal(
    indexes.some(([keys]) => keys.installationId === 1),
    false,
    'History must not be indexed for installation-ID-only listing',
  );
});
