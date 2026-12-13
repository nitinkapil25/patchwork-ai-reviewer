import assert from 'node:assert/strict';
import test from 'node:test';
import type { Model } from 'mongoose';
import { InstallationService } from './installation-service';
import type { GitHubInstallationDocument } from '../models/github-installation.model';

test('personal installation ownership linking is idempotent and prevents takeover', async (t) => {
  await t.test('repeated links retain a single ownership record and original linked time', async () => {
    let record: { installationId: number; accountId: number; accountType: string; patchworkUserId?: string; linkedAt?: Date } | null = {
      installationId: 42,
      accountId: 17,
      accountType: 'User',
    };
    const model = {
      updateOne: async (filter: Record<string, unknown>, update: { $set: { patchworkUserId: string; linkedAt: Date } }) => {
        const current = record;
        if (!current || current.installationId !== filter.installationId || current.accountId !== filter.accountId
          || current.accountType !== filter.accountType || current.patchworkUserId !== undefined) {
          return { matchedCount: 0 };
        }
        record = { ...current, ...update.$set };
        return { matchedCount: 1 };
      },
      findOne: (filter: Record<string, unknown>) => ({
        lean: async () => {
          const current = record;
          return current !== null && current.installationId === filter.installationId
            && current.accountId === filter.accountId
            && current.accountType === filter.accountType
            && current.patchworkUserId === filter.patchworkUserId ? current : null;
        },
      }),
    } as unknown as Model<GitHubInstallationDocument>;
    const service = new InstallationService(model);
    const firstTime = new Date('2026-12-01T00:00:00Z');
    await service.linkPersonalInstallation({ installationId: 42, accountId: 17, userId: 'user-1', now: firstTime });
    await service.linkPersonalInstallation({ installationId: 42, accountId: 17, userId: 'user-1', now: new Date() });
    assert.equal(record?.patchworkUserId, 'user-1');
    assert.equal(record?.linkedAt, firstTime);
  });

  await t.test('does not allow another Patchwork user to claim an owned installation', async () => {
    const record = { installationId: 42, accountId: 17, accountType: 'User', patchworkUserId: 'user-1' };
    const model = {
      updateOne: async () => ({ matchedCount: 0 }),
      findOne: () => ({ lean: async () => null }),
    } as unknown as Model<GitHubInstallationDocument>;
    const service = new InstallationService(model);
    await assert.rejects(
      () => service.linkPersonalInstallation({ installationId: record.installationId, accountId: record.accountId, userId: 'user-2' }),
      { code: 'GITHUB_INSTALLATION_NOT_FOUND' },
    );
  });
});
