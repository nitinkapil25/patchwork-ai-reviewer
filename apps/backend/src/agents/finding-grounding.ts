import { z } from 'zod';
import type { Logger } from 'pino';
import type { ReviewAgentInput } from './review-input';
import type { FindingReference } from './finding-schema';

export const MIN_FINDING_CONFIDENCE = 0.6;

export const findingRejectionReasonSchema = z.enum([
  'FILE_NOT_IN_PULL_REQUEST',
  'LINE_NOT_IN_CHANGED_DIFF',
  'SIDE_DOES_NOT_MATCH_LINE',
  'EVIDENCE_NOT_IN_LINE',
  'CONFIDENCE_BELOW_THRESHOLD',
  'SENSITIVE_CREDENTIAL_CONTENT',
  'INVALID_MODEL_FINDING',
]);

export type FindingRejectionReason = z.infer<typeof findingRejectionReasonSchema>;

export const findingRejectionStageSchema = z.enum([
  'output_parsing',
  'schema_validation',
  'grounding_validation',
]);

export const parserFailureClassificationSchema = z.enum([
  'ENTRY_ISOLATION_FAILURE',
  'INVALID_ENTRY_JSON',
  'MALFORMED_TRAILING_RESPONSE',
]);

const schemaIssueFieldSchema = z.enum([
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
]);

const schemaIssueCodeSchema = z.enum([
  'invalid_type',
  'invalid_value',
  'invalid_format',
  'too_small',
  'too_big',
  'unrecognized_keys',
  'custom',
  'unknown',
]);

export const findingRejectionDiagnosticSchema = z.object({
  findingIndex: z.number().int().nonnegative(),
  stage: findingRejectionStageSchema,
  reason: findingRejectionReasonSchema,
  parserFailure: parserFailureClassificationSchema.optional(),
  schemaIssues: z.array(z.object({
    field: schemaIssueFieldSchema,
    code: schemaIssueCodeSchema,
  }).strict()).max(24),
}).strict();

export const findingRejectionDiagnosticsSchema = z.object({
  reportedCount: z.number().int().nonnegative(),
  acceptedCount: z.number().int().nonnegative(),
  rejectedCount: z.number().int().nonnegative(),
  duplicateCount: z.number().int().nonnegative(),
  rejections: z.array(findingRejectionDiagnosticSchema).max(100),
}).strict().superRefine((diagnostics, context) => {
  if (diagnostics.reportedCount !== diagnostics.acceptedCount
    + diagnostics.rejectedCount
    + diagnostics.duplicateCount) {
    context.addIssue({
      code: 'custom',
      path: ['reportedCount'],
      message: 'Reported count must account for accepted, rejected, and duplicate findings',
    });
  }
  if (diagnostics.rejectedCount !== diagnostics.rejections.length) {
    context.addIssue({
      code: 'custom',
      path: ['rejectedCount'],
      message: 'Rejected count must match the diagnostics entries',
    });
  }
});

export type FindingRejectionDiagnostic = z.infer<typeof findingRejectionDiagnosticSchema>;
export type FindingRejectionDiagnostics = z.infer<typeof findingRejectionDiagnosticsSchema>;

const schemaIssueFields = new Set(schemaIssueFieldSchema.options);

export function summarizeSchemaIssues(
  issues: ReadonlyArray<{ code: string; path: readonly PropertyKey[] }>,
): FindingRejectionDiagnostic['schemaIssues'] {
  return issues.slice(0, 24).map((issue) => {
    const firstField = issue.path.find((part): part is string => typeof part === 'string');
    const parsedField = firstField ? schemaIssueFieldSchema.safeParse(firstField) : undefined;
    const field = parsedField?.success && schemaIssueFields.has(parsedField.data)
      ? parsedField.data
      : 'unknown';
    const code = schemaIssueCodeSchema.safeParse(issue.code);
    return {
      field,
      code: code.success ? code.data : 'unknown',
    };
  });
}

export function logFindingRejectionDiagnostics(
  logger: Logger | undefined,
  agentName: string,
  diagnostics: FindingRejectionDiagnostics,
): void {
  if (!logger) return;

  for (const rejection of diagnostics.rejections) {
    logger.warn({
      agentName,
      findingIndex: rejection.findingIndex,
      rejectionStage: rejection.stage,
      rejectionReason: rejection.reason,
      ...(rejection.parserFailure ? { parserFailure: rejection.parserFailure } : {}),
      schemaIssues: rejection.schemaIssues,
    }, 'AI finding rejected');
  }

  logger.info({
    agentName,
    reportedCount: diagnostics.reportedCount,
    acceptedCount: diagnostics.acceptedCount,
    rejectedCount: diagnostics.rejectedCount,
    duplicateCount: diagnostics.duplicateCount,
  }, 'AI finding validation summary');
}

export function validateFindingGrounding(
  finding: FindingReference,
  input: ReviewAgentInput,
): FindingRejectionReason | null {
  if (finding.confidence < MIN_FINDING_CONFIDENCE) {
    return 'CONFIDENCE_BELOW_THRESHOLD';
  }

  const file = input.diff.files.find((candidate) => candidate.filename === finding.filePath);
  if (!file) return 'FILE_NOT_IN_PULL_REQUEST';

  const changedLines = file.hunks
    .flatMap((hunk) => hunk.lines)
    .filter((candidate) =>
      candidate.isChanged
      && candidate.commentable
      && candidate.commentLineNumber === finding.lineNumber);
  if (changedLines.length === 0) return 'LINE_NOT_IN_CHANGED_DIFF';
  const line = changedLines.find((candidate) => candidate.commentSide === finding.side);
  if (!line) return 'SIDE_DOES_NOT_MATCH_LINE';

  if (line.type === 'addition' && finding.side !== 'RIGHT') {
    return 'SIDE_DOES_NOT_MATCH_LINE';
  }
  if (line.type === 'deletion' && finding.side !== 'LEFT') {
    return 'SIDE_DOES_NOT_MATCH_LINE';
  }
  if (!line.content.includes(finding.evidence)) {
    return 'EVIDENCE_NOT_IN_LINE';
  }

  return null;
}
