import assert from 'node:assert/strict';
import test from 'node:test';
import express, { type RequestHandler } from 'express';
import request from 'supertest';
import type { Environment } from '../config';
import type { GitHubApiClient } from '../github/github-api';
import type { InstallationService } from '../github/installation-service';
import { AppError } from '../utils/errors';
import { createInstallationConnectRouter } from './installation-connect';

const env = {
  NODE_ENV: 'test',
  AUTH_OAUTH_STATE_TTL_SECONDS: 600,
  GITHUB_APP_SLUG: 'patchwork-reviewer',
  GITHUB_APP_SETUP_URL: 'http://localhost:3000/api/v1/github/installations/callback',
  FRONTEND_URL: 'http://localhost:5173',
} as Environment;
const state = 'A'.repeat(43);

function harness(overrides: {
  accountType?: 'User' | 'Organization' | 'Bot';
  accountId?: number;
  existingInstallation?: boolean;
  authenticated?: boolean;
  nodeEnv?: Environment['NODE_ENV'];
} = {}) {
  const calls: string[] = [];
  const installationService = {
    createLinkState: async (userId: string, githubUserId: number) => {
      calls.push(`create:${userId}:${githubUserId}`);
      return state;
    },
    consumeLinkState: async (value: string, userId: string) => {
      calls.push(`consume:${value}:${userId}`);
      return value === state ? 17 : null;
    },
    upsertCreated: async () => { calls.push('upsert'); },
    linkPersonalInstallation: async () => { calls.push('link'); },
  } as unknown as InstallationService;
  const apiClient = {
    getUserInstallationMetadata: async (username: string) => {
      calls.push(`lookup:${username}`);
      return overrides.existingInstallation ? {
        installationId: 42,
        accountId: overrides.accountId ?? 17,
        accountLogin: 'octocat',
        accountType: overrides.accountType ?? 'User',
        repositorySelection: 'selected',
      } : null;
    },
    getInstallationMetadata: async (installationId: number) => ({
      installationId,
      accountId: overrides.accountId ?? 17,
      accountLogin: 'octocat',
      accountType: overrides.accountType ?? 'User',
      repositorySelection: 'selected',
    }),
  } as unknown as GitHubApiClient;
  const testEnv = { ...env, NODE_ENV: overrides.nodeEnv ?? env.NODE_ENV };
  const authenticate: RequestHandler = (request_, response, next) => {
    if (overrides.authenticated === false) {
      response.status(401).json({ success: false });
      return;
    }
    request_.authenticatedSession = { user: {
      id: 'patchwork-user-1', githubUserId: 17, githubLogin: 'octocat', name: null,
    } };
    next();
  };
  const app = express();
  app.use(createInstallationConnectRouter({ env: testEnv, apiClient, installationService, requireAuthentication: authenticate }));
  app.use((error: unknown, _request: unknown, response: import('express').Response, _next: unknown) => {
    const appError = error instanceof AppError ? error : null;
    response.status(appError?.statusCode ?? 500).json({ success: false, code: appError?.code ?? 'INTERNAL_ERROR' });
  });
  return { app, calls };
}

