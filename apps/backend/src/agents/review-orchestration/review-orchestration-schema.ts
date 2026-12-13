import { z } from 'zod';
import { bugDetectionFindingSchema } from '../bug-detection/bug-detection-schema';
import { codeAnalyzerFindingSchema } from '../code-analyzer/code-analyzer-schema';
import { findingSeveritySchema } from '../finding-schema';
import { findingRejectionDiagnosticsSchema } from '../finding-grounding';
import { securityAnalysisFindingSchema } from '../security-analysis/security-analysis-schema';

export const REVIEW_AGENT_IDS = [
  'code-analyzer',
  'bug-detection',
  'security-analysis',
] as const;

export const reviewAgentIdSchema = z.enum(REVIEW_AGENT_IDS);

export const reviewAgentFindingSchema = z.union([
  codeAnalyzerFindingSchema,
  bugDetectionFindingSchema,
  securityAnalysisFindingSchema,
]);

export const reviewFailureCodeSchema = z.enum([
  'AI_INPUT_LIMIT_EXCEEDED',
  'AI_OUTPUT_INVALID',
  'AI_PROVIDER_NOT_CONFIGURED',
  'AI_PROVIDER_RATE_LIMITED',
  'AI_PROVIDER_TIMEOUT',
  'AI_PROVIDER_UNAVAILABLE',
  'AI_PROVIDER_INVALID_RESPONSE',
  'AI_PROVIDER_REJECTED',
  'AGENT_EXECUTION_FAILED',
  'AGENT_EXECUTION_INVALID',
]);

export const reviewAgentExecutionSchema = z.object({
  agentId: reviewAgentIdSchema,
  status: z.enum(['complete', 'partial', 'failed']),
  durationMs: z.number().int().nonnegative(),
  attempts: z.number().int().nonnegative(),
  findingCount: z.number().int().nonnegative(),
  validFindingCount: z.number().int().nonnegative(),
  invalidFindingCount: z.number().int().nonnegative(),
  duplicateFindingCount: z.number().int().nonnegative(),
  rejectionDiagnostics: findingRejectionDiagnosticsSchema.optional(),
  failureCode: reviewFailureCodeSchema.optional(),
}).strict().superRefine((execution, context) => {
  if (execution.status === 'failed' && !execution.failureCode) {
    context.addIssue({
      code: 'custom',
      path: ['failureCode'],
      message: 'Failed agent executions require a sanitized failure code',
    });
  }
  if (execution.status !== 'failed' && execution.failureCode !== undefined) {
    context.addIssue({
      code: 'custom',
      path: ['failureCode'],
      message: 'Successful agent executions cannot have a failure code',
    });
  }
  if (execution.status !== 'failed' && execution.rejectionDiagnostics
    && (execution.rejectionDiagnostics.acceptedCount !== execution.validFindingCount
      || execution.rejectionDiagnostics.rejectedCount !== execution.invalidFindingCount
      || execution.rejectionDiagnostics.duplicateCount !== execution.duplicateFindingCount)) {
    context.addIssue({
      code: 'custom',
      path: ['rejectionDiagnostics'],
      message: 'Finding diagnostics counts must match agent execution counts',
    });
  }
  if (execution.status !== 'failed'
    && execution.findingCount !== execution.validFindingCount
      + execution.invalidFindingCount
      + execution.duplicateFindingCount) {
    context.addIssue({
      code: 'custom',
      path: ['findingCount'],
      message: 'Agent finding counts must account for valid, invalid, and duplicate findings',
    });
  }
});

