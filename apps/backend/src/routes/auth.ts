import { Router, type RequestHandler } from 'express';
import type { Environment } from '../config';
import { AuthService } from '../auth/auth-service';
import { createAuthenticationMiddleware } from '../auth/auth-middleware';
import {
  clearOAuthStateCookie,
  clearSessionCookie,
  getCookie,
  OAUTH_STATE_COOKIE_NAME,
  SESSION_COOKIE_NAME,
  setOAuthStateCookie,
  setSessionCookie,
} from '../auth/cookies';
import { AppError } from '../utils/errors';

interface AuthRouterOptions {
  env: Environment;
  authService: AuthService;
  rateLimit?: RequestHandler;
  userRateLimit?: RequestHandler;
}

export function createAuthRouter(options: AuthRouterOptions): Router {
  const router = Router();
  const ipRateLimit: RequestHandler = options.rateLimit ?? ((_request, _response, next) => next());
  const userRateLimit: RequestHandler = options.userRateLimit ?? ((_request, _response, next) => next());
  const requireAuthentication = createAuthenticationMiddleware(options.authService, options.env);

  router.get('/github', ipRateLimit, async (_request, response, next) => {
    try {
      const authorization = await options.authService.createAuthorizationUrl();
      setOAuthStateCookie(response, authorization.state, options.env);
      response.redirect(302, authorization.url);
    } catch (error) {
      if (error instanceof AppError) {
        response.redirect(302, frontendErrorUrl(options.env.FRONTEND_URL, error.code));
        return;
      }
      next(error);
    }
  });

  router.get('/github/callback', ipRateLimit, async (request, response, next) => {
    const stateCookie = getCookie(request, OAUTH_STATE_COOKIE_NAME);
    try {
      const session = await options.authService.completeAuthorization({
        code: getSingleQueryValue(request.query.code),
        state: getSingleQueryValue(request.query.state),
        stateCookie,
        providerError: getSingleQueryValue(request.query.error),
      });
      clearOAuthStateCookie(response, options.env);
      setSessionCookie(
        response,
        session.sessionToken,
        options.env,
        options.env.AUTH_SESSION_TTL_SECONDS,
      );
      response.redirect(302, frontendWorkspaceUrl(options.env.FRONTEND_URL));
    } catch (error) {
      clearOAuthStateCookie(response, options.env);
      if (error instanceof AppError) {
        response.redirect(302, frontendErrorUrl(options.env.FRONTEND_URL, error.code));
        return;
      }
      next(error);
    }
  });

  router.get('/me', ipRateLimit, requireAuthentication, userRateLimit, async (request, response, next) => {
    const session = request.authenticatedSession;
    const sessionToken = getCookie(request, SESSION_COOKIE_NAME);
    if (!session || !sessionToken) {
      next(new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required'));
      return;
    }

    try {
      const csrfToken = options.authService.createCsrfToken(sessionToken);
      if (!csrfToken) {
        next(new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required'));
        return;
      }

      response.json({
        success: true,
        data: {
          user: session.user,
          csrfToken,
        },
      });
    } catch (error) {
      next(error);
    }
  });

  router.post('/logout', ipRateLimit, requireAuthentication, userRateLimit, logoutHandler(options));

  return router;
}

function logoutHandler(options: AuthRouterOptions): RequestHandler {
  return async (request, response, next) => {
    try {
      if (!request.authenticatedSession) {
        next(new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required'));
        return;
      }
      const csrfToken = request.get('x-csrf-token');
      const sessionToken = getCookie(request, SESSION_COOKIE_NAME);
      if (!csrfToken || !sessionToken) {
        next(new AppError(403, 'CSRF_VALIDATION_FAILED', 'The request could not be validated'));
        return;
      }

      if (sessionToken) await options.authService.invalidateSession(sessionToken);
      clearSessionCookie(response, options.env);
      response.json({ success: true, data: { loggedOut: true } });
    } catch (error) {
      next(error);
    }
  };
}

function getSingleQueryValue(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function frontendErrorUrl(frontendUrl: string, code: string): string {
  const allowedCodes: Record<string, string> = {
    OAUTH_STATE_INVALID: 'state',
    GITHUB_AUTHORIZATION_DENIED: 'denied',
    GITHUB_AUTH_FAILED: 'failed',
    GITHUB_AUTH_NOT_CONFIGURED: 'unavailable',
  };
  const url = new URL(frontendUrl);
  url.searchParams.set('auth_error', allowedCodes[code] ?? 'failed');
  return url.toString();
}

function frontendWorkspaceUrl(frontendUrl: string): string {
  const url = new URL(frontendUrl);
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/app`;
  return url.toString();
}
