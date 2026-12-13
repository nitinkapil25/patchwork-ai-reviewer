import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { ReviewProgressAgentId } from '@ai-pr-reviewer/shared/review-progress';
import type { BugDetectionRunner } from '../bug-detection/bug-detection-service';
import {
  bugDetectionExecutionSchema,
  type BugDetectionExecution,
} from '../bug-detection/bug-detection-schema';
import type { CodeAnalyzerRunner } from '../code-analyzer/code-analyzer-service';
import {
  codeAnalyzerExecutionSchema,
  type CodeAnalyzerExecution,
} from '../code-analyzer/code-analyzer-schema';
import type { SecurityAnalysisRunner } from '../security-analysis/security-analysis-service';
import {
  securityAnalysisExecutionSchema,
  type SecurityAnalysisExecution,
} from '../security-analysis/security-analysis-schema';
import type { ReviewAgentInput } from '../review-input';
import type { ReviewProgressReporter } from '../../realtime/review-progress-service';
import { consolidateFindings } from './finding-consolidation';
import {
  reviewAgentExecutionSchema,
  reviewFailureCodeSchema,
  reviewOrchestrationExecutionSchema,
  type ReviewAgentExecution,
  type ReviewAgentFinding,
  type ReviewAgentId,
  type ReviewOrchestrationExecution,
} from './review-orchestration-schema';

type AgentExecution = CodeAnalyzerExecution | BugDetectionExecution | SecurityAnalysisExecution;

interface AgentRunner {
  execute(input: ReviewAgentInput, options?: { signal?: AbortSignal }): Promise<unknown>;
}

export interface ReviewOrchestrationAgents {
  codeAnalyzer: CodeAnalyzerRunner;
  bugDetection: BugDetectionRunner;
  securityAnalysis: SecurityAnalysisRunner;
}

export interface ReviewOrchestratorRunner {
  execute(
    input: ReviewAgentInput,
    options?: { reviewId?: string; progress?: ReviewProgressReporter; signal?: AbortSignal },
  ): Promise<ReviewOrchestrationExecution>;
}

export class ReviewOrchestrator implements ReviewOrchestratorRunner {
  constructor(private readonly agents: ReviewOrchestrationAgents) {}

