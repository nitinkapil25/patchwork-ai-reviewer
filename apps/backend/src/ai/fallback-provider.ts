import type { Logger } from 'pino';
import {
  LlmProviderError,
  type LlmCompletion,
  type LlmCompletionRequest,
  type LlmProvider,
} from './llm-provider';

const FALLBACK_FAILURES = new Set([
  'AI_PROVIDER_RATE_LIMITED',
  'AI_PROVIDER_TIMEOUT',
  'AI_PROVIDER_UNAVAILABLE',
]);

export class GeminiWithGroqFallbackProvider implements LlmProvider {
  readonly providerId: string;

  constructor(
    private readonly primary: LlmProvider,
    private readonly fallback: LlmProvider,
    private readonly logger?: Logger,
  ) {
    this.providerId = primary.providerId;
  }

  async complete(request: LlmCompletionRequest): Promise<LlmCompletion> {
    try {
      const completion = await this.primary.complete(request);
      this.logger?.info({
        agentId: request.agentId,
        provider: this.primary.providerId,
        model: request.model,
        attempts: completion.attempts,
      }, 'AI provider completed agent');
      return { ...completion, providerId: this.primary.providerId };
    } catch (error) {
      if (!(error instanceof LlmProviderError)) throw error;

      const primaryError = withProvider(error, this.primary.providerId);
      if (!FALLBACK_FAILURES.has(primaryError.code)) {
        this.logger?.warn({
          agentId: request.agentId,
          provider: this.primary.providerId,
          model: request.model,
          failureCode: primaryError.code,
          attempts: primaryError.attempts,
        }, 'AI provider failed for agent');
        throw primaryError;
      }

      this.logger?.warn({
        agentId: request.agentId,
        provider: this.primary.providerId,
        fallbackProvider: this.fallback.providerId,
        model: request.model,
        failureCode: primaryError.code,
        attempts: primaryError.attempts,
      }, 'AI provider exhausted retries; trying configured fallback');

      try {
        const completion = await this.fallback.complete(request);
        const attempts = primaryError.attempts + completion.attempts;
        this.logger?.info({
          agentId: request.agentId,
          provider: this.fallback.providerId,
          attempts,
          fallbackUsed: true,
        }, 'AI provider completed agent');
        return {
          ...completion,
          attempts,
          providerId: this.fallback.providerId,
        };
      } catch (fallbackError) {
        if (!(fallbackError instanceof LlmProviderError)) throw fallbackError;
        const finalError = new LlmProviderError(
          fallbackError.code,
          primaryError.attempts + fallbackError.attempts,
          this.fallback.providerId,
        );
        this.logger?.error({
          agentId: request.agentId,
          provider: this.fallback.providerId,
          failureCode: finalError.code,
          attempts: finalError.attempts,
        }, 'AI providers unavailable for agent');
        throw finalError;
      }
    }
  }
}

function withProvider(error: LlmProviderError, providerId: string): LlmProviderError {
  return error.providerId === providerId
    ? error
    : new LlmProviderError(error.code, error.attempts, providerId);
}
