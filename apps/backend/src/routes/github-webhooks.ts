import { Router } from 'express';
import type { Logger } from 'pino';
import type { Environment } from '../config';
import { verifyGitHubWebhookSignature, getRawBody } from '../github/webhook-security';
import { WebhookService, type WebhookDeliveryInput } from '../github/webhook-service';
import { installationRepositoriesWebhookSchema, installationWebhookSchema } from '../github/webhook-validation';
import { AppError } from '../utils/errors';

interface WebhookRouterOptions {
  env: Environment;
  logger: Logger;
  webhookService: WebhookService;
}

export function createGitHubWebhookRouter(options: WebhookRouterOptions) {
  const router = Router();

  router.post('/', async (request, response, next) => {
    if (!options.env.GITHUB_WEBHOOK_SECRET) {
      next(new AppError(503, 'GITHUB_NOT_CONFIGURED', 'GitHub webhook secret is not configured'));
      return;
    }

    let rawBody: Buffer;
    try {
      rawBody = getRawBody(request);
    } catch {
      next(new AppError(400, 'MALFORMED_REQUEST', 'Webhook body must be raw JSON'));
      return;
    }

    // Authenticate the exact raw bytes before parsing or touching delivery state.
    const signature = getHeaderValue(request.headers['x-hub-signature-256']);
    if (!verifyGitHubWebhookSignature(rawBody, signature, options.env.GITHUB_WEBHOOK_SECRET)) {
      next(new AppError(401, 'INVALID_WEBHOOK_SIGNATURE', 'Invalid GitHub webhook signature'));
      return;
    }

    let payload: unknown;
    try {
      payload = JSON.parse(rawBody.toString('utf8'));
    } catch {
      next(new AppError(400, 'MALFORMED_REQUEST', 'Webhook body is not valid JSON'));
      return;
    }

    const event = getHeaderValue(request.headers['x-github-event']);
    const deliveryId = getHeaderValue(request.headers['x-github-delivery']);
    if (!event || event.length > 100 || !deliveryId || deliveryId.trim().length === 0 || deliveryId.length > 128) {
      next(new AppError(400, 'MALFORMED_REQUEST', 'Valid GitHub event and delivery headers are required'));
      return;
    }

    const payloadObject = isRecord(payload) ? payload : null;
    const action = payloadObject && typeof payloadObject.action === 'string'
      ? payloadObject.action.slice(0, 100)
      : undefined;
    const installationId = payloadObject
      && isRecord(payloadObject.installation)
      && typeof payloadObject.installation.id === 'number'
      ? payloadObject.installation.id
      : undefined;
    const deliveryInput: WebhookDeliveryInput = {
      deliveryId: deliveryId.trim(),
      event,
      action,
      installationId,
    };

    let claim;
    try {
      claim = await options.webhookService.claimDelivery(deliveryInput);
    } catch (error) {
      options.logger.error({ deliveryId: deliveryInput.deliveryId, event, err: error }, 'Could not claim GitHub webhook delivery');
      next(new AppError(503, 'WEBHOOK_DELIVERY_UNAVAILABLE', 'Webhook delivery could not be recorded'));
      return;
    }

    if (!claim.claimed) {
      if (claim.status === 'processed' || claim.status === 'ignored') {
        options.logger.info({ deliveryId: deliveryInput.deliveryId, event, status: claim.status }, 'Duplicate GitHub webhook delivery acknowledged');
        response.status(200).json({ received: true, duplicate: true, status: claim.status });
        return;
      }
      if (claim.status === 'failed' && !claim.retryable) {
        response.status(400).json({
          received: false,
          duplicate: true,
          error: { code: 'WEBHOOK_DELIVERY_FAILED', message: 'This delivery failed validation and cannot be processed' },
        });
        return;
      }
      response.setHeader('Retry-After', '2');
      response.status(503).json({
        received: false,
        duplicate: true,
        error: { code: 'WEBHOOK_DELIVERY_IN_PROGRESS', message: 'This delivery is already being processed; retry it shortly' },
      });
      return;
    }

    options.logger.info({
      deliveryId: deliveryInput.deliveryId,
      event,
      action,
      installationId,
      attempt: claim.attempt,
    }, 'Processing GitHub webhook delivery');

    try {
      let terminalStatus: 'processed' | 'ignored';
      if (event === 'ping' || (event !== 'installation' && event !== 'installation_repositories')) {
        terminalStatus = 'ignored';
      } else if (event === 'installation_repositories') {
        const parsed = installationRepositoriesWebhookSchema.safeParse(payload);
        if (!parsed.success) {
          await options.webhookService.finishDelivery(deliveryInput.deliveryId, claim.token, 'failed', {
            errorCode: 'MALFORMED_WEBHOOK_PAYLOAD',
            retryable: false,
          });
          options.logger.warn({ deliveryId: deliveryInput.deliveryId, event, attempt: claim.attempt }, 'Rejected malformed GitHub webhook payload');
          response.status(400).json({
            received: false,
            error: { code: 'MALFORMED_REQUEST', message: 'Malformed installation repository webhook payload' },
          });
          return;
        }
        terminalStatus = await options.webhookService.processRepositoryEvent(parsed.data);
      } else {
        const parsed = installationWebhookSchema.safeParse(payload);
        if (!parsed.success) {
          await options.webhookService.finishDelivery(deliveryInput.deliveryId, claim.token, 'failed', {
            errorCode: 'MALFORMED_WEBHOOK_PAYLOAD',
            retryable: false,
          });
          options.logger.warn({ deliveryId: deliveryInput.deliveryId, event, attempt: claim.attempt }, 'Rejected malformed GitHub webhook payload');
          response.status(400).json({
            received: false,
            error: { code: 'MALFORMED_REQUEST', message: 'Malformed installation webhook payload' },
          });
          return;
        }
        terminalStatus = await options.webhookService.processInstallationEvent(parsed.data);
      }

      await options.webhookService.finishDelivery(deliveryInput.deliveryId, claim.token, terminalStatus);
      options.logger.info({ deliveryId: deliveryInput.deliveryId, event, action, installationId, status: terminalStatus, attempt: claim.attempt }, 'GitHub webhook delivery completed');
      response.status(200).json({ received: true, duplicate: false, status: terminalStatus });
    } catch (error) {
      try {
        await options.webhookService.finishDelivery(deliveryInput.deliveryId, claim.token, 'failed', {
          errorCode: 'WEBHOOK_PROCESSING_FAILED',
          retryable: true,
        });
      } catch (transitionError) {
        options.logger.error({ deliveryId: deliveryInput.deliveryId, event, attempt: claim.attempt, err: transitionError }, 'Could not persist failed GitHub webhook state; lease expiry will allow recovery');
      }
      options.logger.warn({ deliveryId: deliveryInput.deliveryId, event, action, installationId, attempt: claim.attempt, err: error }, 'GitHub webhook processing failed; delivery remains retryable');
      next(new AppError(503, 'WEBHOOK_PROCESSING_FAILED', 'GitHub webhook processing failed and can be retried'));
    }
  });

  return router;
}

function getHeaderValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
