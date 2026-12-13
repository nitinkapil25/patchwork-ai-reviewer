import { z } from 'zod';
import { findingFieldsSchema, findingSeveritySchema, findingSideSchema } from '../finding-schema';
import {
  findingRejectionDiagnosticsSchema,
  findingRejectionReasonSchema,
} from '../finding-grounding';

export const CODE_ANALYZER_AGENT_ID = 'code-analyzer';
export { MIN_FINDING_CONFIDENCE as CODE_ANALYZER_MIN_CONFIDENCE } from '../finding-grounding';

export const codeAnalyzerCategorySchema = z.enum([
  'maintainability',
  'readability',
  'structure',
  'duplication',
  'error_handling',
  'performance',
  'fragility',
  'abstraction',
]);

export const codeAnalyzerSeveritySchema = findingSeveritySchema;
export const codeAnalyzerSideSchema = findingSideSchema;

export const codeAnalyzerModelFindingSchema = findingFieldsSchema.extend({
  category: codeAnalyzerCategorySchema,
}).strict();

export const codeAnalyzerModelResponseSchema = z.object({
  findings: z.array(codeAnalyzerModelFindingSchema).max(100),
}).strict();

export const codeAnalyzerFindingSchema = codeAnalyzerModelFindingSchema.extend({
  findingId: z.string().uuid(),
  agentId: z.literal(CODE_ANALYZER_AGENT_ID),
}).strict();

export const codeAnalyzerExecutionSchema = z.object({
  agentId: z.literal(CODE_ANALYZER_AGENT_ID),
  status: z.enum(['complete', 'partial', 'failed']),
  provider: z.string().min(1),
  model: z.string().min(1),
  durationMs: z.number().int().nonnegative(),
  attempts: z.number().int().nonnegative(),
  findingCount: z.number().int().nonnegative(),
  validFindingCount: z.number().int().nonnegative(),
  invalidFindingCount: z.number().int().nonnegative(),
  inputBytes: z.number().int().nonnegative(),
  findings: z.array(codeAnalyzerFindingSchema),
  invalidFindings: z.array(z.object({
    index: z.number().int().nonnegative(),
    reason: findingRejectionReasonSchema,
  }).strict()),
  rejectionDiagnostics: findingRejectionDiagnosticsSchema.optional(),
  failureCode: z.string().min(1).optional(),
}).strict();

export type CodeAnalyzerModelFinding = z.infer<typeof codeAnalyzerModelFindingSchema>;
export type CodeAnalyzerFinding = z.infer<typeof codeAnalyzerFindingSchema>;
export type CodeAnalyzerExecution = z.infer<typeof codeAnalyzerExecutionSchema>;
