import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { LlmProvider } from '../../ai/llm-provider';
import { LlmProviderError } from '../../ai/llm-provider';
import type { Environment } from '../../config';
import { validateFindingGrounding } from '../finding-grounding';
import type { ReviewAgentInput } from '../review-input';
import {
  SECURITY_ANALYSIS_AGENT_ID,
  securityAnalysisExecutionSchema,
  securityAnalysisModelResponseSchema,
  type SecurityAnalysisExecution,
  type SecurityAnalysisModelFinding,
} from './security-analysis-schema';
import {
  SECURITY_ANALYSIS_SYSTEM_PROMPT,
  createSecurityAnalysisUserPrompt,
} from './security-analysis-prompt';

export interface SecurityAnalysisRunner {
  execute(input: ReviewAgentInput, options?: { signal?: AbortSignal }): Promise<SecurityAnalysisExecution>;
}

export class SecurityAnalysisService implements SecurityAnalysisRunner {
  constructor(
    private readonly provider: LlmProvider,
    private readonly env: Environment,
  ) {}

  async execute(input: ReviewAgentInput, options: { signal?: AbortSignal } = {}): Promise<SecurityAnalysisExecution> {
    const startedAt = Date.now();
    const inputJson = JSON.stringify(input);
    const userPrompt = createSecurityAnalysisUserPrompt(inputJson);
    const inputBytes = Buffer.byteLength(
      `${SECURITY_ANALYSIS_SYSTEM_PROMPT}\n${userPrompt}`,
      'utf8',
    );

    if (inputBytes > this.env.AI_ANALYSIS_MAX_INPUT_BYTES) {
      return this.failedExecution('AI_INPUT_LIMIT_EXCEEDED', Date.now() - startedAt, inputBytes);
    }

    let completion;
    try {
      completion = await this.provider.complete({
        agentId: SECURITY_ANALYSIS_AGENT_ID,
        systemPrompt: SECURITY_ANALYSIS_SYSTEM_PROMPT,
        userPrompt,
        model: this.env.AI_MODEL,
        maxOutputTokens: this.env.AI_MAX_OUTPUT_TOKENS,
        signal: options.signal,
      });
    } catch (error) {
      if (error instanceof LlmProviderError) {
        return this.failedExecution(
          error.code,
          Date.now() - startedAt,
          inputBytes,
          error.attempts,
          error.providerId ?? this.provider.providerId,
          modelForProvider(error.providerId ?? this.provider.providerId, this.env),
        );
      }
      throw error;
    }

    let rawOutput: unknown;
    try {
      rawOutput = JSON.parse(completion.content);
    } catch {
      return this.failedExecution(
        'AI_OUTPUT_INVALID',
        Date.now() - startedAt,
        inputBytes,
        completion.attempts,
        completion.providerId ?? this.provider.providerId,
        modelForProvider(completion.providerId ?? this.provider.providerId, this.env),
      );
    }
    const parsedOutput = securityAnalysisModelResponseSchema.safeParse(rawOutput);
    if (!parsedOutput.success) {
      return this.failedExecution(
        'AI_OUTPUT_INVALID',
        Date.now() - startedAt,
        inputBytes,
        completion.attempts,
        completion.providerId ?? this.provider.providerId,
        modelForProvider(completion.providerId ?? this.provider.providerId, this.env),
      );
    }

    const findings: Array<z.infer<typeof securityAnalysisExecutionSchema>['findings'][number]> = [];
    const invalidFindings: SecurityAnalysisExecution['invalidFindings'] = [];
    const seenFindingKeys = new Set<string>();
    let duplicateFindingCount = 0;

    parsedOutput.data.findings.forEach((finding, index) => {
      const rejectionReason = validateFindingGrounding(finding, input);
      if (rejectionReason) {
        invalidFindings.push({ index, reason: rejectionReason });
        return;
      }
      if (containsSensitiveCredential(finding, [
        this.env.AI_API_KEY,
        this.env.GEMINI_API_KEY,
        this.env.GROQ_API_KEY,
      ])) {
        invalidFindings.push({ index, reason: 'SENSITIVE_CREDENTIAL_CONTENT' });
        return;
      }

      const deduplicationKey = getDeduplicationKey(finding);
      if (seenFindingKeys.has(deduplicationKey)) {
        duplicateFindingCount += 1;
        return;
      }
      seenFindingKeys.add(deduplicationKey);
      findings.push({
        ...finding,
        findingId: randomUUID(),
        agentId: SECURITY_ANALYSIS_AGENT_ID,
      });
    });

    const invalidFindingCount = invalidFindings.length;
    const status = input.diff.complete && invalidFindingCount === 0 ? 'complete' : 'partial';
    return securityAnalysisExecutionSchema.parse({
      agentId: SECURITY_ANALYSIS_AGENT_ID,
      status,
      provider: completion.providerId ?? this.provider.providerId,
      model: modelForProvider(completion.providerId ?? this.provider.providerId, this.env),
      durationMs: Date.now() - startedAt,
      attempts: completion.attempts,
      findingCount: parsedOutput.data.findings.length,
      validFindingCount: findings.length,
      invalidFindingCount,
      duplicateFindingCount,
      inputBytes,
      findings,
      invalidFindings,
    });
  }

  private failedExecution(
    failureCode: string,
    durationMs: number,
    inputBytes: number,
    attempts = 0,
    provider = this.provider.providerId,
    model = modelForProvider(provider, this.env),
  ): SecurityAnalysisExecution {
    return securityAnalysisExecutionSchema.parse({
      agentId: SECURITY_ANALYSIS_AGENT_ID,
      status: 'failed',
      provider,
      model,
      durationMs,
      attempts,
      findingCount: 0,
      validFindingCount: 0,
      invalidFindingCount: 0,
      duplicateFindingCount: 0,
      inputBytes,
      findings: [],
      invalidFindings: [],
      failureCode,
    });
  }
}

function getDeduplicationKey(finding: SecurityAnalysisModelFinding): string {
  const normalizedTitle = finding.title.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
  return [
    finding.category,
    finding.filePath,
    finding.lineNumber,
    finding.side,
    normalizedTitle,
  ].join('\u0000');
}

const CREDENTIAL_PATTERNS = [
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/i,
  /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bsk-[A-Za-z0-9_-]{20,}\b/,
  /\b(?:password|passwd|secret|token|api[_-]?key|client[_-]?secret|credential|private[_-]?key)\s*[:=]\s*(['"`])[^'"`]{8,}\1/i,
];

function containsSensitiveCredential(
  finding: SecurityAnalysisModelFinding,
  providerKeys: Array<string | undefined>,
): boolean {
  const textFields = [
    finding.title,
    finding.description,
    finding.reasoningSummary,
    finding.securityImpact,
    finding.attackSurface ?? '',
    finding.suggestedRemediation ?? '',
    finding.evidence,
    ...finding.cweIds,
  ];

  return textFields.some((value) =>
    providerKeys.some((providerKey) => providerKey !== undefined && value.includes(providerKey))
    || CREDENTIAL_PATTERNS.some((pattern) => pattern.test(value)));
}

function modelForProvider(provider: string, env: Environment): string {
  return provider === 'groq' ? env.GROQ_MODEL : env.AI_MODEL;
}
