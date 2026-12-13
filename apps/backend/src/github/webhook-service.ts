import { randomUUID } from 'node:crypto';
import type { Model } from 'mongoose';
import { GitHubInstallationModel } from '../models/github-installation.model';
import { WebhookDeliveryModel, type WebhookDeliveryDocument } from '../models/webhook-delivery.model';
import { InstallationService } from './installation-service';
import type { GitHubInstallationMetadata } from './types';

export interface InstallationWebhookPayload {
  action: string;
  installation: {
    id: number;
    account: {
      id: number;
      login: string;
      type: 'Organization' | 'User' | 'Bot';
    };
    repository_selection: 'all' | 'selected';
    app_slug?: string;
    suspended_at?: string | null;
    permissions?: Record<string, string>;
    events?: string[];
  };
}

export interface InstallationRepositoriesWebhookPayload {
  action: 'added' | 'removed';
  installation: { id: number };
  repositories_added: Array<{ id: number }>;
  repositories_removed: Array<{ id: number }>;
}

export interface WebhookDeliveryInput {
  deliveryId: string;
  event: string;
  action?: string;
  installationId?: number;
}

export interface WebhookClaim {
  claimed: true;
  token: string;
  attempt: number;
}

export interface WebhookClaimConflict {
  claimed: false;
  status: 'processing' | 'processed' | 'ignored' | 'failed' | 'received' | 'missing';
  retryable: boolean;
}

export type WebhookClaimResult = WebhookClaim | WebhookClaimConflict;
export type WebhookTerminalStatus = 'processed' | 'ignored' | 'failed';

export interface WebhookServiceOptions {
  retentionDays?: number;
  processingLeaseSeconds?: number;
  now?: () => Date;
}

export class WebhookService {
  private readonly retentionDays: number;
  private readonly processingLeaseSeconds: number;
  private readonly now: () => Date;

  constructor(
    private readonly installationService = new InstallationService(GitHubInstallationModel),
    private readonly deliveryModel: Model<WebhookDeliveryDocument> = WebhookDeliveryModel,
    options: WebhookServiceOptions = {},
  ) {
    this.retentionDays = options.retentionDays ?? 30;
    this.processingLeaseSeconds = options.processingLeaseSeconds ?? 120;
    this.now = options.now ?? (() => new Date());
  }

  /** Inserts a delivery once, then atomically claims received, retryable failed, or expired processing work. */
  async claimDelivery(input: WebhookDeliveryInput): Promise<WebhookClaimResult> {
    try {
      await this.deliveryModel.create({
        ...input,
        status: 'received',
        retryable: true,
        attempts: 0,
      });
    } catch (error) {
      if (!isDuplicateKeyError(error)) throw error;
    }

    const now = this.now();
    const token = randomUUID();
    const claimed = await this.deliveryModel.findOneAndUpdate(
      {
        deliveryId: input.deliveryId,
        $or: [
          { status: 'received' },
          { status: 'failed', $or: [{ retryable: true }, { retryable: { $exists: false } }] },
          { status: 'processing', leaseExpiresAt: { $lte: now } },
        ],
      },
      {
        $set: {
          status: 'processing',
          processingToken: token,
          leaseExpiresAt: new Date(now.getTime() + this.processingLeaseSeconds * 1000),
          retryable: true,
        },
        $inc: { attempts: 1 },
        $unset: { errorCode: 1, expiresAt: 1 },
      },
      { returnDocument: 'after', runValidators: true },
    ).lean();

    if (claimed) {
      return { claimed: true, token, attempt: claimed.attempts };
    }

    const existing = await this.deliveryModel.findOne({ deliveryId: input.deliveryId }).lean();
    if (!existing) return { claimed: false, status: 'missing', retryable: true };
    return {
      claimed: false,
      status: existing.status,
      retryable: existing.retryable,
    };
  }

  async processInstallationEvent(payload: InstallationWebhookPayload): Promise<'processed' | 'ignored'> {
    const installation = payload.installation;
    const account = installation.account;

    switch (payload.action) {
      case 'created':
      case 'new_permissions_accepted':
      case 'reinstalled': {
        const suspendedAt = installation.suspended_at ? new Date(installation.suspended_at) : undefined;
        const metadata: GitHubInstallationMetadata = {
          installationId: installation.id,
          accountId: account.id,
          accountLogin: account.login,
          accountType: account.type,
          repositorySelection: installation.repository_selection,
          status: suspendedAt ? 'suspended' : 'active',
          appSlug: installation.app_slug,
          suspendedAt,
          permissions: installation.permissions,
          events: installation.events,
        };
        await this.installationService.upsertCreated(metadata);
        return 'processed';
      }
      case 'deleted':
        await this.installationService.setDeleted(installation.id);
        return 'processed';
      case 'suspend':
      case 'suspended': {
        const suspendedAt = installation.suspended_at ? new Date(installation.suspended_at) : this.now();
        await this.installationService.setSuspended(
          installation.id,
          Number.isNaN(suspendedAt.getTime()) ? this.now() : suspendedAt,
        );
        return 'processed';
      }
      case 'unsuspend':
      case 'unsuspended':
        await this.installationService.setUnsuspended(installation.id);
        return 'processed';
      default:
        return 'ignored';
    }
  }

  async processRepositoryEvent(payload: InstallationRepositoriesWebhookPayload): Promise<'processed'> {
    const added = payload.repositories_added.map(({ id }) => id);
    const removed = payload.repositories_removed.map(({ id }) => id);
    // These MongoDB set operations are idempotent, so a retry after a crash is safe.
    await this.installationService.addRepositories(payload.installation.id, added);
    await this.installationService.removeRepositories(payload.installation.id, removed);
    return 'processed';
  }

  async finishDelivery(
    deliveryId: string,
    token: string,
    status: WebhookTerminalStatus,
    options: { errorCode?: string; retryable?: boolean } = {},
  ): Promise<void> {
    const expiresAt = new Date(this.now().getTime() + this.retentionDays * 24 * 60 * 60 * 1000);
    const update = await this.deliveryModel.updateOne(
      { deliveryId, status: 'processing', processingToken: token },
      {
        $set: {
          status,
          retryable: status === 'failed' && (options.retryable ?? true),
          ...(options.errorCode ? { errorCode: options.errorCode } : {}),
          expiresAt,
        },
        $unset: { processingToken: 1, leaseExpiresAt: 1 },
      },
    );
    if (update.matchedCount !== 1) throw new Error('Webhook delivery claim was lost before completion');
  }

  async getDeliveryStatus(deliveryId: string): Promise<WebhookDeliveryDocument | null> {
    return this.deliveryModel.findOne({ deliveryId }).lean();
  }
}

export function isDuplicateKeyError(error: unknown): boolean {
  return typeof error === 'object'
    && error !== null
    && 'code' in error
    && (error as { code?: number }).code === 11000;
}
