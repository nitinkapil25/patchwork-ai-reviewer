import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import request from 'supertest';
import { loadEnv } from '../config';
import type { AuthenticatedSession, AuthenticatedUser } from '../auth/auth-types';
import { AuthService } from '../auth/auth-service';
import type { AuthRepository, GitHubIdentity } from '../auth/auth-repository';
import { createErrorHandler } from '../middleware/error-handler';
import { createAuthRouter } from './auth';
import { createLogger } from '../utils/logger';

class MemoryAuthRepository implements AuthRepository {
  private readonly states = new Map<string, Date>();
  private readonly users = new Map<number, AuthenticatedUser>();
  private readonly sessions = new Map<string, { user: AuthenticatedUser; expiresAt: Date }>();

  async createOAuthState(stateHash: string, expiresAt: Date): Promise<void> {
    this.states.set(stateHash, expiresAt);
  }

  async consumeOAuthState(stateHash: string, now: Date): Promise<boolean> {
    const expiresAt = this.states.get(stateHash);
    if (!expiresAt || expiresAt <= now) return false;
    this.states.delete(stateHash);
    return true;
  }

  async findOrCreateUser(identity: GitHubIdentity): Promise<AuthenticatedUser> {
    const user = {
      id: `user-${identity.id}`,
      githubUserId: identity.id,
      githubLogin: identity.login,
      name: identity.name,
    };
    this.users.set(identity.id, user);
    return user;
  }

  async createSession(
    userId: string,
    tokenHash: string,
    expiresAt: Date,
  ): Promise<void> {
    const user = [...this.users.values()].find((item) => item.id === userId);
    if (!user) throw new Error('test user missing');
    this.sessions.set(tokenHash, { user, expiresAt });
  }

  async findSession(tokenHash: string, now: Date): Promise<AuthenticatedSession | null> {
    const session = this.sessions.get(tokenHash);
    return session && session.expiresAt > now ? { user: session.user } : null;
  }

  async deleteSession(tokenHash: string): Promise<void> {
    this.sessions.delete(tokenHash);
  }
}

const env = loadEnv({
  NODE_ENV: 'test',
  MONGODB_URI: 'mongodb://127.0.0.1:27017/test',
  CORS_ORIGINS: 'http://localhost:5173',
  FRONTEND_URL: 'http://localhost:5173',
  GITHUB_APP_CLIENT_ID: 'test-client-id',
  GITHUB_APP_CLIENT_SECRET: 'test-client-secret',
  GITHUB_APP_CALLBACK_URL: 'http://localhost:3000/api/v1/auth/github/callback',
  AUTH_CSRF_SECRET: 'test-csrf-secret'.repeat(3),
});

function createTestApp(options: { production?: boolean } = {}) {
  const repository = new MemoryAuthRepository();
  const fetcher: typeof fetch = async (input) => {
    if (String(input).endsWith('/access_token')) {
      return new Response(JSON.stringify({
        access_token: 'provider-secret-token',
        token_type: 'bearer',
      }));
    }
    return new Response(JSON.stringify({
      id: 987,
      login: 'test-octocat',
      name: 'Test Octocat',
    }));
  };
  const authService = new AuthService(
    options.production ? { ...env, NODE_ENV: 'production' } : env,
    repository,
    fetcher,
  );
  const app = express();
  app.use('/api/v1/auth', createAuthRouter({
    env: options.production ? { ...env, NODE_ENV: 'production' } : env,
    authService,
  }));
  app.use(createErrorHandler(createLogger('silent'), false));
  return app;
}

