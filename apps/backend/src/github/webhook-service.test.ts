import assert from 'node:assert/strict';
import test from 'node:test';
import { createHmac } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import type { Model } from 'mongoose';
import type { WebhookDeliveryDocument } from '../models/webhook-delivery.model';
import { WebhookDeliveryModel } from '../models/webhook-delivery.model';
import type { GitHubInstallationDocument } from '../models/github-installation.model';
import { loadEnv } from '../config';
import { createErrorHandler } from '../middleware/error-handler';
import { createGitHubWebhookRouter } from '../routes/github-webhooks';
import { createLogger } from '../utils/logger';
import { InstallationService } from './installation-service';
import { WebhookService } from './webhook-service';

class MemoryWebhookDeliveryModel {
  readonly records = new Map<string, Record<string, any>>();

  async create(record: Record<string, any>) {
    if (this.records.has(record.deliveryId)) throw Object.assign(new Error('duplicate'), { code: 11000 });
    this.records.set(record.deliveryId, { ...record, createdAt: new Date(), updatedAt: new Date() });
  }

  findOneAndUpdate(filter: any, update: any) {
    const record = this.records.get(filter.deliveryId);
    if (!record || !this.matchesClaim(record, filter)) return { lean: async () => null };
    Object.assign(record, update.$set);
    for (const key of Object.keys(update.$unset ?? {})) delete record[key];
    for (const [key, value] of Object.entries(update.$inc ?? {})) record[key] = (record[key] ?? 0) + Number(value);
    return { lean: async () => ({ ...record }) };
  }

  findOne(filter: any) {
    return { lean: async () => {
      const record = this.records.get(filter.deliveryId);
      return record ? { ...record } : null;
    } };
  }

  async updateOne(filter: any, update: any) {
    const record = this.records.get(filter.deliveryId);
    if (!record || record.status !== filter.status || record.processingToken !== filter.processingToken) {
      return { matchedCount: 0 };
    }
    Object.assign(record, update.$set);
    for (const key of Object.keys(update.$unset ?? {})) delete record[key];
    return { matchedCount: 1 };
  }

  private matchesClaim(record: Record<string, any>, filter: any): boolean {
    return filter.$or.some((condition: any) => {
      if (condition.status === 'received') return record.status === 'received';
      if (condition.status === 'failed') return record.status === 'failed'
        && (record.retryable === true || condition.$or?.some((entry: any) => entry.retryable?.$exists === false && record.retryable === undefined));
      if (condition.status === 'processing') return record.status === 'processing' && record.leaseExpiresAt <= condition.leaseExpiresAt.$lte;
      return false;
    });
  }
}

function createService(options: { now?: () => Date; installationService?: InstallationService } = {}) {
  const model = new MemoryWebhookDeliveryModel();
  const service = new WebhookService(
    options.installationService ?? new InstallationService({} as Model<GitHubInstallationDocument>),
    model as unknown as Model<WebhookDeliveryDocument>,
    { now: options.now, processingLeaseSeconds: 30, retentionDays: 7 },
  );
  return { service, model };
}

const delivery = {
  deliveryId: 'delivery-0001',
  event: 'installation',
  action: 'created',
  installationId: 42,
};

const webhookEnv = loadEnv({
  NODE_ENV: 'test',
  MONGODB_URI: 'mongodb://127.0.0.1:27017/test',
  GITHUB_WEBHOOK_SECRET: 'route-webhook-secret',
});

function createWebhookApp(service: WebhookService) {
  const app = express();
  const logger = createLogger('silent');
  app.use(express.raw({ type: 'application/json', limit: '2mb' }));
  app.use('/webhook', createGitHubWebhookRouter({ env: webhookEnv, logger, webhookService: service }));
  app.use(createErrorHandler(logger, false));
  return app;
}

function postWebhook(app: ReturnType<typeof express>, deliveryId: string, event: string, payload: unknown, signatureOverride?: string) {
  const rawBody = Buffer.from(JSON.stringify(payload));
  const signature = signatureOverride
    ?? `sha256=${createHmac('sha256', 'route-webhook-secret').update(rawBody).digest('hex')}`;
  return request(app)
    .post('/webhook')
    .set('Content-Type', 'application/json')
    .set('X-GitHub-Event', event)
    .set('X-GitHub-Delivery', deliveryId)
    .set('X-Hub-Signature-256', signature)
    .send(rawBody.toString('utf8'));
}

