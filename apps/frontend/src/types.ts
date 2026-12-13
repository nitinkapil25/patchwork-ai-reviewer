import { z } from 'zod';

export const authenticatedUserSchema = z.object({
  id: z.string().min(1),
  githubUserId: z.number().int().positive(),
  githubLogin: z.string().min(1),
  name: z.string().nullable(),
}).strict();
export type AuthenticatedUser = z.infer<typeof authenticatedUserSchema>;

export const installationSchema = z.object({
  installationId: z.number().int().positive(),
  accountId: z.number().int().positive(),
  accountLogin: z.string().min(1),
  accountType: z.enum(['Organization', 'User', 'Bot']),
  repositorySelection: z.enum(['all', 'selected']),
  status: z.enum(['active', 'suspended', 'deleted']),
  suspendedAt: z.string().nullable().optional(),
  deletedAt: z.string().nullable().optional(),
});

export const integrationStatusSchema = z.object({
  status: z.enum(['healthy', 'degraded']),
  configured: z.boolean(),
  connectivity: z.enum(['connected', 'not_configured', 'degraded']),
  database: z.enum(['connected', 'disconnected']),
});

export const repositorySchema = z.object({
  id: z.number().int().positive(),
  name: z.string().min(1),
  fullName: z.string().min(1),
  owner: z.object({
    id: z.number().int().positive(),
    login: z.string().min(1),
    type: z.enum(['Organization', 'User', 'Bot']),
  }),
  description: z.string().nullable(),
  defaultBranch: z.string().nullable(),
  visibility: z.enum(['public', 'private', 'internal']),
  language: z.string().nullable(),
  isArchived: z.boolean(),
});

export const repositoryPageSchema = z.object({
  repositories: z.array(repositorySchema),
  pagination: z.object({
    page: z.number().int().positive(),
    perPage: z.number().int().positive(),
    totalCount: z.number().int().nonnegative().nullable(),
    hasNextPage: z.boolean().nullable(),
    sourcePagesScanned: z.number().int().nonnegative(),
  }),
});

export const pullRequestSchema = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  body: z.string().nullable(),
  state: z.enum(['open', 'closed']),
  author: z.object({
    id: z.number().int().positive(),
    login: z.string().min(1),
    type: z.string().nullable(),
  }).nullable(),
  head: z.object({ branch: z.string(), sha: z.string() }),
  base: z.object({ branch: z.string(), sha: z.string() }),
  createdAt: z.string(),
  updatedAt: z.string(),
  closedAt: z.string().nullable(),
  mergedAt: z.string().nullable(),
  draft: z.boolean(),
  merged: z.boolean().nullable(),
  mergeable: z.boolean().nullable(),
  additions: z.number().int().nonnegative().nullable(),
  deletions: z.number().int().nonnegative().nullable(),
  changedFiles: z.number().int().nonnegative().nullable(),
  repository: z.object({
    id: z.number().int().positive(),
    name: z.string(),
    fullName: z.string(),
    htmlUrl: z.string().url(),
  }),
  htmlUrl: z.string().url(),
  labels: z.array(z.object({
    name: z.string(),
    color: z.string().nullable(),
  })),
  assignees: z.array(z.object({
    id: z.number().int().positive(),
    login: z.string(),
  })),
});

export const pullRequestPageSchema = z.object({
  pullRequests: z.array(pullRequestSchema),
  pagination: z.object({
    page: z.number().int().positive(),
    perPage: z.number().int().positive(),
    totalCount: z.null(),
    hasNextPage: z.boolean(),
  }),
});

export const pullRequestDetailSchema = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  body: z.string().nullable(),
  state: z.enum(['open', 'closed']),
  author: z.object({
    id: z.number().int().positive(),
    login: z.string().min(1),
    type: z.string().nullable(),
  }).nullable(),
  head: z.object({ branch: z.string(), sha: z.string() }),
  base: z.object({ branch: z.string(), sha: z.string() }),
  createdAt: z.string(),
  updatedAt: z.string(),
  closedAt: z.string().nullable(),
  mergedAt: z.string().nullable(),
  draft: z.boolean(),
  merged: z.boolean().nullable(),
  mergeable: z.boolean().nullable(),
  additions: z.number().int().nonnegative().nullable(),
  deletions: z.number().int().nonnegative().nullable(),
  changedFiles: z.number().int().nonnegative().nullable(),
  repository: z.object({
    id: z.number().int().positive(),
    name: z.string(),
    fullName: z.string(),
    htmlUrl: z.string().url(),
  }),
  htmlUrl: z.string().url(),
  labels: z.array(z.object({
    name: z.string(),
    color: z.string().nullable(),
  })),
  assignees: z.array(z.object({
    id: z.number().int().positive(),
    login: z.string(),
  })),
});

