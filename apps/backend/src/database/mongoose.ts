import { setServers } from 'node:dns';
import mongoose from 'mongoose';
import type { Logger } from 'pino';
import type { Environment } from '../config';
import { WebhookDeliveryModel } from '../models/webhook-delivery.model';

export async function connectDatabase(env: Environment, logger: Logger): Promise<void> {
  mongoose.set('strictQuery', true);

  try {
    const dnsServers = env.MONGODB_DNS_SERVERS
      .split(',')
      .map((server) => server.trim())
      .filter(Boolean);
    if (dnsServers.length > 0) setServers(dnsServers);

    await mongoose.connect(env.MONGODB_URI, {
      serverSelectionTimeoutMS: env.MONGODB_SERVER_SELECTION_TIMEOUT_MS,
    });
    // Idempotent webhook claiming depends on this unique index being present before traffic is accepted.
    await WebhookDeliveryModel.createIndexes();
    const terminalRetention = new Date(
      Date.now() + env.GITHUB_WEBHOOK_DELIVERY_RETENTION_DAYS * 24 * 60 * 60 * 1000,
    );
    const retentionBackfill = await WebhookDeliveryModel.updateMany({
      expiresAt: { $exists: false },
      status: { $in: ['processed', 'ignored', 'failed'] },
    }, { $set: { expiresAt: terminalRetention } });
    logger.info({ collection: 'github_webhook_deliveries' }, 'Webhook delivery indexes ensured');
    if (retentionBackfill.modifiedCount > 0) {
      logger.info({ collection: 'github_webhook_deliveries', records: retentionBackfill.modifiedCount }, 'Legacy webhook delivery retention initialized');
    }
    logger.info({ database: 'mongodb' }, 'Database connected');
  } catch (error) {
    logger.error({ error: getSafeError(error) }, 'Database connection failed');
    throw new Error('Unable to connect to MongoDB');
  }
}

export async function disconnectDatabase(logger: Logger): Promise<void> {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
    logger.info({ database: 'mongodb' }, 'Database disconnected');
  }
}

export function getDatabaseStatus(): 'connected' | 'disconnected' {
  return mongoose.connection.readyState === 1 ? 'connected' : 'disconnected';
}

function getSafeError(error: unknown): { name: string; message: string } {
  if (error instanceof Error) {
    return { name: error.name, message: error.message };
  }
  return { name: 'UnknownError', message: 'Unknown database error' };
}
