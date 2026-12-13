import type { PullRequestFile } from '../types';
import { createLineMapping } from './line-mapping';
import type {
  DiffLineRange,
  DiffLineType,
  ParsedDiffHunk,
  ParsedDiffLine,
  ParsedPullRequestFile,
} from './diff-types';

const HUNK_HEADER_PATTERN = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: .*)?$/;

interface ParsedHunkHeader {
  header: string;
  oldRange: DiffLineRange;
  newRange: DiffLineRange;
}

interface HunkBuilder {
  hunk: ParsedDiffHunk;
  oldRange: DiffLineRange;
  newRange: DiffLineRange;
  oldLinesSeen: number;
  newLinesSeen: number;
  invalid: boolean;
}

interface PatchLine {
  text: string;
  number: number;
  terminated: boolean;
}

interface ParsedFileResult {
  file: ParsedPullRequestFile;
  parsedLineCount: number;
}

export function parseHunkHeader(
  header: string,
): { success: true; data: ParsedHunkHeader } | { success: false } {
  const match = HUNK_HEADER_PATTERN.exec(header);
  if (!match) return { success: false };

  const oldRange = {
    start: Number(match[1]),
    count: match[2] === undefined ? 1 : Number(match[2]),
  };
  const newRange = {
    start: Number(match[3]),
    count: match[4] === undefined ? 1 : Number(match[4]),
  };

  if (!isValidRange(oldRange) || !isValidRange(newRange)) {
    return { success: false };
  }

  return {
    success: true,
    data: { header, oldRange, newRange },
  };
}

export function parsePullRequestFiles(
  files: readonly PullRequestFile[],
  options: { maxTotalLines: number },
): ParsedPullRequestFile[] {
  const maxTotalLines = Number.isSafeInteger(options.maxTotalLines)
    ? Math.max(0, options.maxTotalLines)
    : 0;
  let parsedLines = 0;
  let parsedHunks = 0;

  return files.map((file) => {
    const remainingLines = Math.max(0, maxTotalLines - parsedLines);
    const remainingHunks = Math.max(0, maxTotalLines - parsedHunks);
    const result = parsePullRequestFile(file, remainingLines, remainingHunks);
    parsedLines += result.parsedLineCount;
    parsedHunks += result.file.hunks.length;
    return result.file;
  });
}

