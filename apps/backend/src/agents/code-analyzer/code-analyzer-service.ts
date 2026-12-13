import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Logger } from 'pino';
import type { LlmProvider } from '../../ai/llm-provider';
import { LlmProviderError } from '../../ai/llm-provider';
import type { Environment } from '../../config';
import {
  findingRejectionDiagnosticsSchema,
  logFindingRejectionDiagnostics,
  summarizeSchemaIssues,
  validateFindingGrounding,
  type FindingRejectionDiagnostic,
} from '../finding-grounding';
import { parseAgentModelOutput } from '../parse-agent-model-output';
import { createReviewAgentInput, type ReviewAgentInput } from '../review-input';
import {
  CODE_ANALYZER_AGENT_ID,
  codeAnalyzerExecutionSchema,
  codeAnalyzerModelResponseSchema,
  type CodeAnalyzerExecution,
} from './code-analyzer-schema';
import {
  CODE_ANALYZER_SYSTEM_PROMPT,
  createCodeAnalyzerUserPrompt,
} from './code-analyzer-prompt';

export type CodeAnalyzerInput = ReviewAgentInput;

export interface CodeAnalyzerRunner {
  execute(input: CodeAnalyzerInput, options?: { signal?: AbortSignal }): Promise<CodeAnalyzerExecution>;
}

export const createCodeAnalyzerInput = createReviewAgentInput;

export class CodeAnalyzerService implements CodeAnalyzerRunner {
  constructor(
    private readonly provider: LlmProvider,
    private readonly env: Environment,
    private readonly logger?: Logger,
  ) {}

