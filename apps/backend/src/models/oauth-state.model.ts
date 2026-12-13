import mongoose, { InferSchemaType, Model, Schema } from 'mongoose';

const oauthStateSchema = new Schema(
  {
    stateHash: { type: String, required: true, immutable: true, match: /^[a-f0-9]{64}$/ },
    expiresAt: { type: Date, required: true, immutable: true },
  },
  { timestamps: true, collection: 'oauth_states', strict: 'throw' },
);

oauthStateSchema.index({ stateHash: 1 }, { unique: true, name: 'oauth_states_hash_unique' });
oauthStateSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0, name: 'oauth_states_expiry_ttl' });

export type OAuthStateDocument = InferSchemaType<typeof oauthStateSchema>;

export const OAuthStateModel: Model<OAuthStateDocument> =
  mongoose.models.OAuthState as Model<OAuthStateDocument>
  ?? mongoose.model<OAuthStateDocument>('OAuthState', oauthStateSchema);