function parsePullRequestFile(
  file: PullRequestFile,
  maxLines: number,
  maxHunks: number,
): ParsedFileResult {
  const parsedFile = createParsedFile(file);
  if (file.isBinary === true) {
    parsedFile.parseStatus = 'unavailable';
    addError(parsedFile, 'BINARY_PATCH_UNAVAILABLE', 'GitHub identified this file as binary');
    return { file: parsedFile, parsedLineCount: 0 };
  }

  if (file.patch === null) {
    if (file.patchOmittedReason === 'not_provided_by_github') {
      parsedFile.parseStatus = 'unavailable';
      addError(parsedFile, 'PATCH_NOT_PROVIDED', 'GitHub did not provide a textual patch');
    } else {
      parsedFile.parseStatus = 'resource_limited';
      addError(parsedFile, 'PATCH_UNAVAILABLE', 'Patch content is unavailable for parsing');
    }
    return { file: parsedFile, parsedLineCount: 0 };
  }

  if (maxHunks === 0) {
    parsedFile.parseStatus = 'resource_limited';
    addError(parsedFile, 'PARSED_HUNK_LIMIT_REACHED', 'The configured parsed-hunk limit was reached');
    return { file: parsedFile, parsedLineCount: 0 };
  }

  if (file.patchTruncated) {
    addError(parsedFile, 'PATCH_TRUNCATED', 'The raw patch was truncated by a resource limit');
  }

  let currentHunk: HunkBuilder | null = null;
  let parsedLineCount = 0;
  let malformedBody = false;
  let sawBinaryMarker = false;
  let sawDiffHeader = false;
  let sawOldFileHeader = false;
  let sawNewFileHeader = false;
  let oldFileHeaderPath: string | null | undefined;
  let resourceLimited = false;

  const finishHunk = () => {
    if (!currentHunk) return;

    const hunk = currentHunk.hunk;
    const countsMatch = currentHunk.oldLinesSeen === currentHunk.oldRange.count
      && currentHunk.newLinesSeen === currentHunk.newRange.count;

    if (!countsMatch && !currentHunk.invalid) {
      if (file.patchTruncated || resourceLimited) {
        hunk.parseStatus = 'partial';
      } else {
        currentHunk.invalid = true;
        addError(parsedFile, 'HUNK_LINE_COUNT_MISMATCH', 'Hunk line counts do not match its header', undefined);
      }
    }

    if (currentHunk.invalid) {
      hunk.parseStatus = 'malformed';
      invalidateHunkMappings(hunk);
    } else if (resourceLimited) {
      hunk.parseStatus = 'resource_limited';
    } else if (!countsMatch) {
      hunk.parseStatus = 'partial';
    } else {
      hunk.parseStatus = 'complete';
    }

    parsedFile.hunks.push(hunk);
    currentHunk = null;
  };

  for (const patchLine of iteratePatchLines(file.patch)) {
    if (file.patchTruncated && !patchLine.terminated) {
      addError(
        parsedFile,
        'TRUNCATED_PATCH_LINE_OMITTED',
        'The final incomplete patch line was excluded from line mapping',
        patchLine.number,
      );
      continue;
    }

    const line = patchLine.text;

    if (sawBinaryMarker && currentHunk === null) continue;

    if (line.startsWith('@@')) {
      finishHunk();
      malformedBody = false;
      if (parsedFile.hunks.length >= maxHunks) {
        resourceLimited = true;
        addError(parsedFile, 'PARSED_HUNK_LIMIT_REACHED', 'The configured parsed-hunk limit was reached', patchLine.number);
        break;
      }

      const parsedHeader = parseHunkHeader(line);
      if (!parsedHeader.success) {
        parsedFile.hunks.push({
          header: line,
          oldRange: null,
          newRange: null,
          lines: [],
          parseStatus: 'malformed',
          noNewlineAtEndOfFile: false,
        });
        addError(parsedFile, 'INVALID_HUNK_HEADER', 'Unified diff hunk header is malformed', patchLine.number);
        malformedBody = true;
        continue;
      }

      const hunk = parsedHeader.data;
      const previousHunk = parsedFile.hunks[parsedFile.hunks.length - 1];
      const overlapsPrevious = previousHunk !== undefined && (
        rangesOverlap(previousHunk.oldRange, hunk.oldRange)
        || rangesOverlap(previousHunk.newRange, hunk.newRange)
        || rangeStartsBefore(previousHunk.oldRange, hunk.oldRange)
        || rangeStartsBefore(previousHunk.newRange, hunk.newRange)
      );
      currentHunk = {
        hunk: {
          header: hunk.header,
          oldRange: hunk.oldRange,
          newRange: hunk.newRange,
          lines: [],
          parseStatus: 'complete',
          noNewlineAtEndOfFile: false,
        },
        oldRange: hunk.oldRange,
        newRange: hunk.newRange,
        oldLinesSeen: 0,
        newLinesSeen: 0,
        invalid: overlapsPrevious,
      };

      if (overlapsPrevious) {
        addError(parsedFile, 'INVALID_HUNK_BOUNDARY', 'Hunk ranges overlap a previous hunk', patchLine.number);
      }

      if (sawOldFileHeader !== sawNewFileHeader) {
        currentHunk.invalid = true;
        addError(parsedFile, 'INCOMPLETE_FILE_HEADERS', 'Unified diff file headers are incomplete', patchLine.number);
      }
      continue;
    }

    if (currentHunk && !malformedBody) {
      if (line === '\\ No newline at end of file') {
        currentHunk.hunk.noNewlineAtEndOfFile = true;
        continue;
      }

      const lineType = getDiffLineType(line);
      if (!lineType) {
        currentHunk.invalid = true;
        malformedBody = true;
        addError(parsedFile, 'UNEXPECTED_HUNK_LINE', 'Unexpected content inside a diff hunk', patchLine.number);
        continue;
      }

      if (parsedLineCount >= maxLines) {
        resourceLimited = true;
        addError(parsedFile, 'PARSED_LINE_LIMIT_REACHED', 'The configured parsed-line limit was reached', patchLine.number);
        break;
      }

      const oldLineNumber = lineType === 'addition' ? null : currentHunk.oldRange.start + currentHunk.oldLinesSeen;
      const newLineNumber = lineType === 'deletion' ? null : currentHunk.newRange.start + currentHunk.newLinesSeen;
      const mapping = createLineMapping(lineType, oldLineNumber, newLineNumber);
      const parsedLine: ParsedDiffLine = {
        type: lineType,
        content: line.slice(1),
        isChanged: lineType !== 'context',
        isInDiff: true,
        ...mapping,
      };
      currentHunk.hunk.lines.push(parsedLine);
      parsedLineCount += 1;

      if (!mapping.commentable) {
        currentHunk.invalid = true;
        addError(parsedFile, 'INVALID_LINE_MAPPING', 'A diff line could not be mapped to a valid file line', patchLine.number);
      }
      if (lineType !== 'addition') currentHunk.oldLinesSeen += 1;
      if (lineType !== 'deletion') currentHunk.newLinesSeen += 1;

      if (
        currentHunk.oldLinesSeen > currentHunk.oldRange.count
        || currentHunk.newLinesSeen > currentHunk.newRange.count
      ) {
        currentHunk.invalid = true;
        addError(parsedFile, 'HUNK_LINE_COUNT_EXCEEDED', 'Hunk contains more lines than its header declares', patchLine.number);
      }
      continue;
    }

    if (malformedBody) continue;

    if (line.startsWith('diff --git ')) {
      if (sawDiffHeader) {
        addError(parsedFile, 'MULTIPLE_FILE_SECTIONS', 'A single file patch contains multiple file sections', patchLine.number);
      }
      sawDiffHeader = true;
      continue;
    }

    if (line.startsWith('Binary files ') || line === 'GIT binary patch') {
      sawBinaryMarker = true;
      parsedFile.isBinary = true;
      addError(parsedFile, 'BINARY_PATCH_UNAVAILABLE', 'GitHub returned a binary patch without line hunks', patchLine.number);
      continue;
    }

    if (line.startsWith('--- ')) {
      sawOldFileHeader = true;
      oldFileHeaderPath = parseFilePathHeader(line);
      continue;
    }
    if (line.startsWith('+++ ')) {
      sawNewFileHeader = true;
      continue;
    }

    if (isRecognizedFileHeader(line)) continue;
    if (line.length === 0) continue;

    addError(parsedFile, 'UNEXPECTED_DIFF_HEADER', 'Unexpected content outside a diff hunk', patchLine.number);
  }

  finishHunk();
  if (file.status !== 'added' && file.previousFilename === null && oldFileHeaderPath) {
    parsedFile.originalFilename = oldFileHeaderPath;
  }
  if (file.status === 'renamed' && file.previousFilename === null && oldFileHeaderPath) {
    parsedFile.rename = { from: oldFileHeaderPath, to: file.filename };
  }
  if (sawOldFileHeader !== sawNewFileHeader) {
    addError(parsedFile, 'INCOMPLETE_FILE_HEADERS', 'Unified diff file headers are incomplete');
  }

  if (sawBinaryMarker && parsedFile.hunks.length === 0) {
    parsedFile.parseStatus = 'unavailable';
    return { file: parsedFile, parsedLineCount };
  }

  if (resourceLimited) {
    parsedFile.parseStatus = 'resource_limited';
    return { file: parsedFile, parsedLineCount };
  }

  if (parsedFile.hunks.some((hunk) => hunk.parseStatus === 'malformed')) {
    parsedFile.parseStatus = 'malformed';
    return { file: parsedFile, parsedLineCount };
  }

  if (parsedFile.errors.some((error) =>
    error.code === 'UNEXPECTED_DIFF_HEADER' || error.code === 'INCOMPLETE_FILE_HEADERS'
      || error.code === 'MULTIPLE_FILE_SECTIONS')) {
    parsedFile.parseStatus = 'malformed';
    return { file: parsedFile, parsedLineCount };
  }

  if (parsedFile.hunks.length === 0) {
    if (file.patchTruncated) {
      parsedFile.parseStatus = 'partial';
      return { file: parsedFile, parsedLineCount };
    }
    parsedFile.parseStatus = 'unavailable';
    addError(parsedFile, 'NO_HUNKS_FOUND', 'No textual diff hunks were present in the patch');
    return { file: parsedFile, parsedLineCount };
  }

  parsedFile.parseStatus = file.patchTruncated
    || parsedFile.hunks.some((hunk) => hunk.parseStatus === 'partial')
    ? 'partial'
    : 'complete';
  return { file: parsedFile, parsedLineCount };
}

