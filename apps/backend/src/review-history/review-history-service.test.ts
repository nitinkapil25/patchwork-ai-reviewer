import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import type { ReviewOrchestrationExecution } from '../agents/review-orchestration/review-orchestration-schema';
import {
  HISTORY_CAPABILITY_PATTERN,
  MAX_REVIEW_HISTORY_BATCH_SIZE,
  ReviewHistoryService,
  type NewReviewHistoryRecord,
  type ReviewHistoryRepository,
  type StoredReviewHistoryRecord,
} from './review-history-service';

const reviewId = 'c0a80123-4567-489a-8abc-1234567890ab';
const otherReviewId = 'd0d80123-4567-489a-8abc-1234567890ab';
const ownerUserId = 'patchwork-user-a';
const otherOwnerUserId = 'patchwork-user-b';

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

function saveInput(
  capability: string,
  reviewExecution = execution(),
  installationId = 123456,
  owner = ownerUserId,
) {
  return {
    installationId,
    ownerUserId: owner,
    execution: reviewExecution,
    capability,
  };
}

class InMemoryReviewHistoryRepository implements ReviewHistoryRepository {
  readonly records = new Map<string, StoredReviewHistoryRecord>();
  findByReviewIdCalls = 0;
  findByReviewIdsCalls = 0;

  async insert(record: NewReviewHistoryRecord): Promise<StoredReviewHistoryRecord> {
    await new Promise<void>((resolve) => setImmediate(resolve));
    if (this.records.has(record.reviewId)) {
      throw Object.assign(new Error('duplicate key'), { code: 11000 });
    }

    const now = new Date();
    const stored = copyRecord({ ...record, createdAt: now, updatedAt: now });
    this.records.set(stored.reviewId, stored);
    return copyRecord(stored);
  }

  async findByReviewId(
    reviewIdValue: string,
    owner: string,
  ): Promise<StoredReviewHistoryRecord | null> {
    this.findByReviewIdCalls += 1;
    const record = this.records.get(reviewIdValue);
    return record?.ownerUserId === owner ? copyRecord(record) : null;
  }

  async findByReviewIds(
    reviewIds: string[],
    owner: string,
  ): Promise<StoredReviewHistoryRecord[]> {
    this.findByReviewIdsCalls += 1;
    return reviewIds.flatMap((id) => {
      const record = this.records.get(id);
      return record?.ownerUserId === owner ? [copyRecord(record)] : [];
    });
  }

  async deleteByReviewIdAndCapabilityHash(
    reviewIdValue: string,
    owner: string,
    capabilityHash: string,
  ): Promise<boolean> {
    const record = this.records.get(reviewIdValue);
    if (!record || record.ownerUserId !== owner || record.capabilityHash !== capabilityHash) return false;
    return this.records.delete(reviewIdValue);
  }
}

function copyRecord(record: StoredReviewHistoryRecord): StoredReviewHistoryRecord {
  return {
    ...record,
    repository: { ...record.repository },
    pullRequest: { ...record.pullRequest },
    completedAt: new Date(record.completedAt),
    createdAt: new Date(record.createdAt),
    updatedAt: new Date(record.updatedAt),
    execution: structuredClone(record.execution),
  };
}

function createService() {
  const repository = new InMemoryReviewHistoryRepository();
  return { repository, service: new ReviewHistoryService(repository) };
}

test('ReviewHistoryService generates independent high-entropy capabilities', () => {
  const { service } = createService();
  const first = service.generateCapability();
  const second = service.generateCapability();

  assert.match(first, HISTORY_CAPABILITY_PATTERN);
  assert.match(second, HISTORY_CAPABILITY_PATTERN);
  assert.notEqual(first, second);
});

test('ReviewHistoryService persists per-finding rejection diagnostics in the saved execution', async () => {
  const { service } = createService();
  const capability = service.generateCapability();
  const rejectionDiagnostics = {
    reportedCount: 1,
    acceptedCount: 0,
    rejectedCount: 1,
    duplicateCount: 0,
    rejections: [{
      findingIndex: 0,
      stage: 'schema_validation' as const,
      reason: 'INVALID_MODEL_FINDING' as const,
      schemaIssues: [{ field: 'category' as const, code: 'invalid_value' as const }],
    }],
  };
  const snapshot = execution({
    status: 'partial',
    agentExecutions: execution().agentExecutions.map((agent) =>
      agent.agentId === 'code-analyzer'
        ? {
          ...agent,
          status: 'partial',
          findingCount: 1,
          invalidFindingCount: 1,
          rejectionDiagnostics,
        }
        : agent),
    findingCounts: {
      ...execution().findingCounts,
      invalid: 1,
    },
    partialReasons: ['AGENT_PARTIAL'],
  });

  await service.save(saveInput(capability, snapshot));
  const reopened = await service.get(ownerUserId, reviewId, capability);

  assert.deepEqual(reopened.execution.agentExecutions[0]?.rejectionDiagnostics, rejectionDiagnostics);
});

