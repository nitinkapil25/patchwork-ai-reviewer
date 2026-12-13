import assert from 'node:assert/strict';
import test from 'node:test';
import type { PullRequestFile } from '../types';
import { createLineMapping } from './line-mapping';
import { parseHunkHeader, parsePullRequestFiles } from './unified-diff-parser';

function createFile(overrides: Partial<PullRequestFile> = {}): PullRequestFile {
  return {
    filename: 'src/example.ts',
    previousFilename: null,
    status: 'modified',
    additions: 1,
    deletions: 1,
    changes: 2,
    blobSha: 'a'.repeat(40),
    contentsUrl: 'https://api.github.com/repos/octo/repo/contents/src/example.ts',
    rawUrl: 'https://github.com/octo/repo/raw/main/src/example.ts',
    patch: '@@ -1 +1 @@\n-old\n+new\n',
    patchAvailable: true,
    patchTruncated: false,
    patchOmittedReason: null,
    isBinary: null,
    ...overrides,
  };
}

test('unified diff hunk headers', async (t) => {
  await t.test('reads explicit and omitted line counts', () => {
    assert.deepEqual(parseHunkHeader('@@ -10,5 +10,7 @@'), {
      success: true,
      data: {
        header: '@@ -10,5 +10,7 @@',
        oldRange: { start: 10, count: 5 },
        newRange: { start: 10, count: 7 },
      },
    });
    assert.deepEqual(parseHunkHeader('@@ -10 +10 @@ function'), {
      success: true,
      data: {
        header: '@@ -10 +10 @@ function',
        oldRange: { start: 10, count: 1 },
        newRange: { start: 10, count: 1 },
      },
    });
  });

  await t.test('accepts zero-length ranges and rejects malformed or unsafe ranges', () => {
    assert.deepEqual(parseHunkHeader('@@ -0,0 +1,2 @@').success, true);
    assert.deepEqual(parseHunkHeader('@@ -1,2 +0,0 @@').success, true);
    assert.deepEqual(parseHunkHeader('@@ -1,x +2 @@').success, false);
    assert.deepEqual(parseHunkHeader('@@ -9007199254740992 +1 @@').success, false);
  });
});

test('reusable diff line mapping', () => {
  assert.deepEqual(createLineMapping('addition', 8, 9), {
    oldLineNumber: null,
    newLineNumber: 9,
    commentLineNumber: 9,
    commentable: true,
    commentSide: 'RIGHT',
  });
  assert.deepEqual(createLineMapping('deletion', 8, 9), {
    oldLineNumber: 8,
    newLineNumber: null,
    commentLineNumber: 8,
    commentable: true,
    commentSide: 'LEFT',
  });
  assert.deepEqual(createLineMapping('context', 8, 9), {
    oldLineNumber: 8,
    newLineNumber: 9,
    commentLineNumber: 9,
    commentable: true,
    commentSide: 'RIGHT',
  });
  assert.deepEqual(createLineMapping('context', 0, null), {
    oldLineNumber: null,
    newLineNumber: null,
    commentLineNumber: null,
    commentable: false,
    commentSide: null,
  });
  assert.equal(createLineMapping('context', 0, 9).commentLineNumber, null);
});

test('parses line content and old/new mappings', () => {
  const [file] = parsePullRequestFiles([createFile({
    additions: 2,
    deletions: 1,
    changes: 3,
    patch: [
      '@@ -10,3 +10,4 @@ function update',
      ' context',
      '-old',
      '+new',
      ' tail',
      '+extra',
      '',
    ].join('\n'),
  })], { maxTotalLines: 100 });

  assert.ok(file);
  assert.equal(file.parseStatus, 'complete');
  assert.deepEqual(file.hunks[0]?.oldRange, { start: 10, count: 3 });
  assert.deepEqual(file.hunks[0]?.newRange, { start: 10, count: 4 });
  assert.deepEqual(file.hunks[0]?.lines.map((line) => ({
    type: line.type,
    content: line.content,
    oldLineNumber: line.oldLineNumber,
    newLineNumber: line.newLineNumber,
    commentLineNumber: line.commentLineNumber,
    commentable: line.commentable,
    commentSide: line.commentSide,
  })), [
    { type: 'context', content: 'context', oldLineNumber: 10, newLineNumber: 10, commentLineNumber: 10, commentable: true, commentSide: 'RIGHT' },
    { type: 'deletion', content: 'old', oldLineNumber: 11, newLineNumber: null, commentLineNumber: 11, commentable: true, commentSide: 'LEFT' },
    { type: 'addition', content: 'new', oldLineNumber: null, newLineNumber: 11, commentLineNumber: 11, commentable: true, commentSide: 'RIGHT' },
    { type: 'context', content: 'tail', oldLineNumber: 12, newLineNumber: 12, commentLineNumber: 12, commentable: true, commentSide: 'RIGHT' },
    { type: 'addition', content: 'extra', oldLineNumber: null, newLineNumber: 13, commentLineNumber: 13, commentable: true, commentSide: 'RIGHT' },
  ]);
});

