export type LlmResponseSchemaType =
  | 'STRING'
  | 'NUMBER'
  | 'INTEGER'
  | 'BOOLEAN'
  | 'ARRAY'
  | 'OBJECT';

export interface LlmResponseSchema {
  type: LlmResponseSchemaType;
  description?: string;
  nullable?: boolean;
  enum?: string[];
  properties?: Record<string, LlmResponseSchema>;
  required?: string[];
  items?: LlmResponseSchema;
  propertyOrdering?: string[];
}

export interface LlmCompletionRequest {
  agentId?: string;
  systemPrompt: string;
  userPrompt: string;
  model: string;
  maxOutputTokens: number;
  responseSchema?: LlmResponseSchema;
  signal?: AbortSignal;
}

export interface LlmCompletion {
  content: string;
  attempts: number;
  providerId?: string;
}

export interface LlmProvider {
  readonly providerId: string;
  complete(request: LlmCompletionRequest): Promise<LlmCompletion>;
}

export type LlmProviderErrorCode =
  | 'AI_PROVIDER_NOT_CONFIGURED'
  | 'AI_PROVIDER_RATE_LIMITED'
  | 'AI_PROVIDER_TIMEOUT'
  | 'AI_PROVIDER_UNAVAILABLE'
  | 'AI_PROVIDER_INVALID_RESPONSE'
  | 'AI_PROVIDER_REJECTED';

export class LlmProviderError extends Error {
  constructor(
    public readonly code: LlmProviderErrorCode,
    public readonly attempts: number,
    public readonly providerId?: string,
  ) {
    super(code);
    this.name = 'LlmProviderError';
  }
}
