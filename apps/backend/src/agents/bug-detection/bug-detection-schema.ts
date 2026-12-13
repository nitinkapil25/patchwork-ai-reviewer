import { z } from 'zod';
import type { LlmResponseSchema } from '../../ai/llm-provider';
import {
  findingFieldsSchema,
  findingSeveritySchema,
  findingSideSchema,
} from '../finding-schema';
import {
  findingRejectionDiagnosticsSchema,
  findingRejectionReasonSchema,
} from '../finding-grounding';

export const BUG_DETECTION_AGENT_ID = 'bug-detection';

export const bugDetectionCategorySchema = z.enum([
  'logic_error',
  'data_handling',
  'runtime_error',
  'null_handling',
  'async_behavior',
  'race_condition',
  'api_usage',
  'state_management',
  'edge_case',
  'control_flow',
  'error_handling',
  'regression',
  'resource_management',
]);

const bugDetectionStructuredFindingSchema = {
  type: 'OBJECT',
  properties: {
    category: { type: 'STRING', enum: [...bugDetectionCategorySchema.options] },
    severity: { type: 'STRING', enum: [...findingSeveritySchema.options] },
    title: { type: 'STRING' },
    description: { type: 'STRING' },
    reasoningSummary: { type: 'STRING' },
    filePath: { type: 'STRING' },
    lineNumber: { type: 'INTEGER' },
    side: { type: 'STRING', enum: [...findingSideSchema.options] },
    confidence: { type: 'NUMBER' },
    suggestedImprovement: { type: 'STRING', nullable: true },
    evidence: { type: 'STRING' },
  },
  required: [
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
  ],
  propertyOrdering: [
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
  ],
} satisfies LlmResponseSchema;

export const bugDetectionStructuredResponseSchema = {
  type: 'OBJECT',
  properties: {
    findings: {
      type: 'ARRAY',
      items: bugDetectionStructuredFindingSchema,
    },
  },
  required: ['findings'],
  propertyOrdering: ['findings'],
} satisfies LlmResponseSchema;

export const bugDetectionModelFindingSchema = findingFieldsSchema.extend({
  category: bugDetectionCategorySchema,
}).strict();

export const bugDetectionModelResponseSchema = z.object({
  findings: z.array(bugDetectionModelFindingSchema).max(100),
}).strict();

export const bugDetectionFindingSchema = bugDetectionModelFindingSchema.extend({
  findingId: z.string().uuid(),
  agentId: z.literal(BUG_DETECTION_AGENT_ID),
}).strict();

export const bugDetectionExecutionSchema = z.object({
  agentId: z.literal(BUG_DETECTION_AGENT_ID),
  status: z.enum(['complete', 'partial', 'failed']),
  provider: z.string().min(1),
  model: z.string().min(1),
  durationMs: z.number().int().nonnegative(),
  attempts: z.number().int().nonnegative(),
  findingCount: z.number().int().nonnegative(),
  validFindingCount: z.number().int().nonnegative(),
  invalidFindingCount: z.number().int().nonnegative(),
  duplicateFindingCount: z.number().int().nonnegative(),
  inputBytes: z.number().int().nonnegative(),
  findings: z.array(bugDetectionFindingSchema),
  invalidFindings: z.array(z.object({
    index: z.number().int().nonnegative(),
    reason: findingRejectionReasonSchema,
  }).strict()),
  rejectionDiagnostics: findingRejectionDiagnosticsSchema.optional(),
  failureCode: z.string().min(1).optional(),
}).strict().superRefine((execution, context) => {
  if (execution.validFindingCount !== execution.findings.length) {
    context.addIssue({
      code: 'custom',
      path: ['validFindingCount'],
      message: 'Valid finding count must match returned findings',
    });
  }
  if (execution.invalidFindingCount !== execution.invalidFindings.length) {
    context.addIssue({
      code: 'custom',
      path: ['invalidFindingCount'],
      message: 'Invalid finding count must match rejected finding records',
    });
  }
  if (execution.status !== 'failed'
    && execution.findingCount !== execution.validFindingCount
      + execution.invalidFindingCount
      + execution.duplicateFindingCount) {
    context.addIssue({
      code: 'custom',
      path: ['findingCount'],
      message: 'Finding counts must account for accepted, invalid and duplicate findings',
    });
  }
  if (execution.status === 'failed' && !execution.failureCode) {
    context.addIssue({
      code: 'custom',
      path: ['failureCode'],
      message: 'Failed executions require a safe failure code',
    });
  }
  if (execution.status !== 'failed' && execution.failureCode !== undefined) {
    context.addIssue({
      code: 'custom',
      path: ['failureCode'],
      message: 'Successful or partial executions cannot have a failure code',
    });
  }
});

export type BugDetectionModelFinding = z.infer<typeof bugDetectionModelFindingSchema>;
export type BugDetectionExecution = z.infer<typeof bugDetectionExecutionSchema>;
