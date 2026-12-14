import assert from 'node:assert/strict';
import test from 'node:test';
import { loadEnv } from './env';

test('environment configuration', async (t) => {
  await t.test('loads valid configuration', () => {
    const env = loadEnv({
      NODE_ENV: 'test',
      PORT: '3100',
      MONGODB_URI: 'mongodb://127.0.0.1:27017/test',
    });

    assert.equal(env.PORT, 3100);
    assert.equal(env.TRUST_PROXY_HOPS, 0);
    assert.equal(env.MONGODB_URI, 'mongodb://127.0.0.1:27017/test');
    assert.equal(env.MONGODB_DNS_SERVERS, '');
    assert.equal(env.FRONTEND_URL, 'http://localhost:5173');
    assert.equal(env.AUTH_SESSION_TTL_SECONDS, 604800);
    assert.equal(env.AUTH_OAUTH_STATE_TTL_SECONDS, 600);
    assert.equal(env.GITHUB_WEBHOOK_DELIVERY_RETENTION_DAYS, 30);
    assert.equal(env.GITHUB_WEBHOOK_PROCESSING_LEASE_SECONDS, 120);
    assert.equal(env.RATE_LIMIT_WINDOW_MS, 60000);
    assert.equal(env.RATE_LIMIT_AUTH_REQUESTS, 20);
    assert.equal(env.RATE_LIMIT_GITHUB_REQUESTS, 120);
    assert.equal(env.RATE_LIMIT_REVIEW_REQUESTS, 10);
    assert.equal(env.RATE_LIMIT_MAX_BUCKETS, 20000);
    assert.equal(env.REVIEW_MAX_CONCURRENT_PER_USER, 2);
    assert.equal(env.REVIEW_MAX_CONCURRENT_GLOBAL, 20);
    assert.equal(env.REVIEW_EXECUTION_TIMEOUT_MS, 300000);
  });

  await t.test('accepts a bounded reverse proxy hop count', () => {
    const env = loadEnv({
      NODE_ENV: 'test',
      MONGODB_URI: 'mongodb://127.0.0.1:27017/test',
      TRUST_PROXY_HOPS: '1',
    });
    assert.equal(env.TRUST_PROXY_HOPS, 1);
    assert.throws(() => loadEnv({
      NODE_ENV: 'test',
      MONGODB_URI: 'mongodb://127.0.0.1:27017/test',
      TRUST_PROXY_HOPS: '11',
    }), /Invalid environment configuration/);
  });

  await t.test('fails clearly when MONGODB_URI is missing', () => {
    assert.throws(
      () => loadEnv({ NODE_ENV: 'test' }),
      /Invalid environment configuration/,
    );
  });

  await t.test('rejects invalid port values', () => {
    assert.throws(
      () =>
        loadEnv({
          NODE_ENV: 'test',
          PORT: '70000',
          MONGODB_URI: 'mongodb://127.0.0.1:27017/test',
        }),
      /Invalid environment configuration/,
    );
  });

  await t.test('validates comma-separated MongoDB DNS resolver addresses', () => {
    const env = loadEnv({
      NODE_ENV: 'test',
      MONGODB_URI: 'mongodb://127.0.0.1:27017/test',
      MONGODB_DNS_SERVERS: '192.168.1.1,1.1.1.1',
    });
    assert.equal(env.MONGODB_DNS_SERVERS, '192.168.1.1,1.1.1.1');

    assert.throws(
      () => loadEnv({
        NODE_ENV: 'test',
        MONGODB_URI: 'mongodb://127.0.0.1:27017/test',
        MONGODB_DNS_SERVERS: '192.168.1.1,not-an-ip',
      }),
      /MONGODB_DNS_SERVERS must contain comma-separated IP addresses/,
    );
  });

  await t.test('rejects inconsistent Pull Request file resource limits', () => {
    assert.throws(
      () => loadEnv({
        NODE_ENV: 'test',
        MONGODB_URI: 'mongodb://127.0.0.1:27017/test',
        GITHUB_PR_FILE_PATCH_MAX_BYTES: '2048',
        GITHUB_PR_TOTAL_PATCH_MAX_BYTES: '1024',
      }),
      /Per-file patch limit cannot exceed the total patch limit/,
    );
  });

  await t.test('loads bounded AI provider defaults and normalizes an empty API key', () => {
    const env = loadEnv({
      NODE_ENV: 'test',
      MONGODB_URI: 'mongodb://127.0.0.1:27017/test',
      AI_PROVIDER: 'openai-compatible',
      AI_API_KEY: '  ',
    });

    assert.equal(env.AI_PROVIDER, 'openai-compatible');
    assert.equal(env.AI_API_KEY, undefined);
    assert.equal(env.GEMINI_API_KEY, undefined);
    assert.equal(env.GROQ_API_KEY, undefined);
    assert.equal(env.GROQ_BASE_URL, 'https://api.groq.com/openai/v1');
    assert.equal(env.GROQ_MODEL, 'openai/gpt-oss-20b');
    assert.equal(env.AI_MODEL, 'gpt-4.1-mini');
    assert.equal(env.AI_TIMEOUT_MS, 30000);
    assert.equal(env.AI_ANALYSIS_MAX_INPUT_BYTES, 131072);
  });

  await t.test('selects Gemini with its free-tier Flash-Lite model by default', () => {
    const env = loadEnv({
      NODE_ENV: 'test',
      MONGODB_URI: 'mongodb://127.0.0.1:27017/test',
      GEMINI_API_KEY: '  test-gemini-key  ',
    });

    assert.equal(env.AI_PROVIDER, 'gemini');
    assert.equal(env.GEMINI_API_KEY, 'test-gemini-key');
    assert.equal(env.AI_MODEL, 'gemini-3.5-flash-lite');
  });

  await t.test('allows an explicit model override and rejects unknown providers', () => {
    const env = loadEnv({
      NODE_ENV: 'test',
      MONGODB_URI: 'mongodb://127.0.0.1:27017/test',
      AI_PROVIDER: 'gemini',
      AI_MODEL: 'gemini-custom-model',
    });
    assert.equal(env.AI_MODEL, 'gemini-custom-model');

    assert.throws(
      () => loadEnv({
        NODE_ENV: 'test',
        MONGODB_URI: 'mongodb://127.0.0.1:27017/test',
        AI_PROVIDER: 'unsupported-provider',
      }),
      /Invalid environment configuration/,
    );
  });

  await t.test('rejects unsafe AI provider URLs and out-of-range input limits', () => {
    assert.throws(
      () => loadEnv({
        NODE_ENV: 'test',
        MONGODB_URI: 'mongodb://127.0.0.1:27017/test',
        AI_BASE_URL: 'https://user:password@example.com/v1',
      }),
      /AI_BASE_URL must be an HTTP\(S\) URL/,
    );
    assert.throws(
      () => loadEnv({
        NODE_ENV: 'test',
        MONGODB_URI: 'mongodb://127.0.0.1:27017/test',
        AI_ANALYSIS_MAX_INPUT_BYTES: '1048577',
      }),
      /Invalid environment configuration/,
    );
    assert.throws(
      () => loadEnv({
        NODE_ENV: 'test',
        MONGODB_URI: 'mongodb://127.0.0.1:27017/test',
        GROQ_BASE_URL: 'https://other.example.com/openai/v1',
      }),
      /GROQ_BASE_URL must use the official Groq HTTPS API endpoint/,
    );
  });

  await t.test('normalizes multiline private key escapes', () => {
    const env = loadEnv({
      NODE_ENV: 'test',
      MONGODB_URI: 'mongodb://127.0.0.1:27017/test',
      GITHUB_APP_PRIVATE_KEY: '-----BEGIN RSA PRIVATE KEY-----\\nline\\n-----END RSA PRIVATE KEY-----',
    });

    assert.match(env.GITHUB_APP_PRIVATE_KEY ?? '', /\n/);
  });

  await t.test('requires GitHub credentials in production', () => {
    assert.throws(
      () =>
        loadEnv({
          NODE_ENV: 'production',
          MONGODB_URI: 'mongodb://127.0.0.1:27017/test',
        }),
      /GITHUB_APP_ID|GITHUB_APP_PRIVATE_KEY|GITHUB_WEBHOOK_SECRET/,
    );
  });

  await t.test('requires explicit OAuth, CSRF, and CORS configuration in production', () => {
    assert.throws(
      () => loadEnv({
        NODE_ENV: 'production',
        MONGODB_URI: 'mongodb://127.0.0.1:27017/test',
        CORS_ORIGINS: '*',
        GITHUB_APP_CLIENT_ID: 'client-id',
        GITHUB_APP_CLIENT_SECRET: 'client-secret',
        GITHUB_APP_CALLBACK_URL: 'http://api.example.com/api/v1/auth/github/callback',
        AUTH_CSRF_SECRET: 'x'.repeat(32),
      }),
      /CORS_ORIGINS must list explicit origins/,
    );

    assert.throws(
      () => loadEnv({
        NODE_ENV: 'production',
        MONGODB_URI: 'mongodb://127.0.0.1:27017/test',
        CORS_ORIGINS: 'https://app.example.com',
        FRONTEND_URL: 'https://app.example.com',
        GITHUB_APP_CLIENT_ID: 'client-id',
        GITHUB_APP_CLIENT_SECRET: 'client-secret',
        GITHUB_APP_CALLBACK_URL: 'http://api.example.com/api/v1/auth/github/callback',
        AUTH_CSRF_SECRET: 'x'.repeat(32),
      }),
      /GITHUB_APP_CALLBACK_URL must use HTTPS in production/,
    );
  });

  await t.test('rejects localhost and loopback production redirect URLs', () => {
    const common = {
      NODE_ENV: 'production',
      MONGODB_URI: 'mongodb://127.0.0.1:27017/test',
      CORS_ORIGINS: 'https://app.example.com',
      FRONTEND_URL: 'https://app.example.com',
    };

    assert.throws(
      () => loadEnv({ ...common, FRONTEND_URL: 'https://localhost' }),
      /FRONTEND_URL must not use a localhost or loopback host/,
    );
    assert.throws(
      () => loadEnv({
        ...common,
        GITHUB_APP_SETUP_URL: 'https://localhost/api/v1/github/installations/callback',
      }),
      /GITHUB_APP_SETUP_URL must not use a localhost or loopback host/,
    );
    assert.throws(
      () => loadEnv({
        ...common,
        GITHUB_APP_CALLBACK_URL: 'https://127.0.0.1/api/v1/auth/github/callback',
      }),
      /GITHUB_APP_CALLBACK_URL must not use a localhost or loopback host/,
    );
  });
});