test('Patchwork authentication routes', async (t) => {
  await t.test('completes OAuth, exposes only the Patchwork user, and invalidates logout sessions', async () => {
    const app = createTestApp();
    const client = request.agent(app);
    const start = await client.get('/api/v1/auth/github');

    assert.equal(start.status, 302);
    const authorizationUrl = new URL(getLocation(start));
    assert.equal(authorizationUrl.origin, 'https://github.com');
    assert.equal(authorizationUrl.searchParams.get('client_id'), 'test-client-id');
    const state = authorizationUrl.searchParams.get('state');
    assert.ok(state);
    const startCookies = getSetCookies(start);
    assert.match(startCookies[0] ?? '', /HttpOnly/);
    assert.match(startCookies[0] ?? '', /SameSite=Lax/);
    assert.match(startCookies[0] ?? '', /Path=\/api\/v1\/auth\/github\/callback/);

    const callback = await client
      .get(`/api/v1/auth/github/callback?code=one-time-code&state=${state}`);
    assert.equal(callback.status, 302);
    assert.equal(callback.headers.location, 'http://localhost:5173/app');
    assert.equal(JSON.stringify(callback.body).includes('provider-secret-token'), false);
    assert.ok(getSetCookies(callback).some((cookie) => cookie.startsWith('patchwork_session=')));

    const currentUser = await client.get('/api/v1/auth/me');
    assert.equal(currentUser.status, 200);
    assert.deepEqual(currentUser.body.data.user, {
      id: 'user-987',
      githubUserId: 987,
      githubLogin: 'test-octocat',
      name: 'Test Octocat',
    });
    assert.match(currentUser.body.data.csrfToken, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(JSON.stringify(currentUser.body).includes('provider-secret-token'), false);

    const logout = await client
      .post('/api/v1/auth/logout')
      .set('Origin', 'http://localhost:5173')
      .set('X-CSRF-Token', currentUser.body.data.csrfToken);
    assert.equal(logout.status, 200);
    assert.deepEqual(logout.body.data, { loggedOut: true });
    assert.equal((await client.get('/api/v1/auth/me')).status, 401);
  });

  await t.test('rejects unauthenticated current-user and logout requests', async () => {
    const app = createTestApp();
    assert.equal((await request(app).get('/api/v1/auth/me')).status, 401);
    assert.equal((await request(app).post('/api/v1/auth/logout')).status, 401);
  });

  await t.test('rejects logout without an allowed origin and session-bound CSRF token', async () => {
    const app = createTestApp();
    const client = request.agent(app);
    const start = await client.get('/api/v1/auth/github');
    const state = new URL(getLocation(start)).searchParams.get('state');
    await client.get(`/api/v1/auth/github/callback?code=one-time-code&state=${state}`);
    const response = await client
      .post('/api/v1/auth/logout')
      .set('Origin', 'https://attacker.example')
      .set('X-CSRF-Token', 'A'.repeat(43));

    assert.equal(response.status, 403);
    assert.equal(response.body.error.code, 'CSRF_VALIDATION_FAILED');
  });

  await t.test('rejects OAuth state replay', async () => {
    const app = createTestApp();
    const client = request.agent(app);
    const start = await client.get('/api/v1/auth/github');
    const state = new URL(getLocation(start)).searchParams.get('state');
    assert.ok(state);
    await client.get(`/api/v1/auth/github/callback?code=one-time-code&state=${state}`);

    const replay = await request(app)
      .get(`/api/v1/auth/github/callback?code=replayed-code&state=${state}`);
    assert.equal(replay.status, 302);
    assert.match(getLocation(replay), /auth_error=state/);
  });

  await t.test('marks auth and session cookies Secure in production', async () => {
    const app = createTestApp({ production: true });
    const client = request.agent(app);
    const start = await client.get('/api/v1/auth/github');
    const stateCookie = getSetCookies(start)[0];
    assert.match(stateCookie ?? '', /; Secure/);
    const state = new URL(getLocation(start)).searchParams.get('state');
    const callback = await client
      .get(`/api/v1/auth/github/callback?code=one-time-code&state=${state}`)
      .set('Cookie', stateCookie?.split(';')[0] ?? '');
    const sessionCookie = getSetCookies(callback).find((cookie) =>
      cookie.startsWith('patchwork_session='));
    assert.ok(sessionCookie);
    assert.match(sessionCookie, /; HttpOnly/);
    assert.match(sessionCookie, /; Secure/);
    assert.match(sessionCookie, /; SameSite=None/);
    assert.match(sessionCookie, /; Path=\//);
    assert.doesNotMatch(sessionCookie, /; Domain=/i);

    // The callback-created session is persisted and usable on the next API
    // request, as it is when the browser returns from the frontend redirect.
    // Supertest's local HTTP agent correctly refuses to retain Secure cookies,
    // so send the callback cookie explicitly as an HTTPS browser would.
    const currentUser = await client
      .get('/api/v1/auth/me')
      .set('Cookie', sessionCookie?.split(';')[0] ?? '');
    assert.equal(currentUser.status, 200);
    assert.equal(currentUser.body.data.user.githubLogin, 'test-octocat');
  });
});

function getLocation(response: { headers: { location?: string } }): string {
  const location = response.headers.location;
  assert.ok(location);
  return location;
}

function getSetCookies(response: { headers: { 'set-cookie'?: string | string[] } }): string[] {
  const value = response.headers['set-cookie'];
  return Array.isArray(value) ? value : value ? [value] : [];
}