  async execute(
    input: ReviewAgentInput,
    options: { reviewId?: string; progress?: ReviewProgressReporter; signal?: AbortSignal } = {},
  ): Promise<ReviewOrchestrationExecution> {
    const reviewId = options.reviewId ?? randomUUID();
    const progress = options.progress;
    const startedAtMs = Date.now();
    const startedAt = new Date(startedAtMs).toISOString();
    const definitions: Array<{ agentId: ReviewAgentId; runner: AgentRunner }> = [
      { agentId: 'code-analyzer', runner: this.agents.codeAnalyzer },
      { agentId: 'bug-detection', runner: this.agents.bugDetection },
      { agentId: 'security-analysis', runner: this.agents.securityAnalysis },
    ];
    const agentExecutions: ReviewAgentExecution[] = [];
    const findings: ReviewAgentFinding[] = [];

    progress?.reviewStarted();
    for (const definition of definitions) {
      const agentStartedAt = Date.now();
      progress?.agentStarted(definition.agentId);
      try {
        const execution = parseAgentExecution(
          definition.agentId,
          await definition.runner.execute(input, { signal: options.signal }),
        );
        const summary = toAgentSummary(execution);
        agentExecutions.push(summary);
        if (execution.status !== 'failed') {
          findings.push(...execution.findings);
        }
        if (execution.status === 'failed') {
          progress?.agentFailed(
            definition.agentId,
            execution.durationMs,
            summary.failureCode ?? 'AGENT_EXECUTION_FAILED',
          );
        } else {
          progress?.agentCompleted(
            definition.agentId,
            execution.status,
            execution.durationMs,
            execution.validFindingCount,
            execution.invalidFindingCount,
            'duplicateFindingCount' in execution ? execution.duplicateFindingCount : 0,
          );
        }
      } catch (error) {
        const summary = createFailedSummary(
          definition.agentId,
          Date.now() - agentStartedAt,
          error instanceof z.ZodError
            ? 'AGENT_EXECUTION_INVALID'
            : 'AGENT_EXECUTION_FAILED',
        );
        agentExecutions.push(summary);
        progress?.agentFailed(
          definition.agentId,
          summary.durationMs,
          summary.failureCode ?? 'AGENT_EXECUTION_FAILED',
        );
      }
    }

    progress?.reviewConsolidating(findings.length);
    const consolidation = consolidateFindings(findings);
    const allAgentsFailed = agentExecutions.every((execution) => execution.status === 'failed');
    const allAgentsComplete = agentExecutions.every((execution) => execution.status === 'complete');
    const status = allAgentsFailed
      ? 'failed'
      : input.diff.complete && allAgentsComplete
        ? 'complete'
        : 'partial';
    const agentDuplicateFindingCount = agentExecutions.reduce(
      (total, execution) => total + execution.duplicateFindingCount,
      0,
    );
    const sourceFindings = consolidation.findings.flatMap((group) => group.sourceFindings);
    const findingCounts = {
      agentReported: sourceFindings.length,
      consolidated: consolidation.findings.length,
      invalid: agentExecutions.reduce((total, execution) => total + execution.invalidFindingCount, 0),
      duplicates: {
        withinAgents: agentDuplicateFindingCount,
        acrossAgents: consolidation.duplicateFindingCount,
        total: agentDuplicateFindingCount + consolidation.duplicateFindingCount,
      },
      bySeverity: sourceFindings.reduce((counts, finding) => {
        counts[finding.severity] += 1;
        return counts;
      }, {
        Critical: 0,
        High: 0,
        Medium: 0,
        Low: 0,
        Informational: 0,
      }),
      byAgent: sourceFindings.reduce((counts, finding) => {
        counts[finding.agentId] += 1;
        return counts;
      }, {
        'code-analyzer': 0,
        'bug-detection': 0,
        'security-analysis': 0,
      }),
    };
    const errors = agentExecutions
      .filter((execution) => execution.status === 'failed')
      .map((execution) => ({
        agentId: execution.agentId,
        code: execution.failureCode ?? 'AGENT_EXECUTION_FAILED',
      }));
    const partialReasons: Array<
      'AGENT_FAILURE' | 'AGENT_PARTIAL' | 'DIFF_INCOMPLETE' | 'ALL_AGENTS_FAILED'
    > = [];
    if (allAgentsFailed) {
      partialReasons.push('ALL_AGENTS_FAILED');
    } else {
      if (agentExecutions.some((execution) => execution.status === 'failed')) {
        partialReasons.push('AGENT_FAILURE');
      }
      if (agentExecutions.some((execution) => execution.status === 'partial')) {
        partialReasons.push('AGENT_PARTIAL');
      }
    }
    if (!input.diff.complete) partialReasons.push('DIFF_INCOMPLETE');

    const execution = reviewOrchestrationExecutionSchema.parse({
      reviewId,
      status,
      startedAt,
      durationMs: Date.now() - startedAtMs,
      repository: input.repository,
      pullRequest: {
        number: input.pullRequest.number,
        title: input.pullRequest.title,
        state: input.pullRequest.state,
        headBranch: input.pullRequest.headBranch,
        baseBranch: input.pullRequest.baseBranch,
      },
      diff: {
        rawRetrievalStatus: input.diff.rawRetrievalStatus,
        parsingStatus: input.diff.parsingStatus,
        complete: input.diff.complete,
        page: input.diff.page,
        perPage: input.diff.perPage,
        totalCount: input.diff.totalCount,
        hasNextPage: input.diff.hasNextPage,
        githubFileLimitReached: input.diff.githubFileLimitReached,
      },
      agentExecutions,
      findings: consolidation.findings,
      findingCounts,
      errors,
      partialReasons,
    });
    progress?.reviewFinished(
      status,
      findingCounts.consolidated,
      execution.durationMs,
      status === 'failed' ? 'ALL_AGENTS_FAILED' : undefined,
    );
    return execution;
  }
}

function parseAgentExecution(agentId: ReviewAgentId, execution: unknown): AgentExecution {
  switch (agentId) {
    case 'code-analyzer':
      return codeAnalyzerExecutionSchema.parse(execution);
    case 'bug-detection':
      return bugDetectionExecutionSchema.parse(execution);
    case 'security-analysis':
      return securityAnalysisExecutionSchema.parse(execution);
  }
}

function toAgentSummary(execution: AgentExecution): ReviewAgentExecution {
  const failureCode = execution.status === 'failed'
    ? sanitizeFailureCode(execution.failureCode)
    : undefined;
  return reviewAgentExecutionSchema.parse({
    agentId: execution.agentId,
    status: execution.status,
    durationMs: execution.durationMs,
    attempts: execution.attempts,
    findingCount: execution.findingCount,
    validFindingCount: execution.validFindingCount,
    invalidFindingCount: execution.invalidFindingCount,
    duplicateFindingCount: 'duplicateFindingCount' in execution
      ? execution.duplicateFindingCount
      : 0,
    ...('rejectionDiagnostics' in execution && execution.rejectionDiagnostics
      ? { rejectionDiagnostics: execution.rejectionDiagnostics }
      : {}),
    ...(failureCode ? { failureCode } : {}),
  });
}

function createFailedSummary(
  agentId: ReviewAgentId,
  durationMs: number,
  failureCode: ReviewAgentExecution['failureCode'],
): ReviewAgentExecution {
  return reviewAgentExecutionSchema.parse({
    agentId,
    status: 'failed',
    durationMs,
    attempts: 0,
    findingCount: 0,
    validFindingCount: 0,
    invalidFindingCount: 0,
    duplicateFindingCount: 0,
    failureCode,
  });
}

function sanitizeFailureCode(value: string | undefined): ReviewAgentExecution['failureCode'] {
  const parsed = reviewFailureCodeSchema.safeParse(value);
  return parsed.success ? parsed.data : 'AGENT_EXECUTION_FAILED';
}
