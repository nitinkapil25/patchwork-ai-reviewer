import type { Environment } from '../config';
import type { Logger } from 'pino';
import type { LlmProvider } from './llm-provider';
import { GeminiWithGroqFallbackProvider } from './fallback-provider';
import { GeminiProvider } from './gemini-provider';
import { GroqProvider } from './groq-provider';
import { OpenAiCompatibleProvider } from './openai-compatible-provider';

export function createLlmProvider(env: Environment, logger?: Logger): LlmProvider {
  if (env.AI_PROVIDER === 'gemini') {
    return new GeminiWithGroqFallbackProvider(
      new GeminiProvider(env),
      new GroqProvider(env),
      logger,
    );
  }
  return new OpenAiCompatibleProvider(env);
}
