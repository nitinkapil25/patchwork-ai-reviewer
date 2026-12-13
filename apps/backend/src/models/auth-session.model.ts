import mongoose, { InferSchemaType, Model, Schema } from 'mongoose';

const authSessionSchema = new Schema(
  {
    tokenHash: { type: String, required: true, immutable: true, match: /^[a-f0-9]{64}$/ },
    userId: { type: Schema.Types.ObjectId, ref: 'PatchworkUser', required: true, immutable: true },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true, collection: 'auth_sessions', strict: 'throw' },
);

authSessionSchema.index({ tokenHash: 1 }, { unique: true, name: 'auth_sessions_token_hash_unique' });
authSessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0, name: 'auth_sessions_expiry_ttl' });

export type AuthSessionDocument = InferSchemaType<typeof authSessionSchema>;

export const AuthSessionModel: Model<AuthSessionDocument> =
  mongoose.models.AuthSession as Model<AuthSessionDocument>
  ?? mongoose.model<AuthSessionDocument>('AuthSession', authSessionSchema);
