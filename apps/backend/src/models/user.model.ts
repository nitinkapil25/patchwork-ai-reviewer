import mongoose, { InferSchemaType, Model, Schema } from 'mongoose';

const userSchema = new Schema(
  {
    githubUserId: { type: Number, required: true, immutable: true, min: 1 },
    githubLogin: { type: String, required: true, trim: true, maxlength: 39 },
    name: { type: String, trim: true, maxlength: 200, default: null },
    lastLoginAt: { type: Date, required: true },
  },
  { timestamps: true, collection: 'users', strict: 'throw' },
);

userSchema.index({ githubUserId: 1 }, { unique: true, name: 'users_github_id_unique' });

export type UserDocument = InferSchemaType<typeof userSchema>;

export const UserModel: Model<UserDocument> =
  mongoose.models.PatchworkUser as Model<UserDocument>
  ?? mongoose.model<UserDocument>('PatchworkUser', userSchema);
