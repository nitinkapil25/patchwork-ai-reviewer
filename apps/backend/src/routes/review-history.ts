import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import {
  HISTORY_CAPABILITY_PATTERN,
  MAX_REVIEW_HISTORY_BATCH_SIZE,
  ReviewHistoryService,
} from '../review-history/review-history-service';
import { validate } from '../middleware/validate';
import { getAuthenticatedUserId } from '../auth/auth-middleware';

export const REVIEW_HISTORY_CAPABILITY_HEADER = 'x-review-history-capability';

const reviewIdParamsSchema = z.object({
  reviewId: z.string().uuid(),
});

const historySummaryRequestSchema = z.object({
  references: z.array(z.object({
    reviewId: z.string().uuid(),
    capability: z.string().regex(HISTORY_CAPABILITY_PATTERN),
  }).strict()).max(MAX_REVIEW_HISTORY_BATCH_SIZE),
}).strict();

export function createReviewHistoryRouter(service: ReviewHistoryService): Router {
  const router = Router();

  router.post(
    '/summaries',
    validate({ body: historySummaryRequestSchema }),
    async (request, response, next) => {
      try {
        const summaries = await service.lookupSummaries(
          getAuthenticatedUserId(request),
          request.body.references,
        );
        response.json({ success: true, data: summaries });
      } catch (error) {
        next(error);
      }
    },
  );

  const getReview: RequestHandler = async (request, response, next) => {
    try {
      const record = await service.get(
        getAuthenticatedUserId(request),
        String(request.params.reviewId),
        request.get(REVIEW_HISTORY_CAPABILITY_HEADER),
      );
      response.json({ success: true, data: record });
    } catch (error) {
      next(error);
    }
  };

  const deleteReview: RequestHandler = async (request, response, next) => {
    try {
      await service.delete(
        getAuthenticatedUserId(request),
        String(request.params.reviewId),
        request.get(REVIEW_HISTORY_CAPABILITY_HEADER),
      );
      response.json({ success: true, data: { deleted: true } });
    } catch (error) {
      next(error);
    }
  };

  router.get('/:reviewId', validate({ params: reviewIdParamsSchema }), getReview);
  router.delete('/:reviewId', validate({ params: reviewIdParamsSchema }), deleteReview);

  return router;
}
