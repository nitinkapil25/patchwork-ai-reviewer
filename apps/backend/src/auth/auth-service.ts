import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { Environment } from '../config';
import { AppError } from '../utils/errors';
import type { AuthenticatedSession, AuthenticatedUser } from './auth-types';
import {
  MongoAuthRepository,
  type AuthRepository,
  type GitHubIdentity,
} from './auth-repository';

const githubTokenResponseSchema = z.object({
  access_token: z.string().min(1),
  token_type: z.string().min(1),
});

const githubUserResponseSchema = z.object({
  id: z.number().int().positive(),
  login: z.string().trim().min(1).max(39),
  name: z.string().max(200).nullable().optional(),
});

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export interface LoginSession {
  user: AuthenticatedUser;
  sessionToken: string;
  csrfToken: string;
  expiresAt: Date;
}

export class AuthService {
  constructor(
    private readonly env: Environment,
    private readonly repository: AuthRepository = new MongoAuthRepository(),
    private readonly fetcher: typeof fetch = fetch.bind(globalThis),
    private readonly now: () => Date = () => new Date(),
  ) {}

  async createAuthorizationUrl(): Promise<{ url: string; state: string }> {
    this.requireConfigured();
    const state = randomBytes(32).toString('base64url');
    const expiresAt = new Date(
      this.now().getTime() + this.env.AUTH_OAUTH_STATE_TTL_SECONDS * 1000,
    );
    await this.repository.createOAuthState(hashToken(state), expiresAt);

    const url = new URL('https://github.com/login/oauth/authorize');
    url.searchParams.set('client_id', this.env.GITHUB_APP_CLIENT_ID!);
    url.searchParams.set('redirect_uri', this.env.GITHUB_APP_CALLBACK_URL!);
    url.searchParams.set('state', state);
    return { url: url.toString(), state };
  }

  async completeAuthorization(input: {
    code?: string;
    state?: string;
    stateCookie?: string;
    providerError?: string;
  }): Promise<LoginSession> {
    this.requireConfigured();
    const state = input.state;
    const stateCookie = input.stateCookie;
    if (!state || !stateCookie || !safeEqual(state, stateCookie) || !TOKEN_PATTERN.test(state)) {
      throw new AppError(400, 'OAUTH_STATE_INVALID', 'GitHub sign-in state is invalid or expired');
    }

    const consumed = await this.repository.consumeOAuthState(
      hashToken(state),
      this.now(),
    );
    if (!consumed) {
      throw new AppError(400, 'OAUTH_STATE_INVALID', 'GitHub sign-in state is invalid or expired');
    }
    if (input.providerError || !input.code || input.code.length > 512) {
      throw new AppError(400, 'GITHUB_AUTHORIZATION_DENIED', 'GitHub sign-in was not authorized');
    }

    const identity = await this.fetchGitHubIdentity(input.code);
    const user = await this.repository.findOrCreateUser(identity);
    const sessionToken = randomBytes(32).toString('base64url');
    const csrfToken = this.createCsrfToken(sessionToken);
    if (!csrfToken) {
      throw new AppError(503, 'GITHUB_AUTH_NOT_CONFIGURED', 'GitHub sign-in is not configured');
    }
    const expiresAt = new Date(
      this.now().getTime() + this.env.AUTH_SESSION_TTL_SECONDS * 1000,
    );
    await this.repository.createSession(
      user.id,
      hashToken(sessionToken),
      expiresAt,
    );

    return { user, sessionToken, csrfToken, expiresAt };
  }

  async authenticate(sessionToken: string | undefined): Promise<AuthenticatedSession | null> {
    if (!sessionToken || !TOKEN_PATTERN.test(sessionToken)) return null;
    return this.repository.findSession(hashToken(sessionToken), this.now());
  }

  async invalidateSession(sessionToken: string): Promise<void> {
    if (!TOKEN_PATTERN.test(sessionToken)) return;
    await this.repository.deleteSession(hashToken(sessionToken));
  }

  createCsrfToken(sessionToken: string | undefined): string | null {
    if (!sessionToken || !TOKEN_PATTERN.test(sessionToken) || !this.env.AUTH_CSRF_SECRET) {
      return null;
    }
    return createHmac('sha256', this.env.AUTH_CSRF_SECRET)
      .update(sessionToken, 'utf8')
      .digest('base64url');
  }

  verifyCsrfToken(token: string | undefined, sessionToken: string | undefined): boolean {
    const expected = this.createCsrfToken(sessionToken);
    return Boolean(token && expected && TOKEN_PATTERN.test(token) && safeEqual(token, expected));
  }

  private requireConfigured(): void {
    if (!this.env.GITHUB_APP_CLIENT_ID
      || !this.env.GITHUB_APP_CLIENT_SECRET
      || !this.env.GITHUB_APP_CALLBACK_URL
      || !this.env.AUTH_CSRF_SECRET) {
      throw new AppError(
        503,
        'GITHUB_AUTH_NOT_CONFIGURED',
        'GitHub sign-in is not configured',
      );
    }
  }

  private async fetchGitHubIdentity(code: string): Promise<GitHubIdentity> {
    try {
      const tokenResponse = await this.fetcher('https://github.com/login/oauth/access_token', {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          client_id: this.env.GITHUB_APP_CLIENT_ID!,
          client_secret: this.env.GITHUB_APP_CLIENT_SECRET!,
          code,
          redirect_uri: this.env.GITHUB_APP_CALLBACK_URL!,
        }),
        signal: AbortSignal.timeout(10000),
        redirect: 'error',
      });
      if (!tokenResponse.ok) throw new Error('OAuth token exchange failed');
      const tokenResult = githubTokenResponseSchema.safeParse(await tokenResponse.json());
      if (!tokenResult.success || tokenResult.data.token_type.toLowerCase() !== 'bearer') {
        throw new Error('OAuth token response was invalid');
      }

      const userResponse = await this.fetcher('https://api.github.com/user', {
        headers: {
          accept: 'application/vnd.github+json',
          authorization: `Bearer ${tokenResult.data.access_token}`,
          'x-github-api-version': '2022-11-28',
        },
        signal: AbortSignal.timeout(10000),
        redirect: 'error',
      });
      if (!userResponse.ok) throw new Error('GitHub identity request failed');
      const userResult = githubUserResponseSchema.safeParse(await userResponse.json());
      if (!userResult.success) throw new Error('GitHub identity response was invalid');

      return {
        id: userResult.data.id,
        login: userResult.data.login,
        name: userResult.data.name ?? null,
      };
    } catch {
      throw new AppError(
        502,
        'GITHUB_AUTH_FAILED',
        'GitHub sign-in could not be completed',
      );
    }
  }
}

export function hashToken(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function safeEqual(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left, 'utf8');
  const rightBuffer = Buffer.from(right, 'utf8');
  return leftBuffer.length === rightBuffer.length
    && timingSafeEqual(leftBuffer, rightBuffer);
}
