import assert from 'node:assert/strict';
import test from 'node:test';
import type { ReviewAgentInput } from '../agents/review-input';
import { ReviewProgressService } from './review-progress-service';

const input: ReviewAgentInput = {
  repository: { fullName: 'octo-org/repo' },
  pullRequest: {
    number: 7,
    title: 'Review progress',
    body: null,
    bodyTruncated: false,
    state: 'open',
    headBranch: 'feature',
    baseBranch: 'main',
  },
  diff: {
    rawRetrievalStatus: 'complete',
    parsingStatus: 'complete',
    page: 1,
    perPage: 30,
    totalCount: 0,
    hasNextPage: false,
    githubFileLimitReached: false,
    complete: true,
    files: [],
  },
};
const ownerUserId = 'patchwork-user-a';
const otherUserId = 'patchwork-user-b';

test('review progress registration and capability authorization', async (t) => {
  await t.test('binds the capability to one review and the validated repository resource', () => {
    const progress = new ReviewProgressService();
    const credentials = progress.register(ownerUserId, {
      installationId: 13,
      repository: 'octo-org/repo',
      pullRequestNumber: 7,
    }, input);

    assert.equal(progress.getSubscription(ownerUserId, credentials.reviewId, 'A'.repeat(43)), undefined);
    assert.equal(progress.getSubscription(ownerUserId, '00000000-0000-4000-8000-000000000000', credentials.accessToken), undefined);
    assert.deepEqual(progress.getSubscription(ownerUserId, credentials.reviewId, credentials.accessToken)?.events, []);
    assert.throws(() => progress.claim(ownerUserId, credentials.reviewId, credentials.accessToken, {
      installationId: 14,
      repository: 'octo-org/repo',
      pullRequestNumber: 7,
    }, { page: 1, perPage: 30 }), { code: 'REVIEW_SUBSCRIPTION_UNAUTHORIZED' });
    assert.throws(() => progress.claim(ownerUserId, credentials.reviewId, credentials.accessToken, {
      installationId: 13,
      repository: 'octo-org/other',
      pullRequestNumber: 7,
    }, { page: 1, perPage: 30 }), { code: 'REVIEW_SUBSCRIPTION_UNAUTHORIZED' });

    assert.equal(
      progress.getSubscription(otherUserId, credentials.reviewId, credentials.accessToken),
      undefined,
    );
    assert.throws(() => progress.claim(
      otherUserId,
      credentials.reviewId,
      credentials.accessToken,
      {
        installationId: 13,
        repository: 'octo-org/repo',
        pullRequestNumber: 7,
      },
      { page: 1, perPage: 30 },
    ), { code: 'REVIEW_SUBSCRIPTION_UNAUTHORIZED' });

    const claimedInput = progress.claim(ownerUserId, credentials.reviewId, credentials.accessToken, {
      installationId: 13,
      repository: 'OCTO-ORG/REPO',
      pullRequestNumber: 7,
    }, { page: 1, perPage: 30 });
    assert.equal(claimedInput, input);
    assert.throws(() => progress.claim(ownerUserId, credentials.reviewId, credentials.accessToken, {
      installationId: 13,
      repository: 'octo-org/repo',
      pullRequestNumber: 7,
    }, { page: 1, perPage: 30 }), { code: 'REVIEW_EXECUTION_ALREADY_STARTED' });
  });

  await t.test('buffers sequenced lifecycle events and releases prepared input at completion', () => {
    const progress = new ReviewProgressService();
    const credentials = progress.register(ownerUserId, {
      installationId: 13,
      repository: 'octo-org/repo',
      pullRequestNumber: 7,
    }, input);
    progress.claim(ownerUserId, credentials.reviewId, credentials.accessToken, {
      installationId: 13,
      repository: 'octo-org/repo',
      pullRequestNumber: 7,
    }, { page: 1, perPage: 30 });
    const reporter = progress.createReporter(credentials.reviewId);
    reporter.reviewStarted();
    reporter.agentStarted('code-analyzer');
    reporter.agentCompleted('code-analyzer', 'complete', 12, 2, 0, 0);
    reporter.reviewConsolidating(2);
    reporter.reviewFinished('partial', 2, 30);

    const replay = progress.getSubscription(ownerUserId, credentials.reviewId, credentials.accessToken);
    assert.deepEqual(replay?.events.map((event) => event.type), [
      'review:started',
      'agent:started',
      'agent:completed',
      'review:consolidating',
      'review:partial',
    ]);
    assert.deepEqual(replay?.events.map((event) => event.sequence), [1, 2, 3, 4, 5]);
    assert.ok(replay?.events.every((event) =>
      event.installationId === 13
      && event.repository === 'octo-org/repo'
      && event.pullRequestNumber === 7));
    assert.equal(replay?.events[2]?.type === 'agent:completed'
      ? replay.events[2].findingCount
      : -1, 2);
    assert.throws(() => progress.claim(ownerUserId, credentials.reviewId, credentials.accessToken, {
      installationId: 13,
      repository: 'octo-org/repo',
      pullRequestNumber: 7,
    }, { page: 1, perPage: 30 }), { code: 'REVIEW_EXECUTION_ALREADY_STARTED' });
  });

  await t.test('emits sanitized agent failure and final failed review states', () => {
    const progress = new ReviewProgressService();
    const credentials = progress.register(ownerUserId, {
      installationId: 13,
      repository: 'octo-org/repo',
      pullRequestNumber: 7,
    }, input);
    progress.claim(ownerUserId, credentials.reviewId, credentials.accessToken, {
      installationId: 13,
      repository: 'octo-org/repo',
      pullRequestNumber: 7,
    }, { page: 1, perPage: 30 });
    const reporter = progress.createReporter(credentials.reviewId);
    reporter.reviewStarted();
    reporter.agentStarted('code-analyzer');
    reporter.agentFailed('code-analyzer', 15, 'AI_PROVIDER_TIMEOUT');
    reporter.reviewConsolidating(0);
    reporter.reviewFinished('failed', 0, 40, 'ALL_AGENTS_FAILED');

    const events = progress.getSubscription(ownerUserId, credentials.reviewId, credentials.accessToken)?.events;
    assert.deepEqual(events?.map((event) => event.type), [
      'review:started',
      'agent:started',
      'agent:failed',
      'review:consolidating',
      'review:failed',
    ]);
    assert.equal(events?.[2]?.type === 'agent:failed' ? events[2].errorCode : '', 'AI_PROVIDER_TIMEOUT');
    assert.equal(events?.[4]?.type === 'review:failed' ? events[4].errorCode : '', 'ALL_AGENTS_FAILED');
  });

  await t.test('expires unstarted registrations', () => {
    let now = 1000;
    const progress = new ReviewProgressService(() => now);
    const credentials = progress.register(ownerUserId, {
      installationId: 13,
      repository: 'octo-org/repo',
      pullRequestNumber: 7,
    }, input);

    now += 5 * 60 * 1000;
    assert.equal(progress.getSubscription(ownerUserId, credentials.reviewId, credentials.accessToken), undefined);
  });
});
