import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { io as createSocketClient } from 'socket.io-client';
import type { ReviewAgentInput } from '../agents/review-input';
import type { AuthenticatedSession } from '../auth/auth-types';
import { ReviewProgressService } from './review-progress-service';
import { createReviewSocketServer } from './socket-server';

const reviewInput: ReviewAgentInput = {
  repository: { fullName: 'acme/repository' },
  pullRequest: {
    number: 42,
    title: 'Socket progress',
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

test('Socket.IO review subscriptions authorize rooms and replay buffered events', async () => {
  const ownerUserId = 'patchwork-user-a';
  const httpServer = createServer();
  const progress = new ReviewProgressService();
  const subscription = progress.register(ownerUserId, {
    installationId: 99,
    repository: 'acme/repository',
    pullRequestNumber: 42,
  }, reviewInput);
  const socketServer = createReviewSocketServer(httpServer, {
    allowedOrigins: '*',
    progress,
    authenticateSession: async (sessionToken) => {
      if (sessionToken === 'session-a') {
        return {
          user: {
            id: ownerUserId,
            githubUserId: 7,
            githubLogin: 'user-a',
            name: null,
          },
        } satisfies AuthenticatedSession;
      }
      if (sessionToken === 'session-b') {
        return {
          user: {
            id: 'patchwork-user-b',
            githubUserId: 8,
            githubLogin: 'user-b',
            name: null,
          },
        } satisfies AuthenticatedSession;
      }
      return null;
    },
  });

  await new Promise<void>((resolve) => httpServer.listen(0, resolve));
  const address = httpServer.address() as AddressInfo;
  const endpoint = `http://127.0.0.1:${address.port}`;
  const clients: ReturnType<typeof createSocketClient>[] = [];

  try {
    await assert.rejects(connectClient(endpoint, {}, undefined, clients), /Authentication is required/);

    const authorized = await connectClient(endpoint, {
      reviewId: subscription.reviewId,
      accessToken: subscription.accessToken,
    }, 'session-a', clients);
    const startedEvent = onceEvent(authorized, 'review:started');
    assert.deepEqual(await subscribe(authorized, subscription.reviewId), { ok: true });

    const userB = await connectClient(endpoint, {
      reviewId: subscription.reviewId,
      accessToken: subscription.accessToken,
    }, 'session-b', clients);
    assert.deepEqual(await subscribe(userB, subscription.reviewId), {
      ok: false,
      code: 'INVALID_SUBSCRIPTION',
    });
    assert.deepEqual(await subscribe(userB, '00000000-0000-4000-8000-000000000000'), {
      ok: false,
      code: 'INVALID_SUBSCRIPTION',
    }, 'a capability cannot be replayed against a different review ID');
    let userBReceivedProgress = false;
    userB.on('review:started', () => { userBReceivedProgress = true; });

    const reporter = progress.createReporter(subscription.reviewId);
    progress.claim(ownerUserId, subscription.reviewId, subscription.accessToken, {
      installationId: 99,
      repository: 'acme/repository',
      pullRequestNumber: 42,
    }, { page: 1, perPage: 30 });
    reporter.reviewStarted();
    const received = await startedEvent;
    assert.equal(received.reviewId, subscription.reviewId);
    assert.equal(received.sequence, 1);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(userBReceivedProgress, false, 'an unauthorized socket must not receive another user’s progress events');

    assert.deepEqual(await subscribe(authorized, '00000000-0000-4000-8000-000000000000'), {
      ok: false,
      code: 'INVALID_SUBSCRIPTION',
    });

    authorized.disconnect();
    const reconnected = await connectClient(endpoint, {
      reviewId: subscription.reviewId,
      accessToken: subscription.accessToken,
    }, 'session-a', clients);
    const replayedEvent = onceEvent(reconnected, 'review:started');
    assert.deepEqual(await subscribe(reconnected, subscription.reviewId), { ok: true });
    assert.equal((await replayedEvent).eventId, received.eventId);
  } finally {
    for (const client of clients) client.disconnect();
    await socketServer.close();
  }
});

async function connectClient(
  endpoint: string,
  auth: { reviewId?: string; accessToken?: string },
  sessionToken: string | undefined,
  clients: ReturnType<typeof createSocketClient>[],
) {
  const client = createSocketClient(endpoint, {
    path: '/api/socket.io',
    auth,
    ...(sessionToken ? { extraHeaders: { Cookie: `patchwork_session=${sessionToken}` } } : {}),
    transports: ['websocket'],
    reconnection: false,
    timeout: 3000,
  });
  clients.push(client);
  await new Promise<void>((resolve, reject) => {
    client.once('connect', resolve);
    client.once('connect_error', reject);
  });
  return client;
}

function subscribe(
  client: ReturnType<typeof createSocketClient>,
  reviewId: string,
): Promise<{ ok: boolean; code?: string }> {
  return new Promise((resolve) => {
    client.emit('review:subscribe', { reviewId }, resolve);
  });
}

function onceEvent(
  client: ReturnType<typeof createSocketClient>,
  eventName: 'review:started',
): Promise<{ reviewId: string; eventId: string; sequence: number }> {
  return new Promise((resolve) => {
    client.once(eventName, resolve);
  });
}
