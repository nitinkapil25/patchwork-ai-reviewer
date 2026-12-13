import assert from 'node:assert/strict';
import test from 'node:test';
import type { DestinationStream } from 'pino';
import { createLogger } from './logger';

test('createLogger redacts cookies, OAuth callback URLs, and review-history capabilities', () => {
  const output: string[] = [];
  const destination: DestinationStream = {
    write: (chunk) => output.push(chunk),
  };
  const logger = createLogger('info', destination);
  const historyCapability = 'history-capability-must-not-be-logged';
  const sessionId = 'opaque-session-id-must-not-be-logged';
  const callbackState = 'one-time-install-state-must-not-be-logged';

  logger.info({
    req: { url: `/github/installations/callback?state=${callbackState}`, headers: {
      'x-review-history-capability': historyCapability,
      cookie: `patchwork_session=${sessionId}`,
    } },
    body: { references: [{ capability: historyCapability }] },
    res: { headers: {
      'x-review-history-capability': historyCapability,
      'set-cookie': `patchwork_session=${sessionId}`,
    } },
  }, 'review history request');
  logger.flush();

  const serializedLog = output.join('');
  assert.equal(serializedLog.includes(historyCapability), false);
  assert.equal(serializedLog.includes(sessionId), false);
  assert.equal(serializedLog.includes(callbackState), false);
  assert.equal(serializedLog.match(/\[REDACTED\]/g)?.length, 6);
});
