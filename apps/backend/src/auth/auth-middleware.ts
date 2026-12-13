import type { Request, RequestHandler } from 'express';
import type { Environment } from '../config';
import { AppError } from '../utils/errors';
import type { AuthService } from './auth-service';
import { getCookie, SESSION_COOKIE_NAME } from './cookies';

export function getAuthenticatedGithubUserId(request: Request): number {
  const githubUserId = request.authenticatedSession?.user.githubUserId;
  if (typeof githubUserId !== 'number'
    || !Number.isSafeInteger(githubUserId)
    || githubUserId <= 0) {
    throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required');
  }
  return githubUserId;
}

export function getAuthenticatedUserId(request: Request): string {
  const userId = request.authenticatedSession?.user.id;
  if (typeof userId !== 'string' || userId.length === 0 || userId.length > 128) {
    throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required');
  }
  return userId;
}

export function getAuthenticatedGithubIdentity(request: Request): { userId: string; githubUserId: number } {
  return {
    userId: getAuthenticatedUserId(request),
    githubUserId: getAuthenticatedGithubUserId(request),
  };
}

export function createAuthenticationMiddleware(
  authService: AuthService,
  env?: Environment,
): RequestHandler {
  return async (request, response, next) => {
    try {
      const session = await authService.authenticate(
        getCookie(request, SESSION_COOKIE_NAME),
      );
      if (!session) {
        response.status(401).json({
          success: false,
          error: {
            code: 'AUTHENTICATION_REQUIRED',
            message: 'Authentication is required',
          },
        });
        return;
      }

      request.authenticatedSession = session;
      if (env && !['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
        const sessionToken = getCookie(request, SESSION_COOKIE_NAME);
        const origin = request.get('origin');
        const allowedOrigins = env.CORS_ORIGINS.split(',').map((item) => item.trim());
        if (!origin
          || allowedOrigins.includes('*')
          || !allowedOrigins.includes(origin)
          || !authService.verifyCsrfToken(request.get('x-csrf-token'), sessionToken)) {
          next(new AppError(403, 'CSRF_VALIDATION_FAILED', 'The request could not be validated'));
          return;
        }
      }
      next();
    } catch (error) {
      next(error);
    }
  };
}
