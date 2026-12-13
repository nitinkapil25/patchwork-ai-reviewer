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
import type { ReviewAgentInput } from '../review-input';
import {
  BUG_DETECTION_AGENT_ID,
  bugDetectionExecutionSchema,
  bugDetectionModelResponseSchema,
  bugDetectionStructuredResponseSchema,
  type BugDetectionExecution,
  type BugDetectionModelFinding,
} from './bug-detection-schema';
import {
  BUG_DETECTION_SYSTEM_PROMPT,
  createBugDetectionUserPrompt,
} from './bug-detection-prompt';

export interface BugDetectionRunner {
  execute(input: ReviewAgentInput, options?: { signal?: AbortSignal }): Promise<BugDetectionExecution>;
}

export class BugDetectionService implements BugDetectionRunner {
  constructor(
    private readonly provider: LlmProvider,
    private readonly env: Environment,
    private readonly logger?: Logger,
  ) {}

  async execute(input: ReviewAgentInput, options: { signal?: AbortSignal } = {}): Promise<BugDetectionExecution> {
    const startedAt = Date.now();
    const inputJson = JSON.stringify(input);
    const userPrompt = createBugDetectionUserPrompt(inputJson);
    const inputBytes = Buffer.byteLength(
      `${BUG_DETECTION_SYSTEM_PROMPT}\n${userPrompt}`,
      'utf8',
    );

    if (inputBytes > this.env.AI_ANALYSIS_MAX_INPUT_BYTES) {
      return this.failedExecution('AI_INPUT_LIMIT_EXCEEDED', Date.now() - startedAt, inputBytes);
    }

    let completion;
    try {
      completion = await this.provider.complete({
        agentId: BUG_DETECTION_AGENT_ID,
        systemPrompt: BUG_DETECTION_SYSTEM_PROMPT,
        userPrompt,
        model: this.env.AI_MODEL,
        maxOutputTokens: this.env.AI_MAX_OUTPUT_TOKENS,
        signal: options.signal,
        ...(this.env.AI_PROVIDER === 'gemini'
          ? { responseSchema: bugDetectionStructuredResponseSchema }
          : {}),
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
    const invalidFindings: BugDetectionExecution['invalidFindings'] = modelOutput.invalidIndexes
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
      finding: z.infer<typeof bugDetectionModelResponseSchema>['findings'][number];
    }> = [];
    for (const entry of modelOutput.entries) {
      if (entry.index >= 100) {
        invalidFindings.push({ index: entry.index, reason: 'INVALID_MODEL_FINDING' });
        continue;
      }
      const parsedFinding = bugDetectionModelResponseSchema.shape.findings.element.safeParse(entry.value);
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

    const findings: Array<z.infer<typeof bugDetectionExecutionSchema>['findings'][number]> = [];
    const seenFindingKeys = new Set<string>();
    let duplicateFindingCount = 0;

    validModelFindings.forEach(({ finding, index }) => {
      const rejectionReason = validateFindingGrounding(finding, input);
      if (rejectionReason) {
        invalidFindings.push({ index, reason: rejectionReason });
        rejectionDiagnostics.push({
          findingIndex: index,
          stage: 'grounding_validation',
          reason: rejectionReason,
          schemaIssues: [],
        });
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
        agentId: BUG_DETECTION_AGENT_ID,
      });
    });

    const invalidFindingCount = invalidFindings.length;
    const status = input.diff.complete && invalidFindingCount === 0 ? 'complete' : 'partial';
    const diagnostics = this.createDiagnostics(
      modelFindingCount,
      findings.length,
      duplicateFindingCount,
      rejectionDiagnostics,
    );
    logFindingRejectionDiagnostics(this.logger, BUG_DETECTION_AGENT_ID, diagnostics);
    return bugDetectionExecutionSchema.parse({
      agentId: BUG_DETECTION_AGENT_ID,
      status,
      provider: completion.providerId ?? this.provider.providerId,
      model: modelForProvider(completion.providerId ?? this.provider.providerId, this.env),
      durationMs: Date.now() - startedAt,
      attempts: completion.attempts,
      findingCount: modelFindingCount,
      validFindingCount: findings.length,
      invalidFindingCount,
      duplicateFindingCount,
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
  ): BugDetectionExecution {
    logFindingRejectionDiagnostics(this.logger, BUG_DETECTION_AGENT_ID, rejectionDiagnostics);
    return bugDetectionExecutionSchema.parse({
      agentId: BUG_DETECTION_AGENT_ID,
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

function getDeduplicationKey(finding: BugDetectionModelFinding): string {
  const normalizedTitle = finding.title.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
  return [
    finding.category,
    finding.filePath,
    finding.lineNumber,
    finding.side,
    normalizedTitle,
  ].join('\u0000');
}
