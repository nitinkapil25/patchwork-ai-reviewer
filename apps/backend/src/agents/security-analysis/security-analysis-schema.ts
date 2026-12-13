import { z } from 'zod';
import { findingFieldsSchema } from '../finding-schema';
import { findingRejectionReasonSchema } from '../finding-grounding';

export const SECURITY_ANALYSIS_AGENT_ID = 'security-analysis';

export const securityCategorySchema = z.enum([
  'injection',
  'cross_site_scripting',
  'authentication',
  'authorization',
  'idor',
  'ssrf',
  'path_traversal',
  'file_upload',
  'sensitive_data_exposure',
  'hardcoded_secret',
  'cryptography',
  'input_validation',
  'csrf',
  'deserialization',
  'session_management',
  'security_misconfiguration',
  'trust_boundary',
  'security_error_handling',
  'security_race_condition',
  'dependency_or_api',
]);

export const cweIdentifierSchema = z.string()
  .regex(/^CWE-[1-9]\d{0,4}$/, 'CWE identifiers must use canonical CWE-<number> format');

export const securityAnalysisModelFindingSchema = findingFieldsSchema
  .omit({ suggestedImprovement: true })
  .extend({
    category: securityCategorySchema,
    securityImpact: z.string().trim().min(1).max(1500),
    attackSurface: z.string().trim().max(1000).nullable(),
    suggestedRemediation: z.string().trim().max(1500).nullable(),
    cweIds: z.array(cweIdentifierSchema).max(5),
  })
  .strict()
  .superRefine((finding, context) => {
    if (new Set(finding.cweIds).size !== finding.cweIds.length) {
      context.addIssue({
        code: 'custom',
        path: ['cweIds'],
        message: 'CWE identifiers must not contain duplicates',
      });
    }
  });

export const securityAnalysisModelResponseSchema = z.object({
  findings: z.array(securityAnalysisModelFindingSchema).max(100),
}).strict();

export const securityAnalysisFindingSchema = securityAnalysisModelFindingSchema.extend({
  findingId: z.string().uuid(),
  agentId: z.literal(SECURITY_ANALYSIS_AGENT_ID),
}).strict();

export const securityAnalysisExecutionSchema = z.object({
  agentId: z.literal(SECURITY_ANALYSIS_AGENT_ID),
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
  findings: z.array(securityAnalysisFindingSchema),
  invalidFindings: z.array(z.object({
    index: z.number().int().nonnegative(),
    reason: findingRejectionReasonSchema,
  }).strict()),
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

export type SecurityAnalysisModelFinding = z.infer<typeof securityAnalysisModelFindingSchema>;
export type SecurityAnalysisExecution = z.infer<typeof securityAnalysisExecutionSchema>;
