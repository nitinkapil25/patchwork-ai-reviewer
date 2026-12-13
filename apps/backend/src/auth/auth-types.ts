import type { Request } from 'express';

export interface AuthenticatedUser {
  id: string;
  githubUserId: number;
  githubLogin: string;
  name: string | null;
}

export interface AuthenticatedSession {
  user: AuthenticatedUser;
}

declare module 'express-serve-static-core' {
  interface Request {
    authenticatedSession?: AuthenticatedSession;
  }
}

export type AuthenticatedRequest = Request & {
  authenticatedSession: AuthenticatedSession;
};
