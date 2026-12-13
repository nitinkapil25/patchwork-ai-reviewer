import type { ErrorRequestHandler } from 'express';
import type { Logger } from 'pino';
import { AppError } from '../utils/errors';

export function createErrorHandler(logger: Logger, isProduction: boolean): ErrorRequestHandler {
  return (error, _request, response, _next) => {
    const appError = error instanceof AppError
      ? error
      : new AppError(500, 'INTERNAL_SERVER_ERROR', 'An unexpected error occurred');

    if (appError.statusCode >= 500) {
      logger.error({ err: error, code: appError.code }, 'Unhandled request error');
    } else {
      logger.warn({ err: error, code: appError.code }, 'Request rejected');
    }

    response.status(appError.statusCode).json({
      success: false,
      error: {
        code: appError.code,
        message: appError.statusCode >= 500 && isProduction
          ? 'An unexpected error occurred'
          : appError.message,
        ...(appError.details !== undefined ? { details: appError.details } : {}),
      },
    });
  };
}
