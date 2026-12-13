import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import express from 'express';
import mongoose from 'mongoose';
import request from 'supertest';
import test from 'node:test';
import { loadEnv } from '../config';
import { GitHubInstallationModel } from '../models/github-installation.model';
import { WebhookDeliveryModel } from '../models/webhook-delivery.model';
import { createErrorHandler } from '../middleware/error-handler';
import { createGitHubWebhookRouter } from '../routes/github-webhooks';
import { createLogger } from '../utils/logger';
import { InstallationService } from './installation-service';
import { WebhookService } from './webhook-service';

const testConnectionUri = process.env.WEBHOOK_MONGODB_TEST_URI;

test('GitHub webhook lifecycle against disposable MongoDB', { skip: !testConnectionUri }, async (t) => {
  const baseUrl = new URL(testConnectionUri!);
  if (baseUrl.protocol !== 'mongodb:' && baseUrl.protocol !== 'mongodb+srv:') {
    throw new Error('WEBHOOK_MONGODB_TEST_URI must use MongoDB');
  }
  if (!['localhost', '127.0.0.1', '[::1]'].includes(baseUrl.hostname)) {
    throw new Error('Webhook MongoDB integration tests only permit a local MongoDB host');
  }

  // Each run gets a fresh database. Cleanup only drops this generated database.
  const databaseName = `patchwork_webhook_it_${randomUUID().replaceAll('-', '')}`;
  baseUrl.pathname = `/${databaseName}`;
  const connection = mongoose.createConnection(baseUrl.toString(), {
    serverSelectionTimeoutMS: 5000,
  });

  try {
    await connection.asPromise();
    const deliveryModel = connection.model(
      'WebhookDeliveryIntegration',
      WebhookDeliveryModel.schema,
      'github_webhook_deliveries',
    );
    const installationModel = connection.model(
      'GitHubInstallationIntegration',
      GitHubInstallationModel.schema,
      'github_installations',
    );
    await deliveryModel.createIndexes();
    await installationModel.createIndexes();

    const installationService = new InstallationService(installationModel);
    const service = new WebhookService(installationService, deliveryModel, {
      retentionDays: 1,
      processingLeaseSeconds: 1,
    });

    await t.test('creates the unique delivery ID and TTL indexes in MongoDB', async () => {
      const indexes = await deliveryModel.collection.listIndexes().toArray();
      const uniqueDeliveryIndex = indexes.find((index) => index.name === 'deliveryId_1');
      const retentionIndex = indexes.find((index) => index.name === 'github_webhook_delivery_retention_ttl');
      assert.deepEqual(uniqueDeliveryIndex?.key, { deliveryId: 1 });
      assert.equal(uniqueDeliveryIndex?.unique, true);
      assert.deepEqual(retentionIndex?.key, { expiresAt: 1 });
      assert.equal(retentionIndex?.expireAfterSeconds, 0);
    });

    await t.test('atomically grants only one of two concurrent claims', async () => {
      const input = {
        deliveryId: `concurrent-${randomUUID()}`,
        event: 'installation',
        action: 'created',
        installationId: 101,
      };
      const results = await Promise.all([
        service.claimDelivery(input),
        service.claimDelivery(input),
      ]);
      const winners = results.filter((result) => result.claimed);
      const conflicts = results.filter((result) => !result.claimed);
      assert.equal(winners.length, 1);
      assert.equal(conflicts.length, 1);
      assert.equal(conflicts[0]?.status, 'processing');
      const stored = await deliveryModel.findOne({ deliveryId: input.deliveryId }).lean();
      assert.equal(stored?.attempts, 1);
      assert.equal(stored?.status, 'processing');
    });

    await t.test('persists an HTTP processing failure and retries successfully with the same ID', async () => {
      const input = { deliveryId: `retry-${randomUUID()}`, event: 'installation', installationId: 102 };
      let processAttempts = 0;
      const flakyInstallationService = {
        upsertCreated: async () => {
          processAttempts += 1;
          if (processAttempts === 1) throw new Error('simulated transient Mongo operation failure');
        },
      } as unknown as InstallationService;
      const routeService = new WebhookService(flakyInstallationService, deliveryModel, {
        retentionDays: 1,
        processingLeaseSeconds: 1,
      });
      const env = loadEnv({
        NODE_ENV: 'test',
        MONGODB_URI: 'mongodb://127.0.0.1:27017/webhook-test-config-only',
        GITHUB_WEBHOOK_SECRET: 'integration-webhook-secret',
      });
      const logger = createLogger('silent');
      const app = express();
      app.use(express.raw({ type: 'application/json', limit: '2mb' }));
      app.use('/webhook', createGitHubWebhookRouter({ env, logger, webhookService: routeService }));
      app.use(createErrorHandler(logger, false));

      const payload = {
        action: 'created',
        installation: {
          id: input.installationId,
          account: { id: 1020, login: 'integration-user', type: 'User' },
          repository_selection: 'selected',
        },
      };
      const rawBody = Buffer.from(JSON.stringify(payload));
      const signature = `sha256=${createHmac('sha256', 'integration-webhook-secret').update(rawBody).digest('hex')}`;
      const send = () => request(app)
        .post('/webhook')
        .set('Content-Type', 'application/json')
        .set('X-GitHub-Event', 'installation')
        .set('X-GitHub-Delivery', input.deliveryId)
        .set('X-Hub-Signature-256', signature)
        .send(rawBody.toString('utf8'));

      const firstResponse = await send();
      assert.equal(firstResponse.status, 503);
      const failedRecord = await deliveryModel.findOne({ deliveryId: input.deliveryId }).lean();
      assert.equal(failedRecord?.status, 'failed');
      assert.equal(failedRecord?.retryable, true);

      const retryResponse = await send();
      assert.equal(retryResponse.status, 200);
      assert.equal(retryResponse.body.status, 'processed');

      const duplicate = await service.claimDelivery(input);
      assert.deepEqual(duplicate, { claimed: false, status: 'processed', retryable: false });
      const stored = await deliveryModel.findOne({ deliveryId: input.deliveryId }).lean();
      assert.equal(stored?.attempts, 2);
      assert.ok(stored?.expiresAt instanceof Date);
    });

    await t.test('reclaims after lease expiry and rejects stale worker completion', async () => {
      const input = { deliveryId: `lease-${randomUUID()}`, event: 'installation' };
      const first = await service.claimDelivery(input);
      assert.equal(first.claimed, true);
      if (!first.claimed) return;
      await new Promise((resolve) => setTimeout(resolve, 1200));
      const recovered = await service.claimDelivery(input);
      assert.equal(recovered.claimed, true);
      if (!recovered.claimed) return;
      assert.equal(recovered.attempt, 2);

      await assert.rejects(
        service.finishDelivery(input.deliveryId, first.token, 'processed'),
        /claim was lost/,
      );
      await service.finishDelivery(input.deliveryId, recovered.token, 'processed');
      const stored = await deliveryModel.findOne({ deliveryId: input.deliveryId }).lean();
      assert.equal(stored?.status, 'processed');
      assert.equal(stored?.attempts, 2);
    });

    await t.test('repository additions/removals are idempotent and preserve ownership', async () => {
      await installationModel.create({
        installationId: 777001,
        patchworkUserId: 'integration-owner',
        linkedAt: new Date(),
        accountId: 777002,
        accountLogin: 'integration-owner',
        accountType: 'User',
        repositorySelection: 'selected',
        status: 'active',
        repositoryIds: [10],
      });

      await installationService.addRepositories(777001, [10, 11, 12]);
      await installationService.addRepositories(777001, [10, 11, 12]);
      await installationService.removeRepositories(777001, [10]);
      await installationService.removeRepositories(777001, [10]);

      const installation = await installationModel.findOne({ installationId: 777001 }).lean();
      assert.deepEqual([...(installation?.repositoryIds ?? [])].sort(), [11, 12]);
      assert.equal(installation?.patchworkUserId, 'integration-owner');
      assert.ok(installation?.linkedAt);
    });

    await t.test('MongoDB TTL removes a terminal record after its expiry', async () => {
      const deliveryId = `ttl-${randomUUID()}`;
      await deliveryModel.create({
        deliveryId,
        event: 'ping',
        status: 'processed',
        retryable: false,
        attempts: 1,
        expiresAt: new Date(Date.now() - 120_000),
      });

      const deadline = Date.now() + 75_000;
      let remaining = await deliveryModel.findOne({ deliveryId }).lean();
      while (remaining && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        remaining = await deliveryModel.findOne({ deliveryId }).lean();
      }
      assert.equal(remaining, null, 'MongoDB TTL monitor should delete the expired terminal record');
    });
  } finally {
    try {
      if (connection.readyState === 1) await connection.dropDatabase();
    } finally {
      await connection.close();
    }
  }
});
