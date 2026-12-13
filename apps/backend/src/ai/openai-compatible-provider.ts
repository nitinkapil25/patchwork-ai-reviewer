import type { Environment } from '../config';
import { z } from 'zod';
import {
  LlmProviderError,
  type LlmCompletion,
  type LlmCompletionRequest,
  type LlmProvider,
} from './llm-provider';

export class OpenAiCompatibleProvider implements LlmProvider {
  readonly providerId: string;
  private readonly apiKey: string | undefined;
  private readonly baseUrl: string;

  constructor(
    private readonly env: Environment,
    private readonly fetchImplementation: typeof fetch = fetch,
    private readonly wait: (milliseconds: number) => Promise<void> = delay,
    providerOptions?: { providerId: string; apiKey: string | undefined; baseUrl: string },
  ) {
    this.providerId = providerOptions?.providerId ?? 'openai-compatible';
    this.apiKey = providerOptions ? providerOptions.apiKey : env.AI_API_KEY;
    this.baseUrl = providerOptions ? providerOptions.baseUrl : env.AI_BASE_URL;
  }

  async complete(request: LlmCompletionRequest): Promise<LlmCompletion> {
    if (!this.apiKey) {
      throw new LlmProviderError('AI_PROVIDER_NOT_CONFIGURED', 0, this.providerId);
    }

    const url = `${this.baseUrl.replace(/\/+$/, '')}/chat/completions`;
    const maxAttempts = this.env.AI_MAX_RETRIES + 1;
    let lastFailure: LlmProviderError | null = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      if (request.signal?.aborted) throw new LlmProviderError('AI_PROVIDER_TIMEOUT', attempt, this.providerId);
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), this.env.AI_TIMEOUT_MS);
      const abortFromCaller = () => controller.abort();
      request.signal?.addEventListener('abort', abortFromCaller, { once: true });
      let retryDelay: number | null = null;

      try {
        const response = await this.fetchImplementation(url, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${this.apiKey}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            model: request.model,
            messages: [
              { role: 'system', content: request.systemPrompt },
              { role: 'user', content: request.userPrompt },
            ],
            response_format: { type: 'json_object' },
            max_tokens: request.maxOutputTokens,
            temperature: 0,
          }),
          signal: controller.signal,
        });

        if (!response.ok) {
          await cancelResponseBody(response);
          if (response.status === 429) {
            lastFailure = new LlmProviderError('AI_PROVIDER_RATE_LIMITED', attempt, this.providerId);
            retryDelay = retryAfterDelay(response.headers.get('retry-after'), attempt);
          } else if ([500, 502, 503, 504].includes(response.status)) {
            lastFailure = new LlmProviderError('AI_PROVIDER_UNAVAILABLE', attempt, this.providerId);
            retryDelay = exponentialBackoff(attempt);
          } else {
            throw new LlmProviderError('AI_PROVIDER_REJECTED', attempt, this.providerId);
          }
        } else {
          const text = await readLimitedBody(
            response,
            this.env.AI_MAX_RESPONSE_BYTES,
            attempt,
            this.providerId,
          );
          let raw: unknown;
          try {
            raw = JSON.parse(text);
          } catch {
            throw new LlmProviderError('AI_PROVIDER_INVALID_RESPONSE', attempt, this.providerId);
          }
          const parsed = providerResponseSchema.safeParse(raw);
          const choice = parsed.success ? parsed.data.choices[0] : undefined;
          if (!choice) {
            throw new LlmProviderError('AI_PROVIDER_INVALID_RESPONSE', attempt, this.providerId);
          }

          return {
            content: choice.message.content,
            attempts: attempt,
            providerId: this.providerId,
          };
        }
      } catch (error) {
        if (request.signal?.aborted) {
          throw new LlmProviderError('AI_PROVIDER_TIMEOUT', attempt, this.providerId);
        } else if (error instanceof LlmProviderError) {
          throw error;
        } else if (controller.signal.aborted) {
          lastFailure = new LlmProviderError('AI_PROVIDER_TIMEOUT', attempt, this.providerId);
          retryDelay = exponentialBackoff(attempt);
        } else {
          lastFailure = new LlmProviderError('AI_PROVIDER_UNAVAILABLE', attempt, this.providerId);
          retryDelay = exponentialBackoff(attempt);
        }
      } finally {
        clearTimeout(timeout);
        request.signal?.removeEventListener('abort', abortFromCaller);
      }

      if (attempt < maxAttempts && retryDelay !== null) {
        await this.wait(retryDelay);
        continue;
      }
      if (lastFailure) throw lastFailure;
    }

    throw lastFailure ?? new LlmProviderError('AI_PROVIDER_UNAVAILABLE', maxAttempts, this.providerId);
  }
}

const providerResponseSchema = z.object({
  choices: z.array(z.object({
    message: z.object({
      content: z.string(),
    }),
  })).min(1),
});

async function readLimitedBody(
  response: Response,
  maxBytes: number,
  attempt: number,
  providerId: string,
): Promise<string> {
  if (!response.body) {
    throw new LlmProviderError('AI_PROVIDER_INVALID_RESPONSE', attempt, providerId);
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    totalBytes += value.byteLength;
    if (totalBytes > maxBytes) {
      await reader.cancel();
      throw new LlmProviderError('AI_PROVIDER_INVALID_RESPONSE', attempt, providerId);
    }
    chunks.push(value);
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(combined);
}

function retryAfterDelay(value: string | null, attempt: number): number {
  const fallback = exponentialBackoff(attempt);
  if (!value) return fallback;
  const seconds = Number(value);
  const delayMs = Number.isFinite(seconds)
    ? seconds * 1000
    : Date.parse(value) - Date.now();
  if (!Number.isFinite(delayMs) || delayMs < 0) return fallback;
  return Math.min(delayMs, 5000);
}

function exponentialBackoff(attempt: number): number {
  return Math.min(100 * (2 ** (attempt - 1)), 5000);
}

async function cancelResponseBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // The response body is intentionally discarded for provider errors.
  }
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