export const consolidatedReviewFindingSchema = z.object({
  representative: reviewAgentFindingSchema,
  sourceFindings: z.array(reviewAgentFindingSchema).min(1),
  reportedBy: z.array(reviewAgentIdSchema).min(1),
  duplicateCount: z.number().int().nonnegative(),
}).strict().superRefine((finding, context) => {
  if (finding.representative.findingId !== finding.sourceFindings[0]?.findingId) {
    context.addIssue({
      code: 'custom',
      path: ['representative'],
      message: 'The representative must be the first preserved source finding',
    });
  }
  if (finding.duplicateCount !== finding.sourceFindings.length - 1) {
    context.addIssue({
      code: 'custom',
      path: ['duplicateCount'],
      message: 'Duplicate count must match the preserved source findings',
    });
  }

  const sourceAgents = [...new Set(finding.sourceFindings.map((source) => source.agentId))];
  if (new Set(finding.reportedBy).size !== finding.reportedBy.length
    || sourceAgents.length !== finding.reportedBy.length
    || sourceAgents.some((agentId) => !finding.reportedBy.includes(agentId))) {
    context.addIssue({
      code: 'custom',
      path: ['reportedBy'],
      message: 'Reported agents must match source finding provenance',
    });
  }
});

export const reviewDiffSummarySchema = z.object({
  rawRetrievalStatus: z.enum(['complete', 'partial', 'unknown']),
  parsingStatus: z.enum(['complete', 'partial', 'unavailable']),
  complete: z.boolean(),
  page: z.number().int().positive(),
  perPage: z.number().int().positive(),
  totalCount: z.number().int().nonnegative().nullable(),
  hasNextPage: z.boolean().nullable(),
  githubFileLimitReached: z.boolean(),
}).strict();

export const reviewFindingCountsSchema = z.object({
  agentReported: z.number().int().nonnegative(),
  consolidated: z.number().int().nonnegative(),
  invalid: z.number().int().nonnegative(),
  duplicates: z.object({
    withinAgents: z.number().int().nonnegative(),
    acrossAgents: z.number().int().nonnegative(),
    total: z.number().int().nonnegative(),
  }).strict(),
  bySeverity: z.object({
    Critical: z.number().int().nonnegative(),
    High: z.number().int().nonnegative(),
    Medium: z.number().int().nonnegative(),
    Low: z.number().int().nonnegative(),
    Informational: z.number().int().nonnegative(),
  }).strict(),
  byAgent: z.object({
    'code-analyzer': z.number().int().nonnegative(),
    'bug-detection': z.number().int().nonnegative(),
    'security-analysis': z.number().int().nonnegative(),
  }).strict(),
}).strict();

