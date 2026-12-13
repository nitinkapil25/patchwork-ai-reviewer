import assert from 'node:assert/strict';
import test from 'node:test';
import type { PullRequestFile, PullRequestFilesPage } from '../types';
import { buildParsedPullRequestFilesResponse } from './diff-service';

function createFile(overrides: Partial<PullRequestFile> = {}): PullRequestFile {
  return {
    filename: 'src/example.ts',
    previousFilename: null,
    status: 'modified',
    additions: 1,
    deletions: 1,
    changes: 2,
    blobSha: 'b'.repeat(40),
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

function createPage(overrides: Partial<PullRequestFilesPage> = {}): PullRequestFilesPage {
  return {
    files: [createFile()],
    pagination: {
      page: 1,
      perPage: 30,
      totalCount: 1,
      hasNextPage: false,
      githubFileLimitReached: false,
      complete: true,
    },
    limits: {
      maxFilesPerRequest: 100,
      maxPatchBytesPerFile: 131072,
      maxTotalPatchBytes: 1048576,
      maxResponseBytes: 2097152,
      patchBytesIncluded: 22,
      patchesTruncated: 0,
      patchesOmittedByResponseLimit: 0,
      responseBytes: 1024,
      responseSizeLimitReached: false,
    },
    ...overrides,
  };
}

test('builds a validated complete parsed-diff response without returning raw patches', () => {
  const response = buildParsedPullRequestFilesResponse(createPage());

  assert.equal(response.rawRetrieval.status, 'complete');
  assert.equal(response.parsing.status, 'complete');
  assert.equal(response.parsing.completeFileCount, 1);
  assert.equal(response.parsing.parsedLineCount, 2);
  assert.equal(response.files[0]?.parseStatus, 'complete');
  assert.equal(response.files[0]?.filename, 'src/example.ts');
  assert.equal('patch' in (response.files[0] ?? {}), false);
  assert.equal(JSON.stringify(response).includes('-old\\n+new'), false);
});

test('does not claim complete parsing when raw retrieval is partial or a file is malformed', () => {
  const partialRetrieval = buildParsedPullRequestFilesResponse(createPage({
    pagination: {
      page: 1,
      perPage: 30,
      totalCount: 40,
      hasNextPage: true,
      githubFileLimitReached: false,
      complete: false,
    },
  }));
  assert.equal(partialRetrieval.rawRetrieval.status, 'partial');
  assert.equal(partialRetrieval.parsing.status, 'partial');
  assert.equal(partialRetrieval.files[0]?.parseStatus, 'complete');

  const malformed = buildParsedPullRequestFilesResponse(createPage({
    files: [createFile({ patch: '@@ invalid header\n+line\n' })],
  }));
  assert.equal(malformed.parsing.status, 'partial');
  assert.equal(malformed.parsing.malformedFileCount, 1);
});

test('reports unavailable patches separately from parse failures', () => {
  const response = buildParsedPullRequestFilesResponse(createPage({
    files: [createFile({
      patch: null,
      patchAvailable: false,
      patchOmittedReason: 'not_provided_by_github',
    })],
  }));

  assert.equal(response.parsing.status, 'unavailable');
  assert.equal(response.rawRetrieval.status, 'partial');
  assert.equal(response.parsing.unavailableFileCount, 1);
  assert.equal(response.files[0]?.parseStatus, 'unavailable');
});

test('bounds serialized parsed output and marks omitted parsed hunks', () => {
  const maxResponseBytes = 1800;
  const rawPage = createPage({
    limits: {
      ...createPage().limits,
      maxResponseBytes,
    },
    files: [createFile({
      patch: `@@ -1 +1 @@\n+${'\u0000'.repeat(500)}\n`,
      additions: 1,
      deletions: 0,
      changes: 1,
    })],
  });

  const response = buildParsedPullRequestFilesResponse(rawPage);
  const serializedBytes = Buffer.byteLength(JSON.stringify({ success: true, data: response }), 'utf8');

  assert.ok(serializedBytes <= maxResponseBytes);
  assert.equal(response.files[0]?.parseStatus, 'resource_limited');
  assert.equal(response.files[0]?.hunks.length, 0);
  assert.equal(response.parsing.resourceLimitedFileCount, 1);
});

test('fails explicitly when parsed file metadata cannot fit the response limit', () => {
  const rawPage = createPage({
    limits: {
      ...createPage().limits,
      maxResponseBytes: 1,
    },
  });

  assert.throws(
    () => buildParsedPullRequestFilesResponse(rawPage),
    (error: unknown) => typeof error === 'object'
      && error !== null
      && 'code' in error
      && error.code === 'GITHUB_RESPONSE_LIMIT_EXCEEDED',
  );
});
