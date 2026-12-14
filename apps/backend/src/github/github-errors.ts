import { AppError } from '../utils/errors';

export function mapGitHubApiError(error: unknown, operation: string, stage?: string): AppError {
  const status = getStatus(error);
  const headers = getHeaders(error);
  const diagnostics = getSafeDiagnostics(error, status, stage);

  if (status === 401) {
    return new AppError(502, 'GITHUB_AUTH_ERROR', 'GitHub authentication failed', diagnostics);
  }

  if (status === 403 && headers['x-ratelimit-remaining'] === '0') {
    const retryAfter = headers['retry-after'];
    return new AppError(
      429,
      'GITHUB_RATE_LIMITED',
      'GitHub API rate limit exceeded',
      { ...diagnostics, ...(retryAfter ? { retryAfter } : {}) },
    );
  }

  if (status === 403) {
    return new AppError(502, 'GITHUB_PERMISSION_ERROR', 'The GitHub App lacks required permissions', diagnostics);
  }
  if (status === 404) {
    return new AppError(404, 'GITHUB_RESOURCE_NOT_FOUND', 'GitHub resource is unavailable or inaccessible', diagnostics);
  }
  if (status === 410) {
    return new AppError(404, 'GITHUB_RESOURCE_NOT_FOUND', 'GitHub resource no longer exists', diagnostics);
  }
  if (status === 422) {
    return new AppError(502, 'GITHUB_API_VALIDATION_ERROR', 'GitHub rejected the API request', diagnostics);
  }
  if (status === 429) {
    return new AppError(429, 'GITHUB_RATE_LIMITED', 'GitHub API rate limit exceeded', diagnostics);
  }

  if (operation === 'repository') {
    return new AppError(502, 'GITHUB_API_UNAVAILABLE', 'Unable to retrieve GitHub repository data', diagnostics);
  }
  return new AppError(502, 'GITHUB_API_UNAVAILABLE', 'Unable to communicate with GitHub', diagnostics);
}

function getSafeDiagnostics(
  error: unknown,
  status: number | undefined,
  stage: string | undefined,
): { upstreamStatus?: number; upstreamMessage?: string; upstreamCode?: string; stage?: string } {
  const message = getMessage(error);
  const code = getCode(error);
  return {
    ...(status === undefined ? {} : { upstreamStatus: status }),
    ...(message ? { upstreamMessage: sanitizeMessage(message) } : {}),
    ...(code ? { upstreamCode: code } : {}),
    ...(stage ? { stage } : {}),
  };
}

function getMessage(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  if ('response' in error) {
    const data = (error as { response?: { data?: unknown } }).response?.data;
    if (typeof data === 'object' && data !== null && 'message' in data
      && typeof data.message === 'string') return data.message;
  }
  // Only expose GitHub's structured API response message. The local Error
  // message may contain request internals or arbitrary transport details.
  return undefined;
}

function getCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)
    || typeof error.code !== 'string' || !/^[A-Z0-9_]{1,64}$/.test(error.code)) return undefined;
  return error.code;
}

function sanitizeMessage(message: string): string {
  return message.slice(0, 200)
    .replace(/\bBearer\s+\S+/gi, 'Bearer [REDACTED]')
    .replace(/\b(gh[pousr]_[A-Za-z0-9_]{8,}|github_pat_[A-Za-z0-9_]{8,})\b/g, '[REDACTED]')
    .replace(/\b[A-Za-z0-9_-]{32,}\b/g, '[REDACTED]')
    .replace(/(access_token|client_secret|token)=([^\s&]+)/gi, '$1=[REDACTED]');
}

function getStatus(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  if ('status' in error && typeof error.status === 'number') return error.status;
  return undefined;
}

function getHeaders(error: unknown): Record<string, string | undefined> {
  if (typeof error !== 'object' || error === null || !('response' in error)) return {};
  const response = error.response;
  if (typeof response !== 'object' || response === null || !('headers' in response)) return {};
  const headers = response.headers;
  if (typeof headers !== 'object' || headers === null) return {};

  return headers as Record<string, string | undefined>;
}