export const reviewOrchestrationExecutionSchema = z.object({
  reviewId: z.string().uuid(),
  status: z.enum(['complete', 'partial', 'failed']),
  startedAt: z.string().datetime(),
  durationMs: z.number().int().nonnegative(),
  repository: z.object({
    fullName: z.string().min(1),
  }).strict(),
  pullRequest: z.object({
    number: z.number().int().positive(),
    title: z.string(),
    state: z.enum(['open', 'closed']),
    headBranch: z.string(),
    baseBranch: z.string(),
  }).strict(),
  diff: reviewDiffSummarySchema,
  agentExecutions: z.array(reviewAgentExecutionSchema).length(REVIEW_AGENT_IDS.length),
  findings: z.array(consolidatedReviewFindingSchema),
  findingCounts: reviewFindingCountsSchema,
  errors: z.array(z.object({
    agentId: reviewAgentIdSchema,
    code: reviewFailureCodeSchema,
  }).strict()),
  partialReasons: z.array(z.enum([
    'AGENT_FAILURE',
    'AGENT_PARTIAL',
    'DIFF_INCOMPLETE',
    'ALL_AGENTS_FAILED',
  ])),
}).strict().superRefine((execution, context) => {
  const agentIds = execution.agentExecutions.map((agent) => agent.agentId);
  if (new Set(agentIds).size !== REVIEW_AGENT_IDS.length
    || REVIEW_AGENT_IDS.some((agentId) => !agentIds.includes(agentId))) {
    context.addIssue({
      code: 'custom',
      path: ['agentExecutions'],
      message: 'Each configured agent must have exactly one execution record',
    });
  }

  const allAgentsFailed = execution.agentExecutions.every((agent) => agent.status === 'failed');
  const allAgentsComplete = execution.agentExecutions.every((agent) => agent.status === 'complete');
  const expectedStatus = allAgentsFailed
    ? 'failed'
    : execution.diff.complete && allAgentsComplete
      ? 'complete'
      : 'partial';
  if (execution.status !== expectedStatus) {
    context.addIssue({
      code: 'custom',
      path: ['status'],
      message: 'Overall status must reflect agent statuses and diff completeness',
    });
  }

  if (execution.findingCounts.consolidated !== execution.findings.length) {
    context.addIssue({
      code: 'custom',
      path: ['findingCounts', 'consolidated'],
      message: 'Consolidated finding count must match returned groups',
    });
  }

  const sourceFindings = execution.findings.flatMap((group) => group.sourceFindings);
  const severityCounts = sourceFindings.reduce((counts, finding) => {
    counts[finding.severity] += 1;
    return counts;
  }, {
    Critical: 0,
    High: 0,
    Medium: 0,
    Low: 0,
    Informational: 0,
  });
  const agentCounts = sourceFindings.reduce((counts, finding) => {
    counts[finding.agentId] += 1;
    return counts;
  }, {
    'code-analyzer': 0,
    'bug-detection': 0,
    'security-analysis': 0,
  });
  const agentReported = execution.agentExecutions.reduce(
    (total, agent) => total + (agent.status === 'failed' ? 0 : agent.validFindingCount),
    0,
  );
  const invalid = execution.agentExecutions.reduce(
    (total, agent) => total + agent.invalidFindingCount,
    0,
  );
  const withinAgentDuplicates = execution.agentExecutions.reduce(
    (total, agent) => total + agent.duplicateFindingCount,
    0,
  );
  const acrossAgentDuplicates = sourceFindings.length - execution.findings.length;
  const expectedAgentCount = (agentId: typeof REVIEW_AGENT_IDS[number]): number => {
    const agent = execution.agentExecutions.find((candidate) => candidate.agentId === agentId);
    return agent?.status === 'failed' ? 0 : agent?.validFindingCount ?? 0;
  };
  const severityCountsMatch = findingSeveritySchema.options.every((severity) =>
    execution.findingCounts.bySeverity[severity] === severityCounts[severity]);
  const countsMatch = execution.findingCounts.agentReported === agentReported
    && execution.findingCounts.invalid === invalid
    && execution.findingCounts.duplicates.withinAgents === withinAgentDuplicates
    && execution.findingCounts.duplicates.acrossAgents === acrossAgentDuplicates
    && execution.findingCounts.duplicates.total === withinAgentDuplicates + acrossAgentDuplicates
    && severityCountsMatch
    && REVIEW_AGENT_IDS.every((agentId) =>
      execution.findingCounts.byAgent[agentId] === agentCounts[agentId]
      && execution.findingCounts.byAgent[agentId] === expectedAgentCount(agentId));
  if (!countsMatch) {
    context.addIssue({
      code: 'custom',
      path: ['findingCounts'],
      message: 'Review finding counts must match the preserved agent findings',
    });
  }

  const expectedErrors = execution.agentExecutions
    .filter((agent) => agent.status === 'failed')
    .map((agent) => ({ agentId: agent.agentId, code: agent.failureCode }));
  if (expectedErrors.length !== execution.errors.length
    || expectedErrors.some((error) =>
      !execution.errors.some((candidate) =>
        candidate.agentId === error.agentId && candidate.code === error.code))) {
    context.addIssue({
      code: 'custom',
      path: ['errors'],
      message: 'Sanitized errors must match failed agent executions',
    });
  }
});

export type ReviewAgentId = z.infer<typeof reviewAgentIdSchema>;
export type ReviewAgentFinding = z.infer<typeof reviewAgentFindingSchema>;
export type ReviewAgentExecution = z.infer<typeof reviewAgentExecutionSchema>;
export type ConsolidatedReviewFinding = z.infer<typeof consolidatedReviewFindingSchema>;
export type ReviewOrchestrationExecution = z.infer<typeof reviewOrchestrationExecutionSchema>;
