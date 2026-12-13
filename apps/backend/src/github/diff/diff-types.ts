import type { PullRequestFile } from '../types';

export type DiffLineType = 'context' | 'addition' | 'deletion';
export type DiffCommentSide = 'LEFT' | 'RIGHT';
export type DiffParseStatus =
  | 'complete'
  | 'partial'
  | 'malformed'
  | 'unavailable'
  | 'resource_limited';

export interface DiffLineMapping {
  oldLineNumber: number | null;
  newLineNumber: number | null;
  commentLineNumber: number | null;
  commentable: boolean;
  commentSide: DiffCommentSide | null;
}

export interface ParsedDiffLine extends DiffLineMapping {
  type: DiffLineType;
  content: string;
  isChanged: boolean;
  isInDiff: true;
}

export interface DiffLineRange {
  start: number;
  count: number;
}

export interface ParsedDiffHunk {
  header: string;
  oldRange: DiffLineRange | null;
  newRange: DiffLineRange | null;
  lines: ParsedDiffLine[];
  parseStatus: 'complete' | 'partial' | 'malformed' | 'resource_limited';
  noNewlineAtEndOfFile: boolean;
}

export interface DiffParseError {
  code: string;
  message: string;
  patchLine?: number;
}

export interface ParsedPullRequestFile extends Omit<PullRequestFile, 'patch'> {
  originalFilename: string | null;
  newFilename: string | null;
  rename: {
    from: string;
    to: string;
  } | null;
  hunks: ParsedDiffHunk[];
  parseStatus: DiffParseStatus;
  errors: DiffParseError[];
}

export interface ParsedPullRequestFilesResponse {
  rawRetrieval: {
    status: 'complete' | 'partial' | 'unknown';
    pagination: {
      page: number;
      perPage: number;
      totalCount: number | null;
      hasNextPage: boolean | null;
      githubFileLimitReached: boolean;
      complete: boolean | null;
    };
    limits: {
      maxFilesPerRequest: number;
      maxPatchBytesPerFile: number;
      maxTotalPatchBytes: number;
      maxResponseBytes: number;
      patchBytesIncluded: number;
      patchesTruncated: number;
      patchesOmittedByResponseLimit: number;
      responseBytes: number;
      responseSizeLimitReached: boolean;
    };
  };
  parsing: {
    status: 'complete' | 'partial' | 'unavailable';
    fileCount: number;
    completeFileCount: number;
    partialFileCount: number;
    malformedFileCount: number;
    unavailableFileCount: number;
    resourceLimitedFileCount: number;
    parsedLineCount: number;
    maxParsedLineCount: number;
  };
  files: ParsedPullRequestFile[];
}
