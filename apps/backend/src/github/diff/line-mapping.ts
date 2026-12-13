import type { DiffLineMapping, DiffLineType } from './diff-types';

export function createLineMapping(
  type: DiffLineType,
  oldLineNumber: number | null,
  newLineNumber: number | null,
): DiffLineMapping {
  if (type === 'addition') {
    const mappedNewLine = isPositiveSafeInteger(newLineNumber) ? newLineNumber : null;
    return {
      oldLineNumber: null,
      newLineNumber: mappedNewLine,
      commentLineNumber: mappedNewLine,
      commentable: mappedNewLine !== null,
      commentSide: mappedNewLine === null ? null : 'RIGHT',
    };
  }

  if (type === 'deletion') {
    const mappedOldLine = isPositiveSafeInteger(oldLineNumber) ? oldLineNumber : null;
    return {
      oldLineNumber: mappedOldLine,
      newLineNumber: null,
      commentLineNumber: mappedOldLine,
      commentable: mappedOldLine !== null,
      commentSide: mappedOldLine === null ? null : 'LEFT',
    };
  }

  const mappedOldLine = isPositiveSafeInteger(oldLineNumber) ? oldLineNumber : null;
  const mappedNewLine = isPositiveSafeInteger(newLineNumber) ? newLineNumber : null;
  const commentable = mappedOldLine !== null && mappedNewLine !== null;

  return {
    oldLineNumber: mappedOldLine,
    newLineNumber: mappedNewLine,
    commentLineNumber: commentable ? mappedNewLine : null,
    commentable,
    commentSide: commentable ? 'RIGHT' : null,
  };
}

function isPositiveSafeInteger(value: number | null): value is number {
  return value !== null && Number.isSafeInteger(value) && value > 0;
}
