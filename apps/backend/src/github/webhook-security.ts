import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';

export function verifyGitHubWebhookSignature(
  rawBody: Buffer,
  signature: string | undefined,
  secret: string,
): boolean {
  if (!signature || !/^sha256=[a-f0-9]{64}$/i.test(signature)) return false;

  const received = Buffer.from(signature.slice('sha256='.length), 'hex');
  if (received.length !== 32) return false;

  const expected = createHmac('sha256', secret).update(rawBody).digest();
  return timingSafeEqual(received, expected);
}

export function getRawBody(request: Request): Buffer {
  if (Buffer.isBuffer(request.body)) return request.body;
  throw new Error('Webhook request body was not available as raw bytes');
}