test('ReviewHistoryService saves only a SHA-256 capability hash', async () => {
  const { repository, service } = createService();
  const capability = service.generateCapability();

  const result = await service.save(saveInput(capability));
  const stored = repository.records.get(reviewId);

  assert.equal(result.created, true);
  assert.equal(result.record.reviewId, reviewId);
  assert.equal(stored?.capabilityHash, createHash('sha256').update(capability).digest('hex'));
  assert.equal(JSON.stringify(stored).includes(capability), false);
  assert.equal('capabilityHash' in result.record, false);
  assert.equal(result.record.completedAt.toISOString(), '2026-01-02T03:04:05.030Z');
});

test('ReviewHistoryService authorizes lookup only with the matching record capability', async () => {
  const { service } = createService();
  const capability = service.generateCapability();
  await service.save(saveInput(capability));

  const result = await service.get(ownerUserId, reviewId, capability);
  assert.equal(result.reviewId, reviewId);
  assert.equal('capabilityHash' in result, false);

  await assert.rejects(service.get(ownerUserId, reviewId, service.generateCapability()), {
    code: 'REVIEW_HISTORY_NOT_FOUND',
  });
  await assert.rejects(service.get(ownerUserId, reviewId, undefined), {
    code: 'REVIEW_HISTORY_NOT_FOUND',
  });
  await assert.rejects(service.get(ownerUserId, reviewId, 'malformed'), {
    code: 'REVIEW_HISTORY_NOT_FOUND',
  });
  await assert.rejects(service.get(ownerUserId, 'not-a-review-id', capability), {
    code: 'REVIEW_HISTORY_NOT_FOUND',
  });
});

test('ReviewHistoryService prevents cross-record authorization', async () => {
  const { service } = createService();
  const firstCapability = service.generateCapability();
  const secondCapability = service.generateCapability();
  await service.save(saveInput(firstCapability, execution({ reviewId })));
  await service.save(saveInput(secondCapability, execution({ reviewId: otherReviewId })));

  await assert.rejects(service.get(ownerUserId, reviewId, secondCapability), {
    code: 'REVIEW_HISTORY_NOT_FOUND',
  });
  await assert.rejects(service.lookupSummaries(ownerUserId, [
    { reviewId, capability: secondCapability },
  ]), {
    code: 'REVIEW_HISTORY_NOT_FOUND',
  });
});

test('ReviewHistoryService binds history reads, summaries, and deletion to the owner', async () => {
  const { repository, service } = createService();
  const capability = service.generateCapability();
  await service.save(saveInput(capability));

  await assert.rejects(service.get(otherOwnerUserId, reviewId, capability), {
    code: 'REVIEW_HISTORY_NOT_FOUND',
  });
  await assert.rejects(service.delete(otherOwnerUserId, reviewId, capability), {
    code: 'REVIEW_HISTORY_NOT_FOUND',
  });
  assert.deepEqual(await service.lookupSummaries(otherOwnerUserId, [
    { reviewId, capability },
  ]), []);

  assert.equal(repository.records.has(reviewId), true);
  assert.equal((await service.get(ownerUserId, reviewId, capability)).reviewId, reviewId);
});