const installationPayload = {
  action: 'created',
  installation: {
    id: 42,
    account: { id: 7, login: 'octocat', type: 'User' },
    repository_selection: 'selected',
  },
};

test('claims duplicate delivery IDs atomically so only one concurrent request owns processing', async () => {
  const { service, model } = createService();
  const [first, second] = await Promise.all([
    service.claimDelivery(delivery),
    service.claimDelivery(delivery),
  ]);

  assert.equal([first, second].filter((result) => result.claimed).length, 1);
  assert.equal(model.records.get(delivery.deliveryId)?.attempts, 1);
  const conflict = [first, second].find((result) => !result.claimed);
  assert.equal(conflict?.status, 'processing');
});

test('rejects invalid signatures before creating any delivery state', async () => {
  const { service, model } = createService();
  const response = await postWebhook(createWebhookApp(service), delivery.deliveryId, 'installation', installationPayload, `sha256=${'0'.repeat(64)}`);
  assert.equal(response.status, 401);
  assert.equal(response.body.error.code, 'INVALID_WEBHOOK_SIGNATURE');
  assert.equal(model.records.size, 0);
});

test('acknowledges an already processed duplicate without repeating installation updates', async () => {
  let calls = 0;
  const installationService = {
    upsertCreated: async () => { calls += 1; },
  } as unknown as InstallationService;
  const { service } = createService({ installationService });
  const app = createWebhookApp(service);
  assert.equal((await postWebhook(app, delivery.deliveryId, 'installation', installationPayload)).status, 200);
  const duplicate = await postWebhook(app, delivery.deliveryId, 'installation', installationPayload);
  assert.equal(duplicate.status, 200);
  assert.equal(duplicate.body.duplicate, true);
  assert.equal(calls, 1);
});

test('returns retryable failure and successfully processes the same delivery ID on GitHub retry', async () => {
  let calls = 0;
  const installationService = {
    upsertCreated: async () => {
      calls += 1;
      if (calls === 1) throw new Error('temporary database failure');
    },
  } as unknown as InstallationService;
  const { service, model } = createService({ installationService });
  const app = createWebhookApp(service);

  const first = await postWebhook(app, delivery.deliveryId, 'installation', installationPayload);
  assert.equal(first.status, 503);
  assert.equal(model.records.get(delivery.deliveryId)?.status, 'failed');
  assert.equal(model.records.get(delivery.deliveryId)?.retryable, true);

  const retry = await postWebhook(app, delivery.deliveryId, 'installation', installationPayload);
  assert.equal(retry.status, 200);
  assert.equal(retry.body.status, 'processed');
  assert.equal(model.records.get(delivery.deliveryId)?.attempts, 2);
  assert.equal(calls, 2);
});

test('concurrent duplicate HTTP deliveries do not process or acknowledge the second as successful', async () => {
  let started!: () => void;
  let resume!: () => void;
  const processingStarted = new Promise<void>((resolve) => { started = resolve; });
  const processingGate = new Promise<void>((resolve) => { resume = resolve; });
  const installationService = {
    upsertCreated: async () => { started(); await processingGate; },
  } as unknown as InstallationService;
  const { service } = createService({ installationService });
  const app = createWebhookApp(service);
  const first = postWebhook(app, delivery.deliveryId, 'installation', installationPayload).then((response) => response);
  await processingStarted;

  const second = await postWebhook(app, delivery.deliveryId, 'installation', installationPayload);
  assert.equal(second.status, 503);
  assert.equal(second.body.error.code, 'WEBHOOK_DELIVERY_IN_PROGRESS');
  resume();
  assert.equal((await first).status, 200);
});

test('marks malformed signed payloads failed and never acknowledges a duplicate as processed', async () => {
  const { service, model } = createService();
  const app = createWebhookApp(service);
  const malformed = { action: 'created', installation: { id: -1 } };
  const first = await postWebhook(app, delivery.deliveryId, 'installation', malformed);
  assert.equal(first.status, 400);
  assert.equal(model.records.get(delivery.deliveryId)?.status, 'failed');
  assert.equal(model.records.get(delivery.deliveryId)?.retryable, false);

  const duplicate = await postWebhook(app, delivery.deliveryId, 'installation', malformed);
  assert.equal(duplicate.status, 400);
  assert.equal(duplicate.body.error.code, 'WEBHOOK_DELIVERY_FAILED');
});

