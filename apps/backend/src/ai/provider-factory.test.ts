import assert from 'node:assert/strict';
import test from 'node:test';
import { loadEnv } from '../config';
import { GeminiWithGroqFallbackProvider } from './fallback-provider';
import { OpenAiCompatibleProvider } from './openai-compatible-provider';
import { createLlmProvider } from './provider-factory';

const baseEnv = {
  NODE_ENV: 'test',
  MONGODB_URI: 'mongodb://127.0.0.1:27017/test',
};

test('selects the configured LLM provider', () => {
  const openAiProvider = createLlmProvider(loadEnv({
    ...baseEnv,
    AI_PROVIDER: 'openai-compatible',
  }));
  const geminiProvider = createLlmProvider(loadEnv({
    ...baseEnv,
    AI_PROVIDER: 'gemini',
  }));

  assert.ok(openAiProvider instanceof OpenAiCompatibleProvider);
  assert.ok(geminiProvider instanceof GeminiWithGroqFallbackProvider);
  assert.equal(geminiProvider.providerId, 'gemini');
});