function createParsedFile(file: PullRequestFile): ParsedPullRequestFile {
  const originalFilename = file.status === 'added'
    ? null
    : file.previousFilename ?? file.filename;
  const newFilename = file.status === 'removed' ? null : file.filename;
  const rename = file.status === 'renamed' && file.previousFilename
    ? { from: file.previousFilename, to: file.filename }
    : null;
  const { patch: _patch, ...metadata } = file;

  return {
    ...metadata,
    originalFilename,
    newFilename,
    rename,
    hunks: [],
    parseStatus: 'complete',
    errors: [],
  };
}

function* iteratePatchLines(patch: string): Generator<PatchLine> {
  let start = 0;
  let number = 1;

  while (start < patch.length) {
    const end = patch.indexOf('\n', start);
    const terminated = end !== -1;
    const rawLine = terminated ? patch.slice(start, end) : patch.slice(start);
    yield {
      text: rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine,
      number,
      terminated,
    };
    number += 1;
    start = terminated ? end + 1 : patch.length;
  }
}

function getDiffLineType(line: string): DiffLineType | null {
  if (line.startsWith(' ')) return 'context';
  if (line.startsWith('+')) return 'addition';
  if (line.startsWith('-')) return 'deletion';
  return null;
}

function isRecognizedFileHeader(line: string): boolean {
  return line.startsWith('index ')
    || line.startsWith('new file mode ')
    || line.startsWith('deleted file mode ')
    || line.startsWith('old mode ')
    || line.startsWith('new mode ')
    || line.startsWith('similarity index ')
    || line.startsWith('dissimilarity index ')
    || line.startsWith('rename from ')
    || line.startsWith('rename to ')
    || line.startsWith('copy from ')
    || line.startsWith('copy to ');
}

