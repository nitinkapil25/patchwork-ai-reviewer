import assert from 'node:assert/strict';
import test from 'node:test';
import { loadEnv } from '../config';
import { LlmProviderError } from './llm-provider';
import { OpenAiCompatibleProvider } from './openai-compatible-provider';

function providerEnv(overrides: NodeJS.ProcessEnv = {}) {
  return loadEnv({
    NODE_ENV: 'test',
    MONGODB_URI: 'mongodb://127.0.0.1:27017/test',
    AI_API_KEY: 'test-provider-secret',
    ...overrides,
  });
}

function completionResponse(content: string): Response {
  return new Response(JSON.stringify({
    choices: [{ message: { content } }],
  }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

const request = {
  systemPrompt: 'system rules',
  userPrompt: 'bounded input',
  model: 'test-model',
  maxOutputTokens: 100,
};

test('OpenAI-compatible provider', async (t) => {
  await t.test('sends authenticated structured requests and returns only completion data', async () => {
    let requestUrl = '';
    let requestInit: RequestInit | undefined;
    const fetchMock: typeof fetch = async (input, init) => {
      requestUrl = String(input);
      requestInit = init;
      return completionResponse('{"findings":[]}');
    };
    const provider = new OpenAiCompatibleProvider(providerEnv(), fetchMock);

    const result = await provider.complete(request);

    assert.equal(requestUrl, 'https://api.openai.com/v1/chat/completions');
    assert.equal(new Headers(requestInit?.headers).get('authorization'), 'Bearer test-provider-secret');
    assert.equal(result.content, '{"findings":[]}');
    assert.equal(result.attempts, 1);
    assert.equal(JSON.stringify(result).includes('test-provider-secret'), false);
  });

  await t.test('fails clearly when an API key is not configured', async () => {
    const provider = new OpenAiCompatibleProvider(providerEnv({ AI_API_KEY: '' }));

    await assert.rejects(
      () => provider.complete(request),
      (error: unknown) => error instanceof LlmProviderError
        && error.code === 'AI_PROVIDER_NOT_CONFIGURED',
    );
  });

  await t.test('retries a transient rate limit within the configured bound', async () => {
    let calls = 0;
    const delays: number[] = [];
    const fetchMock: typeof fetch = async () => {
      calls += 1;
      return calls === 1
        ? new Response('', { status: 429, headers: { 'retry-after': '0' } })
        : completionResponse('{"findings":[]}');
    };
    const provider = new OpenAiCompatibleProvider(
      providerEnv(),
      fetchMock,
      async (milliseconds) => { delays.push(milliseconds); },
    );

    const result = await provider.complete(request);

    assert.equal(result.attempts, 2);
    assert.equal(calls, 2);
    assert.deepEqual(delays, [0]);
  });

  await t.test('does not retry or expose provider error bodies for rejected credentials', async () => {
    let calls = 0;
    const fetchMock: typeof fetch = async () => {
      calls += 1;
      return new Response('test-provider-secret diagnostic', { status: 401 });
    };
    const provider = new OpenAiCompatibleProvider(providerEnv(), fetchMock);

    await assert.rejects(
      () => provider.complete(request),
      (error: unknown) => error instanceof LlmProviderError
        && error.code === 'AI_PROVIDER_REJECTED'
        && !error.message.includes('test-provider-secret'),
    );
    assert.equal(calls, 1);
  });

  await t.test('maps exhausted network failures to a safe provider error', async () => {
    const provider = new OpenAiCompatibleProvider(
      providerEnv(),
      async () => { throw new Error('test-provider-secret diagnostic'); },
      async () => undefined,
    );

    await assert.rejects(
      () => provider.complete(request),
      (error: unknown) => error instanceof LlmProviderError
        && error.code === 'AI_PROVIDER_UNAVAILABLE'
        && error.attempts === 2
        && !error.message.includes('test-provider-secret'),
    );
  });

  await t.test('classifies a request timeout without leaking the underlying error', async () => {
    const provider = new OpenAiCompatibleProvider(
      providerEnv({ AI_TIMEOUT_MS: '1000', AI_MAX_RETRIES: '0' }),
      async (_input, init) => new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new Error('test-provider-secret diagnostic'));
        }, { once: true });
      }),
    );

    await assert.rejects(
      () => provider.complete(request),
      (error: unknown) => error instanceof LlmProviderError
        && error.code === 'AI_PROVIDER_TIMEOUT'
        && error.attempts === 1
        && !error.message.includes('test-provider-secret'),
    );
  });

  await t.test('aborts an active provider request when the review deadline expires without retrying', async () => {
    const controller = new AbortController();
    let calls = 0;
    const provider = new OpenAiCompatibleProvider(
      providerEnv(),
      async (_input, init) => {
        calls += 1;
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        });
      },
    );
    const completion = provider.complete({ ...request, signal: controller.signal });
    controller.abort();

    await assert.rejects(
      () => completion,
      (error: unknown) => error instanceof LlmProviderError && error.code === 'AI_PROVIDER_TIMEOUT',
    );
    assert.equal(calls, 1);
  });

  await t.test('rejects malformed or oversized provider responses', async () => {
    const malformedProvider = new OpenAiCompatibleProvider(
      providerEnv(),
      async () => new Response('{"choices":[]}'),
    );
    await assert.rejects(
      () => malformedProvider.complete(request),
      (error: unknown) => error instanceof LlmProviderError
        && error.code === 'AI_PROVIDER_INVALID_RESPONSE',
    );

    const oversizedProvider = new OpenAiCompatibleProvider(
      providerEnv({ AI_MAX_RESPONSE_BYTES: '1024' }),
      async () => completionResponse('x'.repeat(2048)),
    );
    await assert.rejects(
      () => oversizedProvider.complete(request),
      (error: unknown) => error instanceof LlmProviderError
        && error.code === 'AI_PROVIDER_INVALID_RESPONSE',
    );
  });
});