test('ReviewHistoryService performs bounded, all-authorized summary lookups', async (t) => {
  await t.test('returns summaries without snapshots or capability hashes', async () => {
    const { service } = createService();
    const capability = service.generateCapability();
    await service.save(saveInput(capability));

    const summaries = await service.lookupSummaries(ownerUserId, [{ reviewId, capability }]);
    assert.equal(summaries.length, 1);
    assert.equal(summaries[0]?.reviewId, reviewId);
    assert.equal('execution' in (summaries[0] ?? {}), false);
    assert.equal('capabilityHash' in (summaries[0] ?? {}), false);
  });

  await t.test('rejects batches larger than the configured maximum before querying', async () => {
    const { repository, service } = createService();
    const references = Array.from({ length: MAX_REVIEW_HISTORY_BATCH_SIZE + 1 }, (_, index) => ({
      reviewId: `c0a80123-4567-489a-8abc-${String(index).padStart(12, '0')}`,
      capability: service.generateCapability(),
    }));

    await assert.rejects(service.lookupSummaries(ownerUserId, references), {
      code: 'REVIEW_HISTORY_BATCH_TOO_LARGE',
    });
    assert.equal(repository.findByReviewIdsCalls, 0);
  });

  await t.test('rejects missing and malformed batch credentials', async () => {
    const { service } = createService();
    await assert.rejects(
      service.lookupSummaries(ownerUserId, [{ reviewId, capability: undefined as unknown as string }]),
      { code: 'REVIEW_HISTORY_NOT_FOUND' },
    );
    await assert.rejects(
      service.lookupSummaries(ownerUserId, [{ reviewId, capability: 'malformed' }]),
      { code: 'REVIEW_HISTORY_NOT_FOUND' },
    );
  });

  await t.test('returns only owner-authorized summaries from a mixed reference batch', async () => {
    const { service } = createService();
    const validCapability = service.generateCapability();
    await service.save(saveInput(validCapability));

    const summaries = await service.lookupSummaries(ownerUserId, [
      { reviewId, capability: validCapability },
      { reviewId: otherReviewId, capability: service.generateCapability() },
    ]);

    assert.deepEqual(summaries.map((summary) => summary.reviewId), [reviewId]);
  });
});

test('ReviewHistoryService permanently deletes records and denies later access', async () => {
  const { repository, service } = createService();
  const capability = service.generateCapability();
  await service.save(saveInput(capability));

  await assert.rejects(service.delete(ownerUserId, reviewId, undefined), {
    code: 'REVIEW_HISTORY_NOT_FOUND',
  });
  await assert.rejects(service.delete(ownerUserId, reviewId, 'malformed'), {
    code: 'REVIEW_HISTORY_NOT_FOUND',
  });
  await service.delete(ownerUserId, reviewId, capability);
  assert.equal(repository.records.has(reviewId), false);
  await assert.rejects(service.get(ownerUserId, reviewId, capability), {
    code: 'REVIEW_HISTORY_NOT_FOUND',
  });
  await assert.rejects(service.delete(ownerUserId, reviewId, capability), {
    code: 'REVIEW_HISTORY_NOT_FOUND',
  });
});

test('ReviewHistoryService makes repeated saves idempotent and rejects capability substitution', async () => {
  const { repository, service } = createService();
  const capability = service.generateCapability();

  const first = await service.save(saveInput(capability));
  const repeated = await service.save(saveInput(capability));

  assert.equal(first.created, true);
  assert.equal(repeated.created, false);
  assert.equal(repository.records.size, 1);
  await assert.rejects(service.save(saveInput(service.generateCapability())), {
    code: 'REVIEW_HISTORY_NOT_FOUND',
  });
  await assert.rejects(service.save(saveInput(capability, execution({
    pullRequest: {
      ...execution().pullRequest,
      title: 'A different snapshot',
    },
  }))), {
    code: 'REVIEW_HISTORY_CONFLICT',
  });
  assert.equal((await service.get(ownerUserId, reviewId, capability)).pullRequest.title, 'Handle review history');
});

test('ReviewHistoryService handles concurrent save attempts safely', async (t) => {
  await t.test('same capability and snapshot produce one idempotent record', async () => {
    const { repository, service } = createService();
    const capability = service.generateCapability();

    const results = await Promise.all([
      service.save(saveInput(capability)),
      service.save(saveInput(capability)),
    ]);

    assert.equal(repository.records.size, 1);
    assert.deepEqual(results.map((result) => result.created).sort(), [false, true]);
  });

  await t.test('different capabilities cannot take over a concurrent record', async () => {
    const { repository, service } = createService();
    const capabilities = [service.generateCapability(), service.generateCapability()];

    const results = await Promise.allSettled(
      capabilities.map((capability) => service.save(saveInput(capability))),
    );

    assert.equal(repository.records.size, 1);
    assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
    assert.equal(results.filter((result) => result.status === 'rejected').length, 1);
  });
});

test('ReviewHistoryService rejects malformed save credentials and execution snapshots', async () => {
  const { service } = createService();

  await assert.rejects(service.save(saveInput('missing')), {
    code: 'INVALID_REVIEW_HISTORY_CAPABILITY',
  });
  await assert.rejects(service.save(saveInput(service.generateCapability(), {
    ...execution(),
    rawProviderError: 'must not be persisted',
  } as ReviewOrchestrationExecution)), {
    code: 'INVALID_REVIEW_HISTORY_INPUT',
  });
});
