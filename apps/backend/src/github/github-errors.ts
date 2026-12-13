import { AppError } from '../utils/errors';

export function mapGitHubApiError(error: unknown, operation: string): AppError {
  const status = getStatus(error);
  const headers = getHeaders(error);

  if (status === 401) {
    return new AppError(502, 'GITHUB_AUTH_ERROR', 'GitHub authentication failed');
  }

  if (status === 403 && headers['x-ratelimit-remaining'] === '0') {
    const retryAfter = headers['retry-after'];
    return new AppError(
      429,
      'GITHUB_RATE_LIMITED',
      'GitHub API rate limit exceeded',
      retryAfter ? { retryAfter } : undefined,
    );
  }

  if (status === 403) {
    return new AppError(502, 'GITHUB_PERMISSION_ERROR', 'The GitHub App lacks required permissions');
  }
  if (status === 404) {
    return new AppError(404, 'GITHUB_RESOURCE_NOT_FOUND', 'GitHub resource is unavailable or inaccessible');
  }
  if (status === 410) {
    return new AppError(404, 'GITHUB_RESOURCE_NOT_FOUND', 'GitHub resource no longer exists');
  }
  if (status === 422) {
    return new AppError(502, 'GITHUB_API_VALIDATION_ERROR', 'GitHub rejected the API request');
  }
  if (status === 429) {
    return new AppError(429, 'GITHUB_RATE_LIMITED', 'GitHub API rate limit exceeded');
  }

  if (operation === 'repository') {
    return new AppError(502, 'GITHUB_API_UNAVAILABLE', 'Unable to retrieve GitHub repository data');
  }
  return new AppError(502, 'GITHUB_API_UNAVAILABLE', 'Unable to communicate with GitHub');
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
