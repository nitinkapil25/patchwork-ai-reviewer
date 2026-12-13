import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import request from 'supertest';
import type { AuthenticatedUser } from '../auth/auth-types';
import { AbuseProtection, createRateLimitMiddleware, createReviewConcurrencyMiddleware } from './abuse-protection';

const limits = {
  windowMs: 1000,
  authRequests: 2,
  githubRequests: 2,
  reviewRequests: 2,
  otherRequests: 2,
  maxRateLimitBuckets: 100,
  maxConcurrentReviewsPerUser: 1,
  maxConcurrentReviewsGlobal: 2,
  reviewExecutionTimeoutMs: 1000,
};

function testUser(id: string): AuthenticatedUser {
  return { id, githubUserId: Number(id.replace(/\D/g, '')) || 1, githubLogin: id, name: null };
}

test('rate limiting allows requests within the configured window and rejects excess with 429', async () => {
  const protection = new AbuseProtection(limits);
  const app = express();
  app.use('/limited', createRateLimitMiddleware(protection, 'auth'));
  app.get('/limited', (_req, res) => res.json({ ok: true }));

  assert.equal((await request(app).get('/limited')).status, 200);
  assert.equal((await request(app).get('/limited')).status, 200);
  const rejected = await request(app).get('/limited');
  assert.equal(rejected.status, 429);
  assert.equal(rejected.body.error.code, 'RATE_LIMIT_EXCEEDED');
  assert.ok(Number(rejected.headers['retry-after']) >= 1);
});

test('authenticated users have independent rate-limit buckets', async () => {
  const protection = new AbuseProtection(limits);
  const app = express();
  app.use((req, _res, next) => {
    const user = req.header('x-test-user') ?? 'user-1';
    req.authenticatedSession = { user: testUser(user) };
    next();
  });
  app.use('/limited', createRateLimitMiddleware(protection, 'github'));
  app.get('/limited', (_req, res) => res.json({ ok: true }));

  assert.equal((await request(app).get('/limited').set('x-test-user', 'user-1')).status, 200);
  assert.equal((await request(app).get('/limited').set('x-test-user', 'user-1')).status, 200);
  assert.equal((await request(app).get('/limited').set('x-test-user', 'user-1')).status, 429);
  assert.equal((await request(app).get('/limited').set('x-test-user', 'user-2')).status, 200);
});

test('fixed-window counters reset after their window expires', () => {
  let now = 1000;
  const protection = new AbuseProtection(limits, () => now);
  assert.equal(protection.consume('auth', 'ip:one').allowed, true);
  assert.equal(protection.consume('auth', 'ip:one').allowed, true);
  assert.equal(protection.consume('auth', 'ip:one').allowed, false);
  now += limits.windowMs;
  assert.equal(protection.consume('auth', 'ip:one').allowed, true);
});

test('review concurrency is capped per user and globally, with independent user slots', async () => {
  const protection = new AbuseProtection(limits);
  const releaseOne = protection.acquireReview('user-1');
  assert.ok(releaseOne);
  assert.equal(protection.acquireReview('user-1'), null);
  const releaseTwo = protection.acquireReview('user-2');
  assert.ok(releaseTwo);
  assert.equal(protection.acquireReview('user-3'), null);
  releaseOne();
  assert.ok(protection.acquireReview('user-1'));
  releaseTwo();
});

test('review route concurrency middleware rejects a simultaneous review with 429', async () => {
  const protection = new AbuseProtection(limits);
  const app = express();
  let finishFirst!: () => void;
  app.use((req, _res, next) => {
    req.authenticatedSession = { user: testUser(req.header('x-test-user') ?? 'user-1') };
    next();
  });
  app.post('/review', createReviewConcurrencyMiddleware(protection), async (req, res) => {
    if (req.header('x-hold') === 'yes') await new Promise<void>((resolve) => { finishFirst = resolve; });
    res.json({ ok: true });
  });

  const first = request(app).post('/review').set('x-hold', 'yes');
  const firstResult = first.then((response) => response);
  while (!finishFirst) await new Promise<void>((resolve) => setTimeout(resolve, 1));
  const second = await request(app).post('/review');
  assert.equal(second.status, 429);
  assert.equal(second.body.error.code, 'REVIEW_CONCURRENCY_LIMIT');
  finishFirst();
  assert.equal((await firstResult).status, 200);
});

test('review execution timeout aborts the request signal', async () => {
  const protection = new AbuseProtection({ ...limits, reviewExecutionTimeoutMs: 15 });
  const app = express();
  app.use((req, _res, next) => {
    req.authenticatedSession = { user: testUser('user-1') };
    next();
  });
  app.post('/review', createReviewConcurrencyMiddleware(protection), async (req, res) => {
    const signal = req.reviewAbortSignal;
    if (!signal?.aborted) await new Promise<void>((resolve) => signal?.addEventListener('abort', () => resolve(), { once: true }));
    res.status(signal?.aborted ? 504 : 200).json({ aborted: signal?.aborted });
  });

  const response = await request(app).post('/review');
  assert.equal(response.status, 504);
  assert.equal(response.body.aborted, true);
});
