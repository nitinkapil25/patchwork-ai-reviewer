import mongoose, { InferSchemaType, Model, Schema } from 'mongoose';

const installationLinkStateSchema = new Schema({
  stateHash: { type: String, required: true, unique: true, immutable: true },
  userId: { type: String, required: true, immutable: true },
  githubUserId: { type: Number, required: true, immutable: true },
  expiresAt: { type: Date, required: true, expires: 0 },
}, { timestamps: true, collection: 'installation_link_states' });

export type InstallationLinkStateDocument = InferSchemaType<typeof installationLinkStateSchema>;
export const InstallationLinkStateModel: Model<InstallationLinkStateDocument> =
  mongoose.models.InstallationLinkState as Model<InstallationLinkStateDocument>
  ?? mongoose.model<InstallationLinkStateDocument>('InstallationLinkState', installationLinkStateSchema);