function parseFilePathHeader(line: string): string | null | undefined {
  const rawPath = (line.slice(4).split('\t')[0] ?? '');
  let path = rawPath;

  if (rawPath.startsWith('"')) {
    try {
      path = JSON.parse(rawPath) as string;
    } catch {
      return undefined;
    }
  }

  if (path === '/dev/null') return null;
  const normalizedPath = path.replace(/^[ab]\//, '');
  if (normalizedPath.length === 0 || normalizedPath.length > 4096) return undefined;
  return normalizedPath;
}

function isValidRange(range: DiffLineRange): boolean {
  if (!Number.isSafeInteger(range.start) || !Number.isSafeInteger(range.count) || range.count < 0) {
    return false;
  }
  if (range.count > 0 && range.start < 1) return false;
  return Number.isSafeInteger(range.start + range.count);
}

function rangesOverlap(previous: DiffLineRange | null, current: DiffLineRange): boolean {
  if (!previous) return false;
  return current.start < previous.start + previous.count;
}

function rangeStartsBefore(previous: DiffLineRange | null, current: DiffLineRange): boolean {
  return previous !== null && current.start < previous.start;
}

function invalidateHunkMappings(hunk: ParsedDiffHunk): void {
  for (const line of hunk.lines) {
    const mapping = createLineMapping(line.type, null, null);
    line.oldLineNumber = mapping.oldLineNumber;
    line.newLineNumber = mapping.newLineNumber;
    line.commentLineNumber = mapping.commentLineNumber;
    line.commentable = mapping.commentable;
    line.commentSide = mapping.commentSide;
  }
}

function addError(
  file: ParsedPullRequestFile,
  code: string,
  message: string,
  patchLine?: number,
): void {
  if (file.errors.some((error) => error.code === code)) return;
  const error = patchLine === undefined ? { code, message } : { code, message, patchLine };
  file.errors.push(error);
}
