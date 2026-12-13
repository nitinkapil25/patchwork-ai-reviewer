import assert from 'node:assert/strict';
import test from 'node:test';
import type { LlmCompletion, LlmCompletionRequest, LlmProvider } from './llm-provider';
import { LlmProviderError } from './llm-provider';
import { GeminiWithGroqFallbackProvider } from './fallback-provider';
import type { DestinationStream } from 'pino';
import { createLogger } from '../utils/logger';

const request: LlmCompletionRequest = {
  agentId: 'security-analysis',
  systemPrompt: 'system',
  userPrompt: 'input',
  model: 'gemini-model',
  maxOutputTokens: 100,
};

class MockProvider implements LlmProvider {
  readonly calls: LlmCompletionRequest[] = [];

  constructor(
    readonly providerId: string,
    private readonly result: LlmCompletion | LlmProviderError,
  ) {}

  async complete(input: LlmCompletionRequest): Promise<LlmCompletion> {
    this.calls.push(input);
    if (this.result instanceof LlmProviderError) throw this.result;
    return this.result;
  }
}

test('Gemini-to-Groq provider fallback', async (t) => {
  for (const [failureCode, attempts] of [
    ['AI_PROVIDER_RATE_LIMITED', 3],
    ['AI_PROVIDER_TIMEOUT', 2],
    ['AI_PROVIDER_UNAVAILABLE', 3],
  ] as const) {
    await t.test(`falls back after exhausted ${failureCode} retries`, async () => {
      const primary = new MockProvider(
        'gemini',
        new LlmProviderError(failureCode, attempts, 'gemini'),
      );
      const fallback = new MockProvider('groq', {
        content: '{"findings":[]}',
        attempts: 2,
      });
      const provider = new GeminiWithGroqFallbackProvider(primary, fallback);

      const result = await provider.complete(request);

      assert.equal(primary.calls.length, 1);
      assert.equal(fallback.calls.length, 1);
      assert.equal(result.providerId, 'groq');
      assert.equal(result.attempts, attempts + 2);
      assert.equal(result.content, '{"findings":[]}');
      assert.equal(fallback.calls[0]?.agentId, 'security-analysis');
    });
  }

  await t.test('does not fallback for rejected credentials, malformed responses, or configuration errors', async () => {
    for (const code of [
      'AI_PROVIDER_REJECTED',
      'AI_PROVIDER_INVALID_RESPONSE',
      'AI_PROVIDER_NOT_CONFIGURED',
    ] as const) {
      const primary = new MockProvider('gemini', new LlmProviderError(code, 1, 'gemini'));
      const fallback = new MockProvider('groq', {
        content: '{}',
        attempts: 1,
      });
      const provider = new GeminiWithGroqFallbackProvider(primary, fallback);

      await assert.rejects(
        () => provider.complete(request),
        (error: unknown) => error instanceof LlmProviderError && error.code === code,
      );
      assert.equal(fallback.calls.length, 0);
    }
  });

  await t.test('reports Groq rate limits as a provider failure with combined attempts', async () => {
    const primary = new MockProvider(
      'gemini',
      new LlmProviderError('AI_PROVIDER_UNAVAILABLE', 2, 'gemini'),
    );
    const fallback = new MockProvider(
      'groq',
      new LlmProviderError('AI_PROVIDER_RATE_LIMITED', 3, 'groq'),
    );
    const provider = new GeminiWithGroqFallbackProvider(primary, fallback);

    await assert.rejects(
      () => provider.complete(request),
      (error: unknown) => error instanceof LlmProviderError
        && error.code === 'AI_PROVIDER_RATE_LIMITED'
        && error.providerId === 'groq'
        && error.attempts === 5,
    );
  });

  await t.test('logs the provider and agent that completed a fallback request', async () => {
    const primary = new MockProvider(
      'gemini',
      new LlmProviderError('AI_PROVIDER_TIMEOUT', 2, 'gemini'),
    );
    const fallback = new MockProvider('groq', {
      content: '{"findings":[]}',
      attempts: 1,
    });
    const output: string[] = [];
    const destination: DestinationStream = {
      write: (chunk) => output.push(chunk),
    };
    const logger = createLogger('info', destination);
    const provider = new GeminiWithGroqFallbackProvider(
      primary,
      fallback,
      logger,
    );

    await provider.complete(request);
    logger.flush();

    const logEntries = output.map((line) => JSON.parse(line) as {
      provider?: string;
      agentId?: string;
    });
    assert.ok(logEntries.some((entry) => entry.provider === 'groq'
      && entry.agentId === 'security-analysis'));
  });
});
