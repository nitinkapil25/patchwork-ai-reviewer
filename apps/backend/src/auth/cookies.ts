import type { Request, Response } from 'express';
import type { Environment } from '../config';

export const SESSION_COOKIE_NAME = 'patchwork_session';
export const OAUTH_STATE_COOKIE_NAME = 'patchwork_oauth_state';
export const OAUTH_CALLBACK_PATH = '/api/v1/auth/github/callback';

export function getCookie(request: Request, name: string): string | undefined {
  return getCookieFromHeader(request.headers.cookie, name);
}

export function getCookieFromHeader(
  header: string | undefined,
  name: string,
): string | undefined {
  if (!header) return undefined;

  const matches = header.split(';').flatMap((part) => {
    const separator = part.indexOf('=');
    if (separator < 0 || part.slice(0, separator).trim() !== name) return [];
    try {
      return [decodeURIComponent(part.slice(separator + 1).trim())];
    } catch {
      return [];
    }
  });
  return matches.length === 1 ? matches[0] : undefined;
}

export function setSessionCookie(
  response: Response,
  token: string,
  env: Environment,
  maxAgeSeconds: number,
): void {
  appendCookie(response, SESSION_COOKIE_NAME, token, env, {
    maxAgeSeconds,
    path: '/',
  });
}

export function clearSessionCookie(response: Response, env: Environment): void {
  appendCookie(response, SESSION_COOKIE_NAME, '', env, {
    maxAgeSeconds: 0,
    path: '/',
  });
}

export function setOAuthStateCookie(
  response: Response,
  state: string,
  env: Environment,
): void {
  appendCookie(response, OAUTH_STATE_COOKIE_NAME, state, env, {
    maxAgeSeconds: env.AUTH_OAUTH_STATE_TTL_SECONDS,
    path: OAUTH_CALLBACK_PATH,
  });
}

export function clearOAuthStateCookie(response: Response, env: Environment): void {
  appendCookie(response, OAUTH_STATE_COOKIE_NAME, '', env, {
    maxAgeSeconds: 0,
    path: OAUTH_CALLBACK_PATH,
  });
}

function appendCookie(
  response: Response,
  name: string,
  value: string,
  env: Environment,
  options: { maxAgeSeconds: number; path: string },
): void {
  const secure = env.NODE_ENV === 'production' ? '; Secure' : '';
  // The UI and API are deployed on separate origins. Production browsers need
  // SameSite=None for credentialed cross-origin fetches; Secure is mandatory
  // with None. Keep the cookie host-only so its scope stays on the API host.
  const sameSite = env.NODE_ENV === 'production' ? 'None' : 'Lax';
  const encodedValue = encodeURIComponent(value);
  const expires = options.maxAgeSeconds === 0
    ? '; Expires=Thu, 01 Jan 1970 00:00:00 GMT'
    : `; Expires=${new Date(Date.now() + options.maxAgeSeconds * 1000).toUTCString()}`;
  response.append(
    'Set-Cookie',
    `${name}=${encodedValue}; Path=${options.path}; Max-Age=${options.maxAgeSeconds}${expires}; HttpOnly; SameSite=${sameSite}${secure}`,
  );
}
