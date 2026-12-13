import mongoose, { InferSchemaType, Model, Schema } from 'mongoose';
import type { InstallationStatus } from '../github/types';

const githubInstallationSchema = new Schema(
  {
    installationId: { type: Number, required: true, unique: true, immutable: true },
    patchworkUserId: { type: String, trim: true, default: undefined },
    linkedAt: { type: Date, default: undefined },
    accountId: { type: Number, required: true },
    accountLogin: { type: String, required: true, trim: true },
    accountType: {
      type: String,
      required: true,
      enum: ['Organization', 'User', 'Bot'],
    },
    repositorySelection: {
      type: String,
      required: true,
      enum: ['all', 'selected'],
    },
    status: {
      type: String,
      required: true,
      enum: ['active', 'suspended', 'deleted'] satisfies InstallationStatus[],
    },
    appSlug: { type: String, trim: true },
    suspendedAt: { type: Date },
    deletedAt: { type: Date },
    permissions: { type: Map, of: String, default: undefined },
    events: { type: [String], default: undefined },
    repositoryIds: { type: [Number], default: undefined },
  },
  { timestamps: true, collection: 'github_installations' },
);

githubInstallationSchema.index({ accountId: 1 });
githubInstallationSchema.index({ patchworkUserId: 1, status: 1 });
githubInstallationSchema.index({ status: 1, updatedAt: -1 });

export type GitHubInstallationDocument = InferSchemaType<typeof githubInstallationSchema>;

export const GitHubInstallationModel: Model<GitHubInstallationDocument> =
  mongoose.models.GitHubInstallation as Model<GitHubInstallationDocument>
  ?? mongoose.model<GitHubInstallationDocument>('GitHubInstallation', githubInstallationSchema);
