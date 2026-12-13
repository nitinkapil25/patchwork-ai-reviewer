import type { Environment } from '../config';
import { LlmProviderError, type LlmCompletion, type LlmCompletionRequest, type LlmProvider } from './llm-provider';
import { OpenAiCompatibleProvider } from './openai-compatible-provider';

export class GroqProvider implements LlmProvider {
  readonly providerId = 'groq';
  private readonly provider: OpenAiCompatibleProvider;

  constructor(
    private readonly env: Environment,
    fetchImplementation: typeof fetch = fetch,
    wait?: (milliseconds: number) => Promise<void>,
  ) {
    this.provider = new OpenAiCompatibleProvider(
      env,
      fetchImplementation,
      wait,
      {
        providerId: this.providerId,
        apiKey: env.GROQ_API_KEY,
        baseUrl: env.GROQ_BASE_URL,
      },
    );
  }

  complete(request: LlmCompletionRequest): Promise<LlmCompletion> {
    return this.provider.complete({
      ...request,
      model: this.env.GROQ_MODEL,
    });
  }
}
