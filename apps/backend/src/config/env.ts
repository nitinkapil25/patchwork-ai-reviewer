import 'dotenv/config';
import { isIP } from 'node:net';
import { z } from 'zod';

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  // Number of trusted reverse-proxy hops. Keep zero unless deployed behind a known proxy.
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(0),
  MONGODB_URI: z.string().trim().min(1, 'MONGODB_URI is required'),
  MONGODB_SERVER_SELECTION_TIMEOUT_MS: z.coerce.number().int().positive().default(10000),
  MONGODB_DNS_SERVERS: z.string().default(''),
  CORS_ORIGINS: z.string().default('http://localhost:5173'),
  FRONTEND_URL: z.string().url().refine((value) => {
    const url = new URL(value);
    return (url.protocol === 'https:' || url.protocol === 'http:')
      && !url.username && !url.password && !url.search && !url.hash;
  }, 'FRONTEND_URL must be an HTTP(S) URL without credentials, query, or fragment').default('http://localhost:5173')
    .transform((value) => value.replace(/\/+$/, '')),
  AUTH_SESSION_TTL_SECONDS: z.coerce.number().int().min(900).max(2592000).default(604800),
  AUTH_OAUTH_STATE_TTL_SECONDS: z.coerce.number().int().min(60).max(900).default(600),
  AUTH_CSRF_SECRET: z.string().trim().min(32).optional()
    .transform((value) => value || undefined),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).max(3600000).default(60000),
  RATE_LIMIT_AUTH_REQUESTS: z.coerce.number().int().positive().max(10000).default(20),
  RATE_LIMIT_GITHUB_REQUESTS: z.coerce.number().int().positive().max(10000).default(120),
  RATE_LIMIT_REVIEW_REQUESTS: z.coerce.number().int().positive().max(1000).default(10),
  RATE_LIMIT_OTHER_REQUESTS: z.coerce.number().int().positive().max(10000).default(120),
  RATE_LIMIT_MAX_BUCKETS: z.coerce.number().int().positive().max(1000000).default(20000),
  REVIEW_MAX_CONCURRENT_PER_USER: z.coerce.number().int().positive().max(100).default(2),
  REVIEW_MAX_CONCURRENT_GLOBAL: z.coerce.number().int().positive().max(1000).default(20),
  REVIEW_EXECUTION_TIMEOUT_MS: z.coerce.number().int().min(1000).max(900000).default(300000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  GITHUB_APP_ID: z.string().trim().optional()
    .transform((value) => value || undefined),
  GITHUB_APP_PRIVATE_KEY: z.string().optional()
    .transform((value) => value?.replace(/\\r\\n/g, '\n').replace(/\\n/g, '\n').trim() || undefined),
  GITHUB_WEBHOOK_SECRET: z.string().trim().optional()
    .transform((value) => value || undefined),
  GITHUB_WEBHOOK_DELIVERY_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(30),
  GITHUB_WEBHOOK_PROCESSING_LEASE_SECONDS: z.coerce.number().int().min(10).max(3600).default(120),
  GITHUB_APP_SLUG: z.string().trim().optional()
    .transform((value) => value || undefined),
  GITHUB_APP_SETUP_URL: z.string().trim().url().refine((value) => {
    const url = new URL(value);
    return (url.protocol === 'https:' || url.protocol === 'http:')
      && !url.username && !url.password && !url.search && !url.hash;
  }, 'GITHUB_APP_SETUP_URL must be an HTTP(S) URL without credentials, query, or fragment').optional()
    .transform((value) => value?.trim() || undefined),
  GITHUB_APP_CLIENT_ID: z.string().trim().optional()
    .transform((value) => value || undefined),
  GITHUB_APP_CLIENT_SECRET: z.string().trim().optional()
    .transform((value) => value || undefined),
  GITHUB_APP_CALLBACK_URL: z.string().trim().url().refine((value) => {
    const url = new URL(value);
    return (url.protocol === 'https:' || url.protocol === 'http:')
      && !url.username && !url.password && !url.search && !url.hash;
  }, 'GITHUB_APP_CALLBACK_URL must be an HTTP(S) URL without credentials, query, or fragment').optional()
    .transform((value) => value?.trim() || undefined),
  GITHUB_API_BASE_URL: z.string().url().default('https://api.github.com'),
  GITHUB_PR_FILES_MAX_PER_REQUEST: z.coerce.number().int().min(1).max(100).default(100),
  GITHUB_PR_FILE_PATCH_MAX_BYTES: z.coerce.number().int().positive().default(131072),
  GITHUB_PR_TOTAL_PATCH_MAX_BYTES: z.coerce.number().int().positive().default(1048576),
  GITHUB_PR_FILES_RESPONSE_MAX_BYTES: z.coerce.number().int().positive().default(2097152),
  AI_PROVIDER: z.enum(['openai-compatible', 'gemini']).default('gemini'),
  AI_API_KEY: z.string().trim().optional()
    .transform((value) => value || undefined),
  GEMINI_API_KEY: z.string().trim().optional()
    .transform((value) => value || undefined),
  GROQ_API_KEY: z.string().trim().optional()
    .transform((value) => value || undefined),
  GROQ_BASE_URL: z.string().url().default('https://api.groq.com/openai/v1')
    .refine((value) => {
      const url = new URL(value);
      return url.protocol === 'https:'
        && url.hostname === 'api.groq.com'
        && !url.port
        && url.pathname.replace(/\/+$/, '') === '/openai/v1'
        && !url.username && !url.password && !url.search && !url.hash;
    }, 'GROQ_BASE_URL must use the official Groq HTTPS API endpoint'),
  GROQ_MODEL: z.string().trim().min(1).max(100).default('openai/gpt-oss-20b'),
  AI_BASE_URL: z.string().url().default('https://api.openai.com/v1')
    .refine((value) => {
      const url = new URL(value);
      return (url.protocol === 'https:' || url.protocol === 'http:')
        && !url.username && !url.password && !url.search && !url.hash;
    }, 'AI_BASE_URL must be an HTTP(S) URL without credentials, query, or fragment'),
  AI_MODEL: z.string().trim().min(1).max(100).optional(),
  AI_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(30000),
  AI_MAX_RETRIES: z.coerce.number().int().min(0).max(2).default(1),
  AI_ANALYSIS_MAX_INPUT_BYTES: z.coerce.number().int().min(1024).max(1048576).default(131072),
  AI_MAX_OUTPUT_TOKENS: z.coerce.number().int().min(1).max(8192).default(2048),
  AI_MAX_RESPONSE_BYTES: z.coerce.number().int().min(1024).max(1048576).default(262144),
}).superRefine((value, context) => {
  const dnsServers = value.MONGODB_DNS_SERVERS
    .split(',')
    .map((server) => server.trim())
    .filter(Boolean);
  if (dnsServers.some((server) => isIP(server) === 0)) {
    context.addIssue({
      code: 'custom',
      path: ['MONGODB_DNS_SERVERS'],
      message: 'MONGODB_DNS_SERVERS must contain comma-separated IP addresses',
    });
  }

  if (value.GITHUB_PR_FILE_PATCH_MAX_BYTES > value.GITHUB_PR_TOTAL_PATCH_MAX_BYTES) {
    context.addIssue({
      code: 'custom',
      path: ['GITHUB_PR_FILE_PATCH_MAX_BYTES'],
      message: 'Per-file patch limit cannot exceed the total patch limit',
    });
  }

  if (value.NODE_ENV !== 'production') return;

  if (value.CORS_ORIGINS.trim() === '*') {
    context.addIssue({
      code: 'custom',
      path: ['CORS_ORIGINS'],
      message: 'CORS_ORIGINS must list explicit origins in production',
    });
  }
  const allowedOrigins = value.CORS_ORIGINS.split(',').map((origin) => origin.trim());
  if (!allowedOrigins.includes(new URL(value.FRONTEND_URL).origin)) {
    context.addIssue({
      code: 'custom',
      path: ['CORS_ORIGINS'],
      message: 'CORS_ORIGINS must include the FRONTEND_URL origin in production',
    });
  }
  if (new URL(value.FRONTEND_URL).protocol !== 'https:') {
    context.addIssue({
      code: 'custom',
      path: ['FRONTEND_URL'],
      message: 'FRONTEND_URL must use HTTPS in production',
    });
  }
  if (isLoopbackHost(new URL(value.FRONTEND_URL).hostname)) {
    context.addIssue({
      code: 'custom',
      path: ['FRONTEND_URL'],
      message: 'FRONTEND_URL must not use a localhost or loopback host in production',
    });
  }
  if (allowedOrigins.some((origin) => {
    try {
      const url = new URL(origin);
      return url.origin !== origin || url.protocol !== 'https:';
    } catch {
      return true;
    }
  })) {
    context.addIssue({
      code: 'custom',
      path: ['CORS_ORIGINS'],
      message: 'Production CORS_ORIGINS must contain only HTTPS origins without paths',
    });
  }
  if (!value.GITHUB_APP_CLIENT_ID) {
    context.addIssue({
      code: 'custom',
      path: ['GITHUB_APP_CLIENT_ID'],
      message: 'GITHUB_APP_CLIENT_ID is required in production',
    });
  }
  if (!value.GITHUB_APP_CLIENT_SECRET) {
    context.addIssue({
      code: 'custom',
      path: ['GITHUB_APP_CLIENT_SECRET'],
      message: 'GITHUB_APP_CLIENT_SECRET is required in production',
    });
  }
  if (!value.GITHUB_APP_CALLBACK_URL) {
    context.addIssue({
      code: 'custom',
      path: ['GITHUB_APP_CALLBACK_URL'],
      message: 'GITHUB_APP_CALLBACK_URL is required in production',
    });
  } else if (new URL(value.GITHUB_APP_CALLBACK_URL).protocol !== 'https:') {
    context.addIssue({
      code: 'custom',
      path: ['GITHUB_APP_CALLBACK_URL'],
      message: 'GITHUB_APP_CALLBACK_URL must use HTTPS in production',
    });
  } else if (isLoopbackHost(new URL(value.GITHUB_APP_CALLBACK_URL).hostname)) {
    context.addIssue({
      code: 'custom',
      path: ['GITHUB_APP_CALLBACK_URL'],
      message: 'GITHUB_APP_CALLBACK_URL must not use a localhost or loopback host in production',
    });
  }
  if (!value.AUTH_CSRF_SECRET) {
    context.addIssue({
      code: 'custom',
      path: ['AUTH_CSRF_SECRET'],
      message: 'AUTH_CSRF_SECRET is required in production',
    });
  }
  if (!value.GITHUB_APP_ID) {
    context.addIssue({ code: 'custom', path: ['GITHUB_APP_ID'], message: 'GITHUB_APP_ID is required in production' });
  }
  if (!value.GITHUB_APP_SETUP_URL) {
    context.addIssue({ code: 'custom', path: ['GITHUB_APP_SETUP_URL'], message: 'GITHUB_APP_SETUP_URL is required in production' });
  } else if (new URL(value.GITHUB_APP_SETUP_URL).protocol !== 'https:') {
    context.addIssue({ code: 'custom', path: ['GITHUB_APP_SETUP_URL'], message: 'GITHUB_APP_SETUP_URL must use HTTPS in production' });
  } else if (isLoopbackHost(new URL(value.GITHUB_APP_SETUP_URL).hostname)) {
    context.addIssue({
      code: 'custom',
      path: ['GITHUB_APP_SETUP_URL'],
      message: 'GITHUB_APP_SETUP_URL must not use a localhost or loopback host in production',
    });
  } else if (new URL(value.GITHUB_APP_SETUP_URL).pathname !== '/api/v1/github/installations/callback') {
    context.addIssue({ code: 'custom', path: ['GITHUB_APP_SETUP_URL'], message: 'GITHUB_APP_SETUP_URL must use the Patchwork installation callback path' });
  }
  if (!value.GITHUB_APP_SLUG) {
    context.addIssue({ code: 'custom', path: ['GITHUB_APP_SLUG'], message: 'GITHUB_APP_SLUG is required in production' });
  }
  if (!value.GITHUB_APP_PRIVATE_KEY) {
    context.addIssue({ code: 'custom', path: ['GITHUB_APP_PRIVATE_KEY'], message: 'GITHUB_APP_PRIVATE_KEY is required in production' });
  }
  if (!value.GITHUB_WEBHOOK_SECRET) {
    context.addIssue({ code: 'custom', path: ['GITHUB_WEBHOOK_SECRET'], message: 'GITHUB_WEBHOOK_SECRET is required in production' });
  }
}).transform((value) => ({
  ...value,
  AI_MODEL: value.AI_MODEL
    ?? (value.AI_PROVIDER === 'openai-compatible' ? 'gpt-4.1-mini' : 'gemini-3.5-flash-lite'),
}));

export type Environment = z.infer<typeof envSchema>;

function isLoopbackHost(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return normalized === 'localhost'
    || normalized.endsWith('.localhost')
    || normalized === '::1'
    || (isIP(normalized) === 4 && normalized.startsWith('127.'));
}

export function loadEnv(input: NodeJS.ProcessEnv = process.env): Environment {
  const result = envSchema.safeParse(input);

  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${issues}`);
  }

  return result.data;
}
