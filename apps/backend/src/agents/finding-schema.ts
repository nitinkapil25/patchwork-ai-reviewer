import { z } from 'zod';

export const findingSeveritySchema = z.enum([
  'Critical',
  'High',
  'Medium',
  'Low',
  'Informational',
]);

export const findingSideSchema = z.enum(['LEFT', 'RIGHT']);

export const findingFieldsSchema = z.object({
  severity: findingSeveritySchema,
  title: z.string().trim().min(1).max(120),
  description: z.string().trim().min(1).max(2000),
  reasoningSummary: z.string().trim().min(1).max(1200),
  filePath: z.string().trim().min(1).max(4096),
  lineNumber: z.number().int().positive(),
  side: findingSideSchema,
  confidence: z.number().min(0).max(1),
  suggestedImprovement: z.string().trim().max(1500).nullable(),
  evidence: z.string().trim().min(1).max(400),
}).strict();

export type FindingFields = z.infer<typeof findingFieldsSchema>;
export type FindingReference = Pick<
  FindingFields,
  'filePath' | 'lineNumber' | 'side' | 'confidence' | 'evidence'
>;
