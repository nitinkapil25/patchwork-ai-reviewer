import assert from 'node:assert/strict';
import test from 'node:test';
import { loadEnv } from '../config';
import type { AuthenticatedSession, AuthenticatedUser } from './auth-types';
import { AuthService, hashToken } from './auth-service';
import type { AuthRepository, GitHubIdentity } from './auth-repository';

class MemoryAuthRepository implements AuthRepository {
  readonly states = new Map<string, Date>();
  readonly users = new Map<number, AuthenticatedUser>();
  readonly sessions = new Map<string, { user: AuthenticatedUser; expiresAt: Date }>();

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
    const user = this.users.get(identity.id) ?? {
      id: `user-${identity.id}`,
      githubUserId: identity.id,
      githubLogin: identity.login,
      name: identity.name,
    };
    user.githubLogin = identity.login;
    user.name = identity.name;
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
    if (!session || session.expiresAt <= now) return null;
    return { user: session.user };
  }

  async deleteSession(tokenHash: string): Promise<void> {
    this.sessions.delete(tokenHash);
  }
}

const env = loadEnv({
  NODE_ENV: 'test',
  MONGODB_URI: 'mongodb://127.0.0.1:27017/test',
  GITHUB_APP_CLIENT_ID: 'test-client-id',
  GITHUB_APP_CLIENT_SECRET: 'test-client-secret',
  GITHUB_APP_CALLBACK_URL: 'http://localhost:3000/api/v1/auth/github/callback',
  AUTH_CSRF_SECRET: 'test-csrf-secret'.repeat(3),
});

test('GitHub OAuth and session security', async (t) => {
  await t.test('creates a random, hashed, expiring, single-use OAuth state', async () => {
    const repository = new MemoryAuthRepository();
    const auth = new AuthService(env, repository);

    const [first, second] = await Promise.all([
      auth.createAuthorizationUrl(),
      auth.createAuthorizationUrl(),
    ]);

    assert.notEqual(first.state, second.state);
    assert.equal(repository.states.has(first.state), false);
    assert.equal(repository.states.has(hashToken(first.state)), true);
    const authorization = new URL(first.url);
    assert.equal(authorization.origin, 'https://github.com');
    assert.equal(authorization.pathname, '/login/oauth/authorize');
    assert.equal(authorization.searchParams.get('client_id'), 'test-client-id');
    assert.equal(authorization.searchParams.get('redirect_uri'), env.GITHUB_APP_CALLBACK_URL);
    assert.equal(authorization.searchParams.get('state'), first.state);
  });

  await t.test('exchanges the code server-side and persists identity and only session hashes', async () => {
    const repository = new MemoryAuthRepository();
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    const fetcher: typeof fetch = async (input, init) => {
      const url = String(input);
      requests.push({ url, init });
      if (url.endsWith('/access_token')) {
        return new Response(JSON.stringify({
          access_token: 'provider-access-token',
          token_type: 'bearer',
        }), { status: 200 });
      }
      return new Response(JSON.stringify({
        id: 501,
        login: 'octocat',
        name: 'Octo Cat',
        email: 'private@example.test',
      }), { status: 200 });
    };
    const auth = new AuthService(env, repository, fetcher);
    const { state } = await auth.createAuthorizationUrl();
    const login = await auth.completeAuthorization({
      state,
      stateCookie: state,
      code: 'oauth-code',
    });

    assert.deepEqual(login.user, {
      id: 'user-501',
      githubUserId: 501,
      githubLogin: 'octocat',
      name: 'Octo Cat',
    });
    assert.match(login.sessionToken, /^[A-Za-z0-9_-]{43}$/);
    assert.match(login.csrfToken, /^[A-Za-z0-9_-]{43}$/);
    assert.ok(requests[0]);
    assert.ok(requests[1]);
    assert.equal(requests.length, 2);
    assert.equal(requests[0].url, 'https://github.com/login/oauth/access_token');
    assert.equal(requests[1].url, 'https://api.github.com/user');
    assert.match(
      new Headers(requests[1].init?.headers).get('authorization') ?? '',
      /^Bearer provider-access-token$/,
    );
    assert.equal(repository.sessions.has(login.sessionToken), false);
    assert.equal(repository.sessions.has(hashToken(login.sessionToken)), true);

    const session = await auth.authenticate(login.sessionToken);
    assert.deepEqual(session?.user, login.user);
    assert.equal(auth.verifyCsrfToken(login.csrfToken, login.sessionToken), true);
    assert.equal(auth.verifyCsrfToken(login.csrfToken, 'A'.repeat(43)), false);
  });

  await t.test('rejects state mismatch and OAuth state replay', async () => {
    const repository = new MemoryAuthRepository();
    const auth = new AuthService(env, repository, async () => {
      throw new Error('fetch must not run');
    });
    const { state } = await auth.createAuthorizationUrl();

    await assert.rejects(
      () => auth.completeAuthorization({ state, stateCookie: 'B'.repeat(43), code: 'code' }),
      /state is invalid or expired/,
    );
    assert.equal(repository.states.has(hashToken(state)), true);

    await auth.completeAuthorization({
      state,
      stateCookie: state,
      providerError: 'access_denied',
    }).catch(() => undefined);
    await assert.rejects(
      () => auth.completeAuthorization({
        state,
        stateCookie: state,
        code: 'replayed-code',
      }),
      /state is invalid or expired/,
    );
  });

  await t.test('does not expose provider failures or token response details', async () => {
    const repository = new MemoryAuthRepository();
    const auth = new AuthService(env, repository, async () =>
      new Response(JSON.stringify({ error: 'bad_verification_code', access_token: 'secret-token' }), {
        status: 401,
      }));
    const { state } = await auth.createAuthorizationUrl();

    await assert.rejects(
      () => auth.completeAuthorization({ state, stateCookie: state, code: 'bad-code' }),
      (error: unknown) => error instanceof Error
        && error.message === 'GitHub sign-in could not be completed'
        && !error.message.includes('secret-token'),
    );
  });

  await t.test('expires sessions and invalidates them on logout', async () => {
    let currentTime = new Date('2026-12-09T00:00:00.000Z');
    const repository = new MemoryAuthRepository();
    const auth = new AuthService(env, repository, async (input) => {
      if (String(input).endsWith('/access_token')) {
        return new Response(JSON.stringify({ access_token: 'token', token_type: 'bearer' }));
      }
      return new Response(JSON.stringify({ id: 502, login: 'octo-user', name: null }));
    }, () => currentTime);
    const { state } = await auth.createAuthorizationUrl();
    const login = await auth.completeAuthorization({
      state,
      stateCookie: state,
      code: 'code',
    });
    assert.ok(await auth.authenticate(login.sessionToken));

    currentTime = new Date(login.expiresAt.getTime() + 1);
    assert.equal(await auth.authenticate(login.sessionToken), null);
    await auth.invalidateSession(login.sessionToken);
    assert.equal(repository.sessions.has(hashToken(login.sessionToken)), false);
  });
});