test('GitHub installation connection flow', async (t) => {
  await t.test('requires a Patchwork session before starting', async () => {
    const { app } = harness({ authenticated: false });
    assert.equal((await request(app).post('/github/installations/connect')).status, 401);
  });

  await t.test('starts a user-bound install flow with an HttpOnly state cookie when no installation exists', async () => {
    const { app, calls } = harness();
    const response = await request(app).post('/github/installations/connect');
    const target = new URL(response.body.data.authorizationUrl);
    assert.equal(response.status, 200);
    assert.equal(target.origin, 'https://github.com');
    assert.equal(target.pathname, '/apps/patchwork-reviewer/installations/new');
    assert.equal(target.searchParams.get('state'), state);
    assert.match(response.headers['set-cookie']?.[0] ?? '', /HttpOnly; SameSite=Lax/);
    assert.deepEqual(calls, ['lookup:octocat', 'create:patchwork-user-1:17']);
  });

  await t.test('uses a secure cross-site state cookie in production and verifies it on callback', async () => {
    const { app } = harness({ nodeEnv: 'production' });
    const start = await request(app).post('/github/installations/connect');
    const stateCookie = start.headers['set-cookie']?.[0] ?? '';
    assert.match(stateCookie, /HttpOnly; SameSite=None; Secure/);
    assert.match(stateCookie, /Path=\/api\/v1\/github\/installations\/callback/);

    const callback = await request(app)
      .get(`/github/installations/callback?installation_id=42&setup_action=install&state=${state}`)
      .set('Cookie', `patchwork_installation_state=${state}`);
    assert.equal(callback.status, 302);
    assert.equal(new URL(callback.headers.location ?? '').searchParams.get('installation'), 'connected');
    assert.match(callback.headers['set-cookie']?.[0] ?? '', /SameSite=None; Secure/);
  });

  await t.test('returns from GitHub repository access updates without requiring a session when no application state is supplied', async () => {
    const { app, calls } = harness({ authenticated: false });
    const response = await request(app)
      .get('/github/installations/callback?installation_id=42&setup_action=update')
      .set('Cookie', `patchwork_installation_state=${state}`);

    assert.equal(response.status, 302);
    assert.equal(new URL(response.headers.location ?? '').searchParams.get('installation'), 'updated');
    assert.deepEqual(calls, []);
  });

  await t.test('keeps authentication on state-correlated installation callbacks', async () => {
    const { app } = harness({ authenticated: false });
    const response = await request(app)
      .get(`/github/installations/callback?installation_id=42&setup_action=install&state=${state}`)
      .set('Cookie', `patchwork_installation_state=${state}`);

    assert.equal(response.status, 401);
  });

  await t.test('links a verified existing personal installation directly', async () => {
    const { app, calls } = harness({ existingInstallation: true });
    const response = await request(app).post('/github/installations/connect');
    assert.equal(response.status, 200);
    assert.deepEqual(response.body, { success: true, data: { connected: true } });
    assert.deepEqual(calls, ['lookup:octocat', 'upsert', 'link']);
    assert.equal(response.headers['set-cookie'], undefined);
  });

  await t.test('rejects mismatched, organization, and bot installations', async (t2) => {
    for (const overrides of [
      { existingInstallation: true, accountId: 18 },
      { existingInstallation: true, accountType: 'Organization' as const },
      { existingInstallation: true, accountType: 'Bot' as const },
    ]) {
      await t2.test(`${overrides.accountType ?? 'mismatched'} installation`, async () => {
        const { app, calls } = harness(overrides);
        const response = await request(app).post('/github/installations/connect');
        assert.equal(response.status, 403);
        assert.equal(response.body.code, 'GITHUB_INSTALLATION_OWNER_MISMATCH');
        assert.deepEqual(calls, ['lookup:octocat']);
      });
    }
  });

  await t.test('repeated connects reuse the same ownership record', async () => {
    const { app, calls } = harness({ existingInstallation: true });
    const first = await request(app).post('/github/installations/connect');
    const second = await request(app).post('/github/installations/connect');
    assert.equal(first.body.data.connected, true);
    assert.equal(second.body.data.connected, true);
    assert.equal(calls.filter((call) => call === 'link').length, 2);
  });

  await t.test('links only the verified personal installation owned by the signed-in GitHub ID', async () => {
    const { app, calls } = harness();
    const response = await request(app)
      .get(`/github/installations/callback?installation_id=42&setup_action=update&state=${state}`)
      .set('Cookie', `patchwork_installation_state=${state}`);
    assert.equal(response.status, 302);
    assert.equal(new URL(response.headers.location ?? '').searchParams.get('installation'), 'connected');
    assert.deepEqual(calls, [`consume:${state}:patchwork-user-1`, 'upsert', 'link']);
  });

  await t.test('rejects organization and bot installs without creating a link', async (t2) => {
    for (const accountType of ['Organization', 'Bot'] as const) {
      await t2.test(accountType, async () => {
        const { app, calls } = harness({ accountType });
        const response = await request(app)
          .get(`/github/installations/callback?installation_id=42&setup_action=install&state=${state}`)
          .set('Cookie', `patchwork_installation_state=${state}`);
        assert.equal(response.status, 302);
        assert.equal(new URL(response.headers.location ?? '').searchParams.get('installation'), 'GITHUB_INSTALLATION_OWNER_MISMATCH');
        assert.equal(calls.includes('link'), false);
      });
    }
  });

  await t.test('rejects a different personal account and state mismatch', async (t2) => {
    const mismatch = harness({ accountId: 18 });
    const denied = await request(mismatch.app)
      .get(`/github/installations/callback?installation_id=42&setup_action=install&state=${state}`)
      .set('Cookie', `patchwork_installation_state=${state}`);
    assert.equal(new URL(denied.headers.location ?? '').searchParams.get('installation'), 'GITHUB_INSTALLATION_OWNER_MISMATCH');
    assert.equal(mismatch.calls.includes('link'), false);

    const invalidState = harness();
    const replay = await request(invalidState.app)
      .get(`/github/installations/callback?installation_id=42&setup_action=install&state=${state}`)
      .set('Cookie', `patchwork_installation_state=${'B'.repeat(43)}`);
    assert.equal(new URL(replay.headers.location ?? '').searchParams.get('installation'), 'GITHUB_INSTALLATION_STATE_INVALID');
    assert.equal(invalidState.calls.some((call) => call.startsWith('consume:')), false);
  });
});
