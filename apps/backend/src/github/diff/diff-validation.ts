import { z } from 'zod';

const lineRangeSchema = z.object({
  start: z.number().int().nonnegative(),
  count: z.number().int().nonnegative(),
});

const parsedDiffLineSchema = z.object({
  type: z.enum(['context', 'addition', 'deletion']),
  content: z.string(),
  oldLineNumber: z.number().int().positive().nullable(),
  newLineNumber: z.number().int().positive().nullable(),
  commentLineNumber: z.number().int().positive().nullable(),
  commentable: z.boolean(),
  commentSide: z.enum(['LEFT', 'RIGHT']).nullable(),
  isChanged: z.boolean(),
  isInDiff: z.literal(true),
}).superRefine((line, context) => {
  if (line.type === 'addition' && line.oldLineNumber !== null) {
    context.addIssue({
      code: 'custom',
      path: ['oldLineNumber'],
      message: 'Added lines cannot map to an original-side line',
    });
  }
  if (line.type === 'deletion' && line.newLineNumber !== null) {
    context.addIssue({
      code: 'custom',
      path: ['newLineNumber'],
      message: 'Deleted lines cannot map to a new-side line',
    });
  }
  if (line.isChanged !== (line.type !== 'context')) {
    context.addIssue({
      code: 'custom',
      path: ['isChanged'],
      message: 'Changed-line status must match the line type',
    });
  }
  if (line.commentable && (
    (line.type === 'addition' && line.commentSide !== 'RIGHT')
    || (line.type === 'deletion' && line.commentSide !== 'LEFT')
    || (line.type === 'context' && line.commentSide !== 'RIGHT')
  )) {
    context.addIssue({
      code: 'custom',
      path: ['commentSide'],
      message: 'Comment side must match the mapped diff line',
    });
  }
  if (line.commentable && (
    (line.commentSide === 'LEFT' && line.commentLineNumber !== line.oldLineNumber)
    || (line.commentSide === 'RIGHT' && line.commentLineNumber !== line.newLineNumber)
  )) {
    context.addIssue({
      code: 'custom',
      path: ['commentLineNumber'],
      message: 'Comment line number must match the selected diff side',
    });
  }
  if (line.commentable !== (line.commentSide !== null)) {
    context.addIssue({
      code: 'custom',
      path: ['commentSide'],
      message: 'Commentability must have a concrete diff side',
    });
  }
  if (line.commentable !== (line.commentLineNumber !== null)) {
    context.addIssue({
      code: 'custom',
      path: ['commentLineNumber'],
      message: 'Commentable lines must have a concrete comment line number',
    });
  }
});

const parsedDiffHunkSchema = z.object({
  header: z.string(),
  oldRange: lineRangeSchema.nullable(),
  newRange: lineRangeSchema.nullable(),
  lines: z.array(parsedDiffLineSchema),
  parseStatus: z.enum(['complete', 'partial', 'malformed', 'resource_limited']),
  noNewlineAtEndOfFile: z.boolean(),
});

const parsedPullRequestFileSchema = z.object({
  filename: z.string().min(1).max(4096),
  previousFilename: z.string().max(4096).nullable(),
  status: z.enum(['added', 'modified', 'removed', 'renamed', 'copied', 'changed', 'unchanged']),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  changes: z.number().int().nonnegative(),
  blobSha: z.string().nullable(),
  contentsUrl: z.string().nullable(),
  rawUrl: z.string().nullable(),
  patchAvailable: z.boolean(),
  patchTruncated: z.boolean(),
  patchOmittedReason: z.enum([
    'not_provided_by_github',
    'per_file_limit',
    'total_limit',
    'response_limit',
  ]).nullable(),
  isBinary: z.boolean().nullable(),
  originalFilename: z.string().max(4096).nullable(),
  newFilename: z.string().max(4096).nullable(),
  rename: z.object({ from: z.string().max(4096), to: z.string().max(4096) }).nullable(),
  hunks: z.array(parsedDiffHunkSchema),
  parseStatus: z.enum(['complete', 'partial', 'malformed', 'unavailable', 'resource_limited']),
  errors: z.array(z.object({
    code: z.string().min(1),
    message: z.string().min(1),
    patchLine: z.number().int().positive().optional(),
  })),
});

export const parsedPullRequestFilesResponseSchema = z.object({
  rawRetrieval: z.object({
    status: z.enum(['complete', 'partial', 'unknown']),
    pagination: z.object({
      page: z.number().int().positive(),
      perPage: z.number().int().positive(),
      totalCount: z.number().int().nonnegative().nullable(),
      hasNextPage: z.boolean().nullable(),
      githubFileLimitReached: z.boolean(),
      complete: z.boolean().nullable(),
    }),
    limits: z.object({
      maxFilesPerRequest: z.number().int().positive(),
      maxPatchBytesPerFile: z.number().int().positive(),
      maxTotalPatchBytes: z.number().int().positive(),
      maxResponseBytes: z.number().int().positive(),
      patchBytesIncluded: z.number().int().nonnegative(),
      patchesTruncated: z.number().int().nonnegative(),
      patchesOmittedByResponseLimit: z.number().int().nonnegative(),
      responseBytes: z.number().int().nonnegative(),
      responseSizeLimitReached: z.boolean(),
    }),
  }),
  parsing: z.object({
    status: z.enum(['complete', 'partial', 'unavailable']),
    fileCount: z.number().int().nonnegative(),
    completeFileCount: z.number().int().nonnegative(),
    partialFileCount: z.number().int().nonnegative(),
    malformedFileCount: z.number().int().nonnegative(),
    unavailableFileCount: z.number().int().nonnegative(),
    resourceLimitedFileCount: z.number().int().nonnegative(),
    parsedLineCount: z.number().int().nonnegative(),
    maxParsedLineCount: z.number().int().nonnegative(),
  }),
  files: z.array(parsedPullRequestFileSchema),
});