test('parses multiple hunks and preserves deterministic mapping across boundaries', () => {
  const [file] = parsePullRequestFiles([createFile({
    patch: [
      '@@ -1,2 +1,2 @@',
      ' first',
      '-before',
      '+after',
      '@@ -10 +10 @@ later',
      '-old',
      '+new',
      '',
    ].join('\n'),
  })], { maxTotalLines: 100 });

  assert.ok(file);
  assert.equal(file.parseStatus, 'complete');
  assert.equal(file.hunks.length, 2);
  assert.equal(file.hunks[1]?.lines[0]?.oldLineNumber, 10);
  assert.equal(file.hunks[1]?.lines[0]?.newLineNumber, null);
  assert.equal(file.hunks[1]?.lines[1]?.oldLineNumber, null);
  assert.equal(file.hunks[1]?.lines[1]?.newLineNumber, 10);
  assert.deepEqual(parsePullRequestFiles([createFile({
    patch: '@@ -1 +1 @@\n-old\n+new\n',
  })], { maxTotalLines: 10 }), parsePullRequestFiles([createFile({
    patch: '@@ -1 +1 @@\n-old\n+new\n',
  })], { maxTotalLines: 10 }));
});

test('preserves the no-newline hunk marker', () => {
  const [file] = parsePullRequestFiles([createFile({
    patch: '@@ -1 +1 @@\n-old\n\\ No newline at end of file\n+new\n',
  })], { maxTotalLines: 100 });

  assert.ok(file);
  assert.equal(file.parseStatus, 'complete');
  assert.equal(file.hunks[0]?.noNewlineAtEndOfFile, true);
});

test('handles file headers, additions, deletions, and renames', () => {
  const files = parsePullRequestFiles([
    createFile({
      filename: 'src/new.ts',
      previousFilename: null,
      status: 'added',
      patch: [
        'diff --git a/src/new.ts b/src/new.ts',
        'new file mode 100644',
        '--- /dev/null',
        '+++ b/src/new.ts',
        '@@ -0,0 +1 @@',
        '+new file',
        '',
      ].join('\n'),
    }),
    createFile({
      filename: 'src/old.ts',
      previousFilename: null,
      status: 'removed',
      patch: [
        'diff --git a/src/old.ts b/src/old.ts',
        'deleted file mode 100644',
        '--- a/src/old.ts',
        '+++ /dev/null',
        '@@ -1 +0,0 @@',
        '-removed file',
        '',
      ].join('\n'),
    }),
    createFile({
      filename: 'src/renamed.ts',
      previousFilename: null,
      status: 'renamed',
      patch: [
        'diff --git a/src/original.ts b/src/renamed.ts',
        'similarity index 90%',
        'rename from src/original.ts',
        'rename to src/renamed.ts',
        '--- a/src/original.ts',
        '+++ b/src/renamed.ts',
        '@@ -1 +1 @@',
        '-old',
        '+new',
        '',
      ].join('\n'),
    }),
  ], { maxTotalLines: 100 });

  assert.equal(files[0]?.originalFilename, null);
  assert.equal(files[0]?.newFilename, 'src/new.ts');
  assert.equal(files[0]?.hunks[0]?.lines[0]?.newLineNumber, 1);
  assert.equal(files[1]?.originalFilename, 'src/old.ts');
  assert.equal(files[1]?.newFilename, null);
  assert.equal(files[1]?.hunks[0]?.lines[0]?.oldLineNumber, 1);
  assert.equal(files[2]?.originalFilename, 'src/original.ts');
  assert.deepEqual(files[2]?.rename, { from: 'src/original.ts', to: 'src/renamed.ts' });
  assert.equal(files.every((file) => file.parseStatus === 'complete'), true);
});

