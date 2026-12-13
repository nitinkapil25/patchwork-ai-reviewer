import type { PullRequestMetadata } from '../github/types';
import type { ParsedPullRequestFilesResponse } from '../github/diff/diff-types';

export interface ReviewAgentInput {
  repository: {
    fullName: string;
  };
  pullRequest: {
    number: number;
    title: string;
    body: string | null;
    bodyTruncated: boolean;
    state: 'open' | 'closed';
    headBranch: string;
    baseBranch: string;
  };
  diff: {
    rawRetrievalStatus: 'complete' | 'partial' | 'unknown';
    parsingStatus: 'complete' | 'partial' | 'unavailable';
    page: number;
    perPage: number;
    totalCount: number | null;
    hasNextPage: boolean | null;
    githubFileLimitReached: boolean;
    complete: boolean;
    files: Array<{
      filename: string;
      previousFilename: string | null;
      status: string;
      additions: number;
      deletions: number;
      changes: number;
      patchAvailable: boolean;
      patchTruncated: boolean;
      patchOmittedReason: string | null;
      isBinary: boolean | null;
      originalFilename: string | null;
      newFilename: string | null;
      parseStatus: string;
      errors: string[];
      hunks: Array<{
        oldRange: { start: number; count: number } | null;
        newRange: { start: number; count: number } | null;
        parseStatus: string;
        lines: Array<{
          type: string;
          content: string;
          oldLineNumber: number | null;
          newLineNumber: number | null;
          commentLineNumber: number | null;
          commentable: boolean;
          commentSide: 'LEFT' | 'RIGHT' | null;
          isChanged: boolean;
        }>;
      }>;
    }>;
  };
}

const MAX_PULL_REQUEST_BODY_CHARS = 2000;

export function createReviewAgentInput(
  repository: { fullName: string },
  pullRequest: PullRequestMetadata,
  parsedDiff: ParsedPullRequestFilesResponse,
): ReviewAgentInput {
  const body = pullRequest.body;
  const bodyTruncated = body !== null && body.length > MAX_PULL_REQUEST_BODY_CHARS;
  const complete = parsedDiff.rawRetrieval.status === 'complete'
    && parsedDiff.parsing.status === 'complete'
    && parsedDiff.rawRetrieval.pagination.complete === true;

  return {
    repository: { fullName: repository.fullName },
    pullRequest: {
      number: pullRequest.number,
      title: pullRequest.title,
      body: body === null ? null : body.slice(0, MAX_PULL_REQUEST_BODY_CHARS),
      bodyTruncated,
      state: pullRequest.state,
      headBranch: pullRequest.head.branch,
      baseBranch: pullRequest.base.branch,
    },
    diff: {
      rawRetrievalStatus: parsedDiff.rawRetrieval.status,
      parsingStatus: parsedDiff.parsing.status,
      page: parsedDiff.rawRetrieval.pagination.page,
      perPage: parsedDiff.rawRetrieval.pagination.perPage,
      totalCount: parsedDiff.rawRetrieval.pagination.totalCount,
      hasNextPage: parsedDiff.rawRetrieval.pagination.hasNextPage,
      githubFileLimitReached: parsedDiff.rawRetrieval.pagination.githubFileLimitReached,
      complete,
      files: parsedDiff.files.map((file) => ({
        filename: file.filename,
        previousFilename: file.previousFilename,
        status: file.status,
        additions: file.additions,
        deletions: file.deletions,
        changes: file.changes,
        patchAvailable: file.patchAvailable,
        patchTruncated: file.patchTruncated,
        patchOmittedReason: file.patchOmittedReason,
        isBinary: file.isBinary,
        originalFilename: file.originalFilename,
        newFilename: file.newFilename,
        parseStatus: file.parseStatus,
        errors: file.errors.map((error) => error.code),
        hunks: file.hunks.map((hunk) => ({
          oldRange: hunk.oldRange,
          newRange: hunk.newRange,
          parseStatus: hunk.parseStatus,
          lines: hunk.lines.map((line) => ({
            type: line.type,
            content: line.content,
            oldLineNumber: line.oldLineNumber,
            newLineNumber: line.newLineNumber,
            commentLineNumber: line.commentLineNumber,
            commentable: line.commentable,
            commentSide: line.commentSide,
            isChanged: line.isChanged,
          })),
        })),
      })),
    },
  };
}
