import assert from 'node:assert/strict';
import test from 'node:test';
import { loadEnv } from '../config';
import { LlmProviderError } from './llm-provider';
import { GeminiProvider } from './gemini-provider';

function providerEnv(overrides: NodeJS.ProcessEnv = {}) {
  return loadEnv({
    NODE_ENV: 'test',
    MONGODB_URI: 'mongodb://127.0.0.1:27017/test',
    AI_PROVIDER: 'gemini',
    GEMINI_API_KEY: 'test-gemini-secret',
    ...overrides,
  });
}

function completionResponse(text: string): Response {
  return new Response(JSON.stringify({
    candidates: [{ content: { parts: [{ text }] } }],
  }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

const request = {
  systemPrompt: 'system rules',
  userPrompt: 'bounded input',
  model: 'gemini-3.5-flash-lite',
  maxOutputTokens: 100,
};

test('Gemini provider', async (t) => {
  await t.test('sends an authenticated structured request without putting the key in the URL', async () => {
    let requestUrl = '';
    let requestInit: RequestInit | undefined;
    const fetchMock: typeof fetch = async (input, init) => {
      requestUrl = String(input);
      requestInit = init;
      return completionResponse('{"findings":[]}');
    };
    const provider = new GeminiProvider(providerEnv(), fetchMock);

    const result = await provider.complete(request);
    const body = JSON.parse(String(requestInit?.body));

    assert.equal(
      requestUrl,
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent',
    );
    assert.equal(new Headers(requestInit?.headers).get('x-goog-api-key'), 'test-gemini-secret');
    assert.equal(body.systemInstruction.parts[0].text, request.systemPrompt);
    assert.equal(body.contents[0].parts[0].text, request.userPrompt);
    assert.equal(body.generationConfig.responseMimeType, 'application/json');
    assert.equal(body.generationConfig.maxOutputTokens, request.maxOutputTokens);
    assert.equal(body.generationConfig.temperature, 0);
    assert.equal(result.content, '{"findings":[]}');
    assert.equal(result.attempts, 1);
    assert.equal(requestUrl.includes('test-gemini-secret'), false);
    assert.equal(JSON.stringify(result).includes('test-gemini-secret'), false);
  });

  await t.test('forwards a constrained response schema to Gemini generationConfig', async () => {
    let requestInit: RequestInit | undefined;
    const fetchMock: typeof fetch = async (_input, init) => {
      requestInit = init;
      return completionResponse('{"findings":[]}');
    };
    const responseSchema = {
      type: 'OBJECT' as const,
      properties: {
        findings: {
          type: 'ARRAY' as const,
          items: {
            type: 'OBJECT' as const,
            properties: {
              category: { type: 'STRING' as const, enum: ['logic_error', 'edge_case'] },
            },
            required: ['category'],
          },
        },
      },
      required: ['findings'],
    };
    const provider = new GeminiProvider(providerEnv(), fetchMock);

    await provider.complete({ ...request, responseSchema });
    const body = JSON.parse(String(requestInit?.body));

    assert.deepEqual(body.generationConfig.responseSchema, responseSchema);
    assert.equal(body.generationConfig.responseMimeType, 'application/json');
  });

  await t.test('fails clearly when the Gemini key is not configured', async () => {
    const provider = new GeminiProvider(providerEnv({ GEMINI_API_KEY: '' }));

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
    const provider = new GeminiProvider(
      providerEnv(),
      fetchMock,
      async (milliseconds) => { delays.push(milliseconds); },
    );

    const result = await provider.complete(request);

    assert.equal(result.attempts, 2);
    assert.equal(calls, 2);
    assert.deepEqual(delays, [0]);
  });

  await t.test('uses exponential backoff for repeated temporary service failures', async () => {
    let calls = 0;
    const delays: number[] = [];
    const provider = new GeminiProvider(
      providerEnv({ AI_MAX_RETRIES: '2' }),
      async () => {
        calls += 1;
        return calls < 3
          ? new Response('', { status: 503 })
          : completionResponse('{"findings":[]}');
      },
      async (milliseconds) => { delays.push(milliseconds); },
    );

    const result = await provider.complete(request);

    assert.equal(result.attempts, 3);
    assert.deepEqual(delays, [100, 200]);
  });

  await t.test('does not expose provider error bodies for rejected credentials', async () => {
    const provider = new GeminiProvider(
      providerEnv(),
      async () => new Response('test-gemini-secret diagnostic', { status: 401 }),
    );

    await assert.rejects(
      () => provider.complete(request),
      (error: unknown) => error instanceof LlmProviderError
        && error.code === 'AI_PROVIDER_REJECTED'
        && !error.message.includes('test-gemini-secret'),
    );
  });

  await t.test('maps exhausted network failures to a safe provider error', async () => {
    const provider = new GeminiProvider(
      providerEnv(),
      async () => { throw new Error('test-gemini-secret diagnostic'); },
      async () => undefined,
    );

    await assert.rejects(
      () => provider.complete(request),
      (error: unknown) => error instanceof LlmProviderError
        && error.code === 'AI_PROVIDER_UNAVAILABLE'
        && error.attempts === 2
        && !error.message.includes('test-gemini-secret'),
    );
  });

  await t.test('rejects malformed or oversized provider responses', async () => {
    const malformedProvider = new GeminiProvider(
      providerEnv(),
      async () => new Response('{"candidates":[]}'),
    );
    await assert.rejects(
      () => malformedProvider.complete(request),
      (error: unknown) => error instanceof LlmProviderError
        && error.code === 'AI_PROVIDER_INVALID_RESPONSE',
    );

    const oversizedProvider = new GeminiProvider(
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