test('allows a failed transient delivery to be retried and deduplicates it after success', async () => {
  const { service, model } = createService();
  const failedAttempt = await service.claimDelivery(delivery);
  assert.equal(failedAttempt.claimed, true);
  if (!failedAttempt.claimed) return;
  await service.finishDelivery(delivery.deliveryId, failedAttempt.token, 'failed', {
    errorCode: 'WEBHOOK_PROCESSING_FAILED',
    retryable: true,
  });

  const retry = await service.claimDelivery(delivery);
  assert.equal(retry.claimed, true);
  if (!retry.claimed) return;
  assert.equal(retry.attempt, 2);
  await service.finishDelivery(delivery.deliveryId, retry.token, 'processed');

  const duplicate = await service.claimDelivery(delivery);
  assert.deepEqual(duplicate, { claimed: false, status: 'processed', retryable: false });
  assert.equal(model.records.get(delivery.deliveryId)?.attempts, 2);
});

test('expired processing leases allow recovery after a crashed worker', async () => {
  let now = new Date('2026-01-01T00:00:00Z');
  const { service } = createService({ now: () => now });
  const first = await service.claimDelivery(delivery);
  assert.equal(first.claimed, true);
  now = new Date(now.getTime() + 31_000);
  const recovered = await service.claimDelivery(delivery);
  assert.equal(recovered.claimed, true);
  if (recovered.claimed) assert.equal(recovered.attempt, 2);
});

test('legacy failed delivery records without retryable metadata remain recoverable', async () => {
  const { service, model } = createService();
  const first = await service.claimDelivery(delivery);
  assert.equal(first.claimed, true);
  if (!first.claimed) return;
  await service.finishDelivery(delivery.deliveryId, first.token, 'failed', { retryable: true });
  delete model.records.get(delivery.deliveryId)?.retryable;

  const retry = await service.claimDelivery(delivery);
  assert.equal(retry.claimed, true);
});

test('delivery model declares atomic deduplication and terminal retention indexes', () => {
  const indexes = WebhookDeliveryModel.schema.indexes();
  assert.ok(indexes.some(([keys, options]) => keys.deliveryId === 1 && options.unique === true));
  assert.ok(indexes.some(([keys, options]) => keys.expiresAt === 1 && options.expireAfterSeconds === 0));
  const statusValues = WebhookDeliveryModel.schema.path('status')?.options.enum;
  assert.deepEqual(statusValues, ['received', 'processing', 'processed', 'ignored', 'failed']);
});

test('installation webhook updates metadata without creating or changing Patchwork ownership', async () => {
  let receivedMetadata: unknown;
  let linkCalls = 0;
  const installationService = {
    upsertCreated: async (metadata: unknown) => { receivedMetadata = metadata; },
    linkPersonalInstallation: async () => { linkCalls += 1; },
  } as unknown as InstallationService;
  const { service } = createService({ installationService });

  const status = await service.processInstallationEvent({
    action: 'created',
    installation: {
      id: 42,
      account: { id: 7, login: 'octocat', type: 'User' },
      repository_selection: 'selected',
    },
  });

  assert.equal(status, 'processed');
  assert.deepEqual(receivedMetadata, {
    installationId: 42,
    accountId: 7,
    accountLogin: 'octocat',
    accountType: 'User',
    repositorySelection: 'selected',
    status: 'active',
    appSlug: undefined,
    suspendedAt: undefined,
    permissions: undefined,
    events: undefined,
  });
  assert.equal(linkCalls, 0);
});

test('repository membership updates are idempotent and scoped only to installation repository IDs', async () => {
  const updates: Array<{ filter: unknown; update: unknown }> = [];
  const installationModel = {
    updateOne: async (filter: unknown, update: unknown) => {
      updates.push({ filter, update });
      return { matchedCount: 1 };
    },
  } as unknown as Model<GitHubInstallationDocument>;
  const installationService = new InstallationService(installationModel);
  await installationService.addRepositories(42, [10, 11]);
  await installationService.removeRepositories(42, [9]);

  assert.deepEqual(updates[0], {
    filter: { installationId: 42 },
    update: { $addToSet: { repositoryIds: { $each: [10, 11] } } },
  });
  assert.deepEqual(updates[1], {
    filter: { installationId: 42 },
    update: { $pull: { repositoryIds: { $in: [9] } } },
  });
  for (const { update } of updates) {
    assert.equal(JSON.stringify(update).includes('patchworkUserId'), false);
    assert.equal(JSON.stringify(update).includes('linkedAt'), false);
  }
});
