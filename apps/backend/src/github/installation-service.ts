import { createHash, randomBytes } from 'node:crypto';
import type { Model } from 'mongoose';
import { GitHubInstallationModel, type GitHubInstallationDocument } from '../models/github-installation.model';
import { InstallationLinkStateModel } from '../models/installation-link-state.model';
import type { GitHubInstallationMetadata } from './types';
import { AppError } from '../utils/errors';

interface InstallationAccount {
  id: number;
  login: string;
  type: 'Organization' | 'User' | 'Bot';
}

export class InstallationService {
  constructor(
    private readonly installationModel: Model<GitHubInstallationDocument> =
      GitHubInstallationModel,
  ) {}

  async upsertCreated(metadata: GitHubInstallationMetadata): Promise<void> {
    await this.installationModel.findOneAndUpdate(
      { installationId: metadata.installationId },
      {
        $set: {
          accountId: metadata.accountId,
          accountLogin: metadata.accountLogin,
          accountType: metadata.accountType,
          repositorySelection: metadata.repositorySelection,
          status: metadata.status,
          appSlug: metadata.appSlug,
          suspendedAt: metadata.suspendedAt,
          deletedAt: metadata.deletedAt,
          permissions: metadata.permissions,
          events: metadata.events,
        },
      },
      { upsert: true, setDefaultsOnInsert: true },
    );
  }

  async setSuspended(installationId: number, suspendedAt = new Date()): Promise<void> {
    await this.installationModel.updateOne(
      { installationId },
      { $set: { status: 'suspended', suspendedAt } },
    );
  }

  async setUnsuspended(installationId: number): Promise<void> {
    await this.installationModel.updateOne(
      { installationId },
      { $set: { status: 'active', suspendedAt: undefined } },
    );
  }

  async setDeleted(installationId: number, deletedAt = new Date()): Promise<void> {
    await this.installationModel.updateOne(
      { installationId },
      { $set: { status: 'deleted', deletedAt } },
    );
  }

  async addRepositories(installationId: number, repositoryIds: number[]): Promise<void> {
    if (repositoryIds.length === 0) return;
    const result = await this.installationModel.updateOne(
      { installationId },
      { $addToSet: { repositoryIds: { $each: repositoryIds } } },
    );
    if (result.matchedCount === 0) throw new Error('GitHub installation is not available for repository update');
  }

  async removeRepositories(installationId: number, repositoryIds: number[]): Promise<void> {
    if (repositoryIds.length === 0) return;
    const result = await this.installationModel.updateOne(
      { installationId },
      { $pull: { repositoryIds: { $in: repositoryIds } } },
    );
    if (result.matchedCount === 0) throw new Error('GitHub installation is not available for repository update');
  }

  async listInstallationsForGithubUser(
    githubUserId: number,
    userId: string,
  ): Promise<GitHubInstallationDocument[]> {
    return this.installationModel.find({
      patchworkUserId: userId,
      accountType: 'User',
      accountId: githubUserId,
    }).sort({ installationId: 1 }).lean();
  }

  async getInstallationForGithubUser(
    installationId: number,
    githubUserId: number,
    userId: string,
  ): Promise<GitHubInstallationDocument | null> {
    return this.installationModel.findOne({
      installationId,
      patchworkUserId: userId,
      accountType: 'User',
      accountId: githubUserId,
    }).lean();
  }

  async requireActiveInstallationForGithubUser(
    installationId: number,
    githubUserId: number,
    userId: string,
  ): Promise<GitHubInstallationDocument> {
    const installation = await this.getInstallationForGithubUser(installationId, githubUserId, userId);
    if (!installation) {
      throw new AppError(404, 'GITHUB_INSTALLATION_NOT_FOUND', 'GitHub installation not found');
    }
    return this.requireActiveStatus(installation);
  }

  async createLinkState(userId: string, githubUserId: number, expiresAt: Date): Promise<string> {
    const state = randomBytes(32).toString('base64url');
    await InstallationLinkStateModel.create({
      stateHash: createHash('sha256').update(state).digest('hex'),
      userId,
      githubUserId,
      expiresAt,
    });
    return state;
  }

  async consumeLinkState(state: string, userId: string, now = new Date()): Promise<number | null> {
    const stateHash = createHash('sha256').update(state).digest('hex');
    const record = await InstallationLinkStateModel.findOneAndDelete({
      stateHash,
      userId,
      expiresAt: { $gt: now },
    }).lean();
    return record?.githubUserId ?? null;
  }

  async linkPersonalInstallation(input: {
    installationId: number;
    accountId: number;
    userId: string;
    now?: Date;
  }): Promise<void> {
    const result = await this.installationModel.updateOne({
      installationId: input.installationId,
      accountType: 'User',
      accountId: input.accountId,
      patchworkUserId: { $exists: false },
    }, {
      $set: { patchworkUserId: input.userId, linkedAt: input.now ?? new Date() },
    });
    if (result.matchedCount > 0) return;

    const alreadyLinked = await this.installationModel.findOne({
      installationId: input.installationId,
      accountType: 'User',
      accountId: input.accountId,
      patchworkUserId: input.userId,
    }).lean();
    if (alreadyLinked) return;
    throw new AppError(404, 'GITHUB_INSTALLATION_NOT_FOUND', 'Eligible personal GitHub installation not found');
  }

  private requireActiveStatus(
    installation: GitHubInstallationDocument,
  ): GitHubInstallationDocument {
    if (installation.status === 'suspended') {
      throw new AppError(409, 'GITHUB_INSTALLATION_SUSPENDED', 'GitHub installation is suspended');
    }
    if (installation.status === 'deleted') {
      throw new AppError(410, 'GITHUB_INSTALLATION_DELETED', 'GitHub installation was deleted');
    }
    if (installation.status !== 'active') {
      throw new AppError(409, 'GITHUB_INSTALLATION_INACTIVE', 'GitHub installation is not active');
    }
    return installation;
  }

  static getAccountLogin(account: InstallationAccount): string {
    return account.login;
  }
}