test('preserves patch availability, binary signals, truncation, and omission', () => {
  const files = parsePullRequestFiles([
    createFile({
      patch: null,
      patchAvailable: false,
      patchOmittedReason: 'not_provided_by_github',
    }),
    createFile({
      filename: 'image.png',
      patch: 'GIT binary patch\nliteral 5\nabc\n',
    }),
    createFile({
      filename: 'unknown.bin',
      patch: null,
      patchAvailable: false,
      patchOmittedReason: 'not_provided_by_github',
      isBinary: null,
    }),
    createFile({
      filename: 'known.bin',
      patch: null,
      patchAvailable: false,
      patchOmittedReason: 'not_provided_by_github',
      isBinary: true,
    }),
    createFile({
      patch: null,
      patchAvailable: true,
      patchOmittedReason: 'response_limit',
    }),
    createFile({
      patchTruncated: true,
      patchOmittedReason: 'per_file_limit',
      patch: '@@ -1,2 +1,2 @@\n-old\n+new\n',
    }),
  ], { maxTotalLines: 100 });

  assert.equal(files[0]?.parseStatus, 'unavailable');
  assert.equal(files[0]?.isBinary, null);
  assert.equal(files[1]?.parseStatus, 'unavailable');
  assert.equal(files[1]?.isBinary, true);
  assert.equal(files[2]?.isBinary, null);
  assert.equal(files[3]?.parseStatus, 'unavailable');
  assert.equal(files[3]?.isBinary, true);
  assert.equal(files[4]?.parseStatus, 'resource_limited');
  assert.equal(files[5]?.parseStatus, 'partial');
  assert.equal(files[5]?.hunks[0]?.lines[0]?.commentable, true);
  assert.equal(files[5]?.errors.some((error) => error.code === 'PATCH_TRUNCATED'), true);
});

test('omits an incomplete tail from a known truncated patch', () => {
  const [file] = parsePullRequestFiles([createFile({
    patchTruncated: true,
    patchOmittedReason: 'per_file_limit',
    patch: '@@ -1 +1 @@\n+partial content',
  })], { maxTotalLines: 100 });

  assert.ok(file);
  assert.equal(file.parseStatus, 'partial');
  assert.equal(file.hunks[0]?.lines.length, 0);
  assert.equal(file.errors.some((error) => error.code === 'TRUNCATED_PATCH_LINE_OMITTED'), true);
});

test('invalid headers, hunk counts, boundaries, and unexpected markers do not retain mappings', () => {
  const files = parsePullRequestFiles([
    createFile({ patch: '@@ malformed\n+no mapping\n' }),
    createFile({ patch: '@@ -1,2 +1,2 @@\n-old\n+new\n' }),
    createFile({ patch: '@@ -1 +1 @@\n-old\n-extra\n+new\n' }),
    createFile({ patch: '@@ -1,2 +1,2 @@\n one\n two\n@@ -2 +3 @@\n-x\n+y\n' }),
    createFile({ patch: '@@ -1 +1 @@\n-old\n?unexpected\n+new\n' }),
  ], { maxTotalLines: 100 });

  assert.equal(files.every((file) => file.parseStatus === 'malformed'), true);
  for (const file of files) {
    for (const hunk of file.hunks) {
      if (hunk.parseStatus !== 'malformed') continue;
      assert.equal(hunk.lines.every((line) =>
        !line.commentable && line.oldLineNumber === null && line.newLineNumber === null), true);
    }
  }
});

test('a malformed file does not prevent independent files from being parsed', () => {
  const files = parsePullRequestFiles([
    createFile({ patch: '@@ broken\n+x\n' }),
    createFile({ filename: 'src/valid.ts', patch: '@@ -1 +1 @@\n-old\n+new\n' }),
  ], { maxTotalLines: 100 });

  assert.equal(files[0]?.parseStatus, 'malformed');
  assert.equal(files[1]?.parseStatus, 'complete');
  assert.equal(files[1]?.hunks[0]?.lines[1]?.newLineNumber, 1);
});

test('enforces a shared parsed-line budget and reports affected files', () => {
  const files = parsePullRequestFiles([
    createFile({ patch: '@@ -1 +1 @@\n-old\n+new\n' }),
    createFile({ filename: 'src/limited.ts', patch: '@@ -1 +1 @@\n-old\n+new\n' }),
  ], { maxTotalLines: 1 });

  assert.equal(files[0]?.parseStatus, 'resource_limited');
  assert.equal(files[0]?.hunks[0]?.lines.length, 1);
  assert.equal(files[1]?.parseStatus, 'resource_limited');
  assert.equal(files[1]?.hunks.length, 0);
  assert.equal(files[1]?.errors.some((error) => error.code === 'PARSED_HUNK_LIMIT_REACHED'), true);
});

test('bounds empty or malformed hunk collections', () => {
  const patch = Array.from({ length: 10 }, () => '@@ malformed').join('\n');
  const [file] = parsePullRequestFiles([createFile({ patch })], { maxTotalLines: 2 });

  assert.ok(file);
  assert.equal(file.parseStatus, 'resource_limited');
  assert.equal(file.hunks.length, 2);
  assert.equal(file.errors.some((error) => error.code === 'PARSED_HUNK_LIMIT_REACHED'), true);
});