export const agentIdSchema = z.enum([
  'code-analyzer',
  'bug-detection',
  'security-analysis',
]);
export const reviewStatusSchema = z.enum(['complete', 'partial', 'failed']);
export const findingSeveritySchema = z.enum([
  'Critical',
  'High',
  'Medium',
  'Low',
  'Informational',
]);

export const findingRejectionDiagnosticsSchema = z.object({
  reportedCount: z.number().int().nonnegative(),
  acceptedCount: z.number().int().nonnegative(),
  rejectedCount: z.number().int().nonnegative(),
  duplicateCount: z.number().int().nonnegative(),
  rejections: z.array(z.object({
    findingIndex: z.number().int().nonnegative(),
    stage: z.enum(['output_parsing', 'schema_validation', 'grounding_validation']),
    parserFailure: z.enum([
      'ENTRY_ISOLATION_FAILURE',
      'INVALID_ENTRY_JSON',
      'MALFORMED_TRAILING_RESPONSE',
    ]).optional(),
    reason: z.enum([
      'FILE_NOT_IN_PULL_REQUEST',
      'LINE_NOT_IN_CHANGED_DIFF',
      'SIDE_DOES_NOT_MATCH_LINE',
      'EVIDENCE_NOT_IN_LINE',
      'CONFIDENCE_BELOW_THRESHOLD',
      'INVALID_MODEL_FINDING',
    ]),
    schemaIssues: z.array(z.object({
      field: z.enum([
        'category',
        'severity',
        'title',
        'description',
        'reasoningSummary',
        'filePath',
        'lineNumber',
        'side',
        'confidence',
        'suggestedImprovement',
        'evidence',
        'unknown',
      ]),
      code: z.enum([
        'invalid_type',
        'invalid_value',
        'invalid_format',
        'too_small',
        'too_big',
        'unrecognized_keys',
        'custom',
        'unknown',
      ]),
    })),
  })),
});

export const findingSchema = z.object({
  agentId: agentIdSchema,
  findingId: z.string().uuid(),
  category: z.string().min(1),
  severity: findingSeveritySchema,
  title: z.string(),
  description: z.string(),
  reasoningSummary: z.string(),
  filePath: z.string(),
  lineNumber: z.number().int().positive(),
  side: z.enum(['LEFT', 'RIGHT']),
  confidence: z.number().min(0).max(1),
  evidence: z.string(),
  suggestedImprovement: z.string().nullable().optional(),
  securityImpact: z.string().optional(),
  attackSurface: z.string().nullable().optional(),
  suggestedRemediation: z.string().nullable().optional(),
  cweIds: z.array(z.string()).optional(),
});

export const agentExecutionSchema = z.object({
  agentId: agentIdSchema,
  status: reviewStatusSchema,
  durationMs: z.number().int().nonnegative(),
  attempts: z.number().int().nonnegative(),
  findingCount: z.number().int().nonnegative(),
  validFindingCount: z.number().int().nonnegative(),
  invalidFindingCount: z.number().int().nonnegative(),
  duplicateFindingCount: z.number().int().nonnegative(),
  rejectionDiagnostics: findingRejectionDiagnosticsSchema.optional(),
  failureCode: z.string().optional(),
});

const findingCountsSchema = z.object({
  agentReported: z.number().int().nonnegative(),
  consolidated: z.number().int().nonnegative(),
  invalid: z.number().int().nonnegative(),
  duplicates: z.object({
    withinAgents: z.number().int().nonnegative(),
    acrossAgents: z.number().int().nonnegative(),
    total: z.number().int().nonnegative(),
  }),
  bySeverity: z.record(findingSeveritySchema, z.number().int().nonnegative()),
  byAgent: z.record(agentIdSchema, z.number().int().nonnegative()),
});

