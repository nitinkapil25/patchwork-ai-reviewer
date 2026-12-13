import { AppError } from '../../utils/errors';
import type { PullRequestFilesPage } from '../types';
import type { ParsedPullRequestFilesResponse } from './diff-types';
import { parsedPullRequestFilesResponseSchema } from './diff-validation';
import { parsePullRequestFiles } from './unified-diff-parser';

const MAX_PARSED_LINES = 50000;
const RESPONSE_BYTES_PER_PARSED_LINE = 512;

export function buildParsedPullRequestFilesResponse(
  rawPage: PullRequestFilesPage,
): ParsedPullRequestFilesResponse {
  const maxResponseBytes = rawPage.limits.maxResponseBytes;
  const maxParsedLineCount = Math.min(
    MAX_PARSED_LINES,
    Math.floor(maxResponseBytes / RESPONSE_BYTES_PER_PARSED_LINE),
  );
  const files = parsePullRequestFiles(rawPage.files, {
    maxTotalLines: maxParsedLineCount,
  });

  enforceSerializedResponseLimit(files, rawPage, maxResponseBytes, maxParsedLineCount);

  const rawStatus = getRawRetrievalStatus(rawPage);
  const parsingSummary = summarizeParsing(
    files,
    rawStatus === 'complete',
    maxParsedLineCount,
  );
  const response: ParsedPullRequestFilesResponse = {
    rawRetrieval: {
      status: rawStatus,
      pagination: rawPage.pagination,
      limits: rawPage.limits,
    },
    parsing: parsingSummary,
    files,
  };
  const validation = parsedPullRequestFilesResponseSchema.safeParse(response);
  if (!validation.success) {
    throw new AppError(
      500,
      'DIFF_PARSE_OUTPUT_INVALID',
      'Parsed Pull Request diff data failed validation',
    );
  }

  return validation.data;
}

function enforceSerializedResponseLimit(
  files: ParsedPullRequestFilesResponse['files'],
  rawPage: PullRequestFilesPage,
  maxResponseBytes: number,
  maxParsedLineCount: number,
): void {
  while (responseByteLength(files, rawPage, maxParsedLineCount) > maxResponseBytes) {
    const file = [...files].reverse().find((candidate) => candidate.hunks.length > 0);
    if (!file) {
      throw new AppError(
        502,
        'GITHUB_RESPONSE_LIMIT_EXCEEDED',
        'Parsed Pull Request diff metadata exceeds the configured response size limit',
      );
    }

    file.hunks = [];
    file.parseStatus = 'resource_limited';
    if (!file.errors.some((error) => error.code === 'PARSED_RESPONSE_LIMIT')) {
      file.errors.push({
        code: 'PARSED_RESPONSE_LIMIT',
        message: 'Parsed hunks were omitted to respect the configured response size limit',
      });
    }
  }
}

function responseByteLength(
  files: ParsedPullRequestFilesResponse['files'],
  rawPage: PullRequestFilesPage,
  maxParsedLineCount: number,
): number {
  const rawStatus = getRawRetrievalStatus(rawPage);
  const summary = summarizeParsing(files, rawStatus === 'complete', maxParsedLineCount);
  const response = {
    success: true,
    data: {
      rawRetrieval: {
        status: rawStatus,
        pagination: rawPage.pagination,
        limits: rawPage.limits,
      },
      parsing: summary,
      files,
    },
  };
  return Buffer.byteLength(JSON.stringify(response), 'utf8');
}

function getRawRetrievalStatus(
  rawPage: PullRequestFilesPage,
): ParsedPullRequestFilesResponse['rawRetrieval']['status'] {
  const knownIncomplete = rawPage.pagination.complete === false
    || rawPage.pagination.hasNextPage === true
    || rawPage.pagination.githubFileLimitReached
    || rawPage.limits.patchesTruncated > 0
    || rawPage.limits.patchesOmittedByResponseLimit > 0
    || rawPage.limits.responseSizeLimitReached
    || rawPage.files.some((file) =>
      !file.patchAvailable || file.patch === null || file.patchTruncated || file.patchOmittedReason !== null);
  if (knownIncomplete) return 'partial';
  return rawPage.pagination.complete === true ? 'complete' : 'unknown';
}

function summarizeParsing(
  files: ParsedPullRequestFilesResponse['files'],
  rawRetrievalComplete: boolean,
  maxParsedLineCount: number,
): ParsedPullRequestFilesResponse['parsing'] {
  const completeFileCount = countFiles(files, 'complete');
  const partialFileCount = countFiles(files, 'partial');
  const malformedFileCount = countFiles(files, 'malformed');
  const unavailableFileCount = countFiles(files, 'unavailable');
  const resourceLimitedFileCount = countFiles(files, 'resource_limited');
  const allFilesParsed = files.every((file) => file.parseStatus === 'complete');
  const allUnavailable = files.length > 0
    && files.every((file) => file.parseStatus === 'unavailable');
  const status = allUnavailable
    ? 'unavailable'
    : allFilesParsed && rawRetrievalComplete
      ? 'complete'
      : 'partial';

  return {
    status,
    fileCount: files.length,
    completeFileCount,
    partialFileCount,
    malformedFileCount,
    unavailableFileCount,
    resourceLimitedFileCount,
    parsedLineCount: files.reduce(
      (count, file) => count + file.hunks.reduce((hunkCount, hunk) => hunkCount + hunk.lines.length, 0),
      0,
    ),
    maxParsedLineCount,
  };
}

function countFiles(
  files: ParsedPullRequestFilesResponse['files'],
  status: ParsedPullRequestFilesResponse['files'][number]['parseStatus'],
): number {
  return files.filter((file) => file.parseStatus === status).length;
}