  async execute(input: CodeAnalyzerInput, options: { signal?: AbortSignal } = {}): Promise<CodeAnalyzerExecution> {
    const startedAt = Date.now();
    const inputJson = JSON.stringify(input);
    const userPrompt = createCodeAnalyzerUserPrompt(inputJson);
    const inputBytes = Buffer.byteLength(
      `${CODE_ANALYZER_SYSTEM_PROMPT}\n${userPrompt}`,
      'utf8',
    );

    if (inputBytes > this.env.AI_ANALYSIS_MAX_INPUT_BYTES) {
      return this.failedExecution(
        'AI_INPUT_LIMIT_EXCEEDED',
        Date.now() - startedAt,
        inputBytes,
      );
    }

    let completion;
    try {
      completion = await this.provider.complete({
        agentId: CODE_ANALYZER_AGENT_ID,
        systemPrompt: CODE_ANALYZER_SYSTEM_PROMPT,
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

    const modelOutput = parseAgentModelOutput(completion.content);
    if (!modelOutput.hasFindingsArray) {
      const diagnostics = this.createDiagnostics(0, 0, 0, []);
      return this.failedExecution(
        'AI_OUTPUT_INVALID',
        Date.now() - startedAt,
        inputBytes,
        completion.attempts,
        completion.providerId ?? this.provider.providerId,
        modelForProvider(completion.providerId ?? this.provider.providerId, this.env),
        diagnostics,
      );
    }
    const invalidFindings: CodeAnalyzerExecution['invalidFindings'] = modelOutput.invalidIndexes
      .map((index) => ({ index, reason: 'INVALID_MODEL_FINDING' as const }));
    const rejectionDiagnostics: FindingRejectionDiagnostic[] = modelOutput.parseFailures
      .map((parseFailure) => ({
        findingIndex: parseFailure.index,
        stage: 'output_parsing',
        reason: 'INVALID_MODEL_FINDING',
        parserFailure: parseFailure.classification,
        schemaIssues: [],
      }));
    let malformedOutputCount = modelOutput.invalidIndexes.length;
    const validModelFindings: Array<{
      index: number;
      finding: z.infer<typeof codeAnalyzerModelResponseSchema>['findings'][number];
    }> = [];
    for (const entry of modelOutput.entries) {
      if (entry.index >= 100) {
        invalidFindings.push({ index: entry.index, reason: 'INVALID_MODEL_FINDING' });
        continue;
      }
      const parsedFinding = codeAnalyzerModelResponseSchema.shape.findings.element.safeParse(entry.value);
      if (!parsedFinding.success) {
        invalidFindings.push({ index: entry.index, reason: 'INVALID_MODEL_FINDING' });
        rejectionDiagnostics.push({
          findingIndex: entry.index,
          stage: 'schema_validation',
          reason: 'INVALID_MODEL_FINDING',
          schemaIssues: summarizeSchemaIssues(parsedFinding.error.issues),
        });
        continue;
      }
      validModelFindings.push({ index: entry.index, finding: parsedFinding.data });
    }

    if (modelOutput.malformed && invalidFindings.length === 0) {
      invalidFindings.push({
        index: modelOutput.entries.length,
        reason: 'INVALID_MODEL_FINDING',
      });
      malformedOutputCount += 1;
    }
    const modelFindingCount = modelOutput.entries.length + malformedOutputCount;
    if (validModelFindings.length === 0 && invalidFindings.length > 0) {
      const diagnostics = this.createDiagnostics(
        modelFindingCount,
        0,
        0,
        rejectionDiagnostics,
      );
      return this.failedExecution(
        'AI_OUTPUT_INVALID',
        Date.now() - startedAt,
        inputBytes,
        completion.attempts,
        completion.providerId ?? this.provider.providerId,
        modelForProvider(completion.providerId ?? this.provider.providerId, this.env),
        diagnostics,
      );
    }

    const findings: Array<z.infer<typeof codeAnalyzerExecutionSchema>['findings'][number]> = [];
    validModelFindings.forEach(({ finding, index }) => {
      const reason = validateFindingGrounding(finding, input);
      if (reason) {
        invalidFindings.push({ index, reason });
        rejectionDiagnostics.push({
          findingIndex: index,
          stage: 'grounding_validation',
          reason,
          schemaIssues: [],
        });
        return;
      }

      findings.push({
        ...finding,
        findingId: randomUUID(),
        agentId: CODE_ANALYZER_AGENT_ID,
      });
    });

    const invalidCount = invalidFindings.length;
    const status = input.diff.complete && invalidCount === 0 ? 'complete' : 'partial';
    const diagnostics = this.createDiagnostics(
      modelFindingCount,
      findings.length,
      0,
      rejectionDiagnostics,
    );
    logFindingRejectionDiagnostics(this.logger, CODE_ANALYZER_AGENT_ID, diagnostics);
    return codeAnalyzerExecutionSchema.parse({
      agentId: CODE_ANALYZER_AGENT_ID,
      status,
      provider: completion.providerId ?? this.provider.providerId,
      model: modelForProvider(completion.providerId ?? this.provider.providerId, this.env),
      durationMs: Date.now() - startedAt,
      attempts: completion.attempts,
      findingCount: modelFindingCount,
      validFindingCount: findings.length,
      invalidFindingCount: invalidCount,
      inputBytes,
      findings,
      invalidFindings,
      rejectionDiagnostics: diagnostics,
    });
  }

  private failedExecution(
    failureCode: string,
    durationMs: number,
    inputBytes: number,
    attempts = 0,
    provider = this.provider.providerId,
    model = modelForProvider(provider, this.env),
    rejectionDiagnostics = this.createDiagnostics(0, 0, 0, []),
  ): CodeAnalyzerExecution {
    logFindingRejectionDiagnostics(this.logger, CODE_ANALYZER_AGENT_ID, rejectionDiagnostics);
    return codeAnalyzerExecutionSchema.parse({
      agentId: CODE_ANALYZER_AGENT_ID,
      status: 'failed',
      provider,
      model,
      durationMs,
      attempts,
      findingCount: 0,
      validFindingCount: 0,
      invalidFindingCount: 0,
      inputBytes,
      findings: [],
      invalidFindings: [],
      rejectionDiagnostics,
      failureCode,
    });
  }

  private createDiagnostics(
    reportedCount: number,
    acceptedCount: number,
    duplicateCount: number,
    rejections: FindingRejectionDiagnostic[],
  ) {
    return findingRejectionDiagnosticsSchema.parse({
      reportedCount,
      acceptedCount,
      rejectedCount: rejections.length,
      duplicateCount,
      rejections,
    });
  }
}

function modelForProvider(provider: string, env: Environment): string {
  return provider === 'groq' ? env.GROQ_MODEL : env.AI_MODEL;
}
