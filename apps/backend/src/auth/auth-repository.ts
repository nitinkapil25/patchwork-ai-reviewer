import { AuthSessionModel } from '../models/auth-session.model';
import { OAuthStateModel } from '../models/oauth-state.model';
import type { UserDocument } from '../models/user.model';
import { UserModel } from '../models/user.model';
import type { AuthenticatedSession, AuthenticatedUser } from './auth-types';

export interface GitHubIdentity {
  id: number;
  login: string;
  name: string | null;
}

export interface AuthRepository {
  createOAuthState(stateHash: string, expiresAt: Date): Promise<void>;
  consumeOAuthState(stateHash: string, now: Date): Promise<boolean>;
  findOrCreateUser(identity: GitHubIdentity): Promise<AuthenticatedUser>;
  createSession(
    userId: string,
    tokenHash: string,
    expiresAt: Date,
  ): Promise<void>;
  findSession(tokenHash: string, now: Date): Promise<AuthenticatedSession | null>;
  deleteSession(tokenHash: string): Promise<void>;
}

export class MongoAuthRepository implements AuthRepository {
  async createOAuthState(stateHash: string, expiresAt: Date): Promise<void> {
    await OAuthStateModel.create({ stateHash, expiresAt });
  }

  async consumeOAuthState(stateHash: string, now: Date): Promise<boolean> {
    const state = await OAuthStateModel.findOneAndDelete({
      stateHash,
      expiresAt: { $gt: now },
    }).lean();
    return state !== null;
  }

  async findOrCreateUser(identity: GitHubIdentity): Promise<AuthenticatedUser> {
    const user = await UserModel.findOneAndUpdate(
      { githubUserId: identity.id },
      {
        $set: {
          githubLogin: identity.login,
          name: identity.name,
          lastLoginAt: new Date(),
        },
        $setOnInsert: { githubUserId: identity.id },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    ).lean();

    return toAuthenticatedUser(user);
  }

  async createSession(
    userId: string,
    tokenHash: string,
    expiresAt: Date,
  ): Promise<void> {
    await AuthSessionModel.create({
      userId,
      tokenHash,
      expiresAt,
    });
  }

  async findSession(tokenHash: string, now: Date): Promise<AuthenticatedSession | null> {
    const session = await AuthSessionModel.findOne({
      tokenHash,
      expiresAt: { $gt: now },
    }).lean();
    if (!session) return null;

    const user = await UserModel.findById(session.userId).lean();
    if (!user) return null;

    return {
      user: toAuthenticatedUser(user),
    };
  }

  async deleteSession(tokenHash: string): Promise<void> {
    await AuthSessionModel.deleteOne({ tokenHash });
  }
}

function toAuthenticatedUser(
  user: UserDocument | null | undefined,
): AuthenticatedUser {
  if (!user) throw new Error('Persisted Patchwork user could not be loaded');
  const record = user as UserDocument & { _id: { toString(): string } };
  return {
    id: record._id.toString(),
    githubUserId: record.githubUserId,
    githubLogin: record.githubLogin,
    name: record.name ?? null,
  };
}
