import assert from 'node:assert/strict';
import test from 'node:test';
import { loadEnv } from '../config';
import { LlmProviderError } from './llm-provider';
import { GroqProvider } from './groq-provider';

function providerEnv(overrides: NodeJS.ProcessEnv = {}) {
  return loadEnv({
    NODE_ENV: 'test',
    MONGODB_URI: 'mongodb://127.0.0.1:27017/test',
    GROQ_API_KEY: 'test-groq-secret',
    ...overrides,
  });
}

test('Groq fallback provider', async (t) => {
  await t.test('uses only the official Groq endpoint, key header, and configured model', async () => {
    let requestUrl = '';
    let requestInit: RequestInit | undefined;
    const provider = new GroqProvider(providerEnv(), async (input, init) => {
      requestUrl = String(input);
      requestInit = init;
      return new Response(JSON.stringify({
        choices: [{ message: { content: '{"findings":[]}' } }],
      }), { status: 200 });
    });

    const result = await provider.complete({
      agentId: 'bug-detection',
      systemPrompt: 'system rules',
      userPrompt: 'review input',
      model: 'gemini-model-is-not-used',
      maxOutputTokens: 200,
    });

    assert.equal(requestUrl, 'https://api.groq.com/openai/v1/chat/completions');
    assert.equal(new Headers(requestInit?.headers).get('authorization'), 'Bearer test-groq-secret');
    assert.equal(JSON.parse(String(requestInit?.body)).model, 'openai/gpt-oss-20b');
    assert.equal(result.providerId, 'groq');
    assert.equal(result.content, '{"findings":[]}');
    assert.equal(requestUrl.includes('test-groq-secret'), false);
  });

  await t.test('rejects missing Groq credentials without exposing secrets', async () => {
    const provider = new GroqProvider(providerEnv({ GROQ_API_KEY: '' }));

    await assert.rejects(
      () => provider.complete({
        systemPrompt: '',
        userPrompt: '',
        model: 'unused',
        maxOutputTokens: 1,
      }),
      (error: unknown) => error instanceof LlmProviderError
        && error.code === 'AI_PROVIDER_NOT_CONFIGURED'
        && error.providerId === 'groq',
    );
  });

  await t.test('surfaces exhausted Groq rate limits without falling through to another provider', async () => {
    const provider = new GroqProvider(
      providerEnv({ AI_MAX_RETRIES: '0' }),
      async () => new Response('', { status: 429 }),
    );

    await assert.rejects(
      () => provider.complete({
        systemPrompt: '',
        userPrompt: '',
        model: 'unused',
        maxOutputTokens: 1,
      }),
      (error: unknown) => error instanceof LlmProviderError
        && error.code === 'AI_PROVIDER_RATE_LIMITED'
        && error.providerId === 'groq'
        && error.attempts === 1,
    );
  });
});