export const reviewExecutionSchema = z.object({
  reviewId: z.string().uuid(),
  status: reviewStatusSchema,
  startedAt: z.string().datetime(),
  durationMs: z.number().int().nonnegative(),
  repository: z.object({ fullName: z.string().min(1) }),
  pullRequest: z.object({
    number: z.number().int().positive(),
    title: z.string(),
    state: z.enum(['open', 'closed']),
    headBranch: z.string(),
    baseBranch: z.string(),
  }),
  diff: z.object({
    rawRetrievalStatus: z.enum(['complete', 'partial', 'unknown']),
    parsingStatus: z.enum(['complete', 'partial', 'unavailable']),
    complete: z.boolean(),
    page: z.number().int().positive(),
    perPage: z.number().int().positive(),
    totalCount: z.number().int().nonnegative().nullable(),
    hasNextPage: z.boolean().nullable(),
    githubFileLimitReached: z.boolean(),
  }),
  agentExecutions: z.array(agentExecutionSchema).length(3),
  findings: z.array(z.object({
    representative: findingSchema,
    sourceFindings: z.array(findingSchema).min(1),
    reportedBy: z.array(agentIdSchema).min(1),
    duplicateCount: z.number().int().nonnegative(),
  })),
  findingCounts: findingCountsSchema,
  errors: z.array(z.object({
    agentId: agentIdSchema,
    code: z.string(),
  })),
  partialReasons: z.array(z.string()),
});

export const reviewHistorySummarySchema = z.object({
  reviewId: z.string().uuid(),
  repository: z.object({ fullName: z.string().min(1) }).strict(),
  pullRequest: z.object({
    number: z.number().int().positive(),
    title: z.string(),
  }).strict(),
  status: reviewStatusSchema,
  completedAt: z.string().datetime(),
  durationMs: z.number().int().nonnegative(),
  findingCount: z.number().int().nonnegative(),
}).strict();

export const reviewHistoryRecordSchema = z.object({
  reviewId: z.string().uuid(),
  schemaVersion: z.number().int().positive(),
  installationId: z.number().int().positive(),
  repository: z.object({ fullName: z.string().min(1) }).strict(),
  pullRequest: z.object({
    number: z.number().int().positive(),
    title: z.string(),
  }).strict(),
  status: reviewStatusSchema,
  completedAt: z.string().datetime(),
  durationMs: z.number().int().nonnegative(),
  findingCount: z.number().int().nonnegative(),
  execution: reviewExecutionSchema,
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
}).strict().superRefine((record, context) => {
  if (record.execution.reviewId !== record.reviewId
    || record.execution.status !== record.status
    || record.execution.repository.fullName !== record.repository.fullName
    || record.execution.pullRequest.number !== record.pullRequest.number
    || record.execution.pullRequest.title !== record.pullRequest.title
    || record.execution.durationMs !== record.durationMs
    || record.execution.findingCounts.consolidated !== record.findingCount) {
    context.addIssue({
      code: 'custom',
      message: 'Review-history metadata does not match the saved execution.',
    });
  }
});

export type InstallationStatus = z.infer<typeof installationSchema>['status'];
export type Visibility = z.infer<typeof repositorySchema>['visibility'];
export type PullRequestState = 'open' | 'closed' | 'all';
export type ReviewStatus = z.infer<typeof reviewStatusSchema>;
export type FindingSeverity = z.infer<typeof findingSeveritySchema>;
export type AgentId = z.infer<typeof agentIdSchema>;
export type FindingRejectionDiagnostics = z.infer<typeof findingRejectionDiagnosticsSchema>;
export type GitHubInstallation = z.infer<typeof installationSchema>;
export type IntegrationStatus = z.infer<typeof integrationStatusSchema>;
export type Repository = z.infer<typeof repositorySchema>;
export type RepositoryPage = z.infer<typeof repositoryPageSchema>;
export type PullRequest = z.infer<typeof pullRequestSchema>;
export type PullRequestPage = z.infer<typeof pullRequestPageSchema>;
export type PullRequestDetail = z.infer<typeof pullRequestDetailSchema>;
export type AgentExecution = z.infer<typeof agentExecutionSchema>;
export type Finding = z.infer<typeof findingSchema>;
export type ConsolidatedFinding = z.infer<typeof reviewExecutionSchema>['findings'][number];
export type ReviewExecution = z.infer<typeof reviewExecutionSchema>;
export type ReviewHistorySummary = z.infer<typeof reviewHistorySummarySchema>;
export type ReviewHistoryRecord = z.infer<typeof reviewHistoryRecordSchema>;
