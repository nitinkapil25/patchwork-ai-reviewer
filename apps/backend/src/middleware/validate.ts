import type { NextFunction, Request, Response } from 'express';
import type { ZodType } from 'zod';
import { AppError } from '../utils/errors';

interface ValidationSchemas {
  body?: ZodType;
  query?: ZodType;
  params?: ZodType;
}

export function validate(schemas: ValidationSchemas) {
  return (request: Request, _response: Response, next: NextFunction) => {
    const issues: Array<{ field: string; message: string }> = [];

    if (schemas.params) {
      const result = schemas.params.safeParse(request.params);
      if (!result.success) {
        issues.push(...result.error.issues.map((issue) => ({
          field: `params.${issue.path.join('.')}`,
          message: issue.message,
        })));
      }
    }

    if (schemas.query) {
      const result = schemas.query.safeParse(request.query);
      if (!result.success) {
        issues.push(...result.error.issues.map((issue) => ({
          field: `query.${issue.path.join('.')}`,
          message: issue.message,
        })));
      }
    }

    if (schemas.body) {
      const result = schemas.body.safeParse(request.body);
      if (!result.success) {
        issues.push(...result.error.issues.map((issue) => ({
          field: `body.${issue.path.join('.')}`,
          message: issue.message,
        })));
      } else {
        request.body = result.data;
      }
    }

    if (issues.length > 0) {
      next(new AppError(400, 'VALIDATION_ERROR', 'Request validation failed', issues));
      return;
    }

    next();
  };
}
