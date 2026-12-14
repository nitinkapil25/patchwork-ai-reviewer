import { Octokit } from '@octokit/rest';
import type { Environment } from '../config';
import type { GitHubAppAuth } from './github-auth';
import type {
  PullRequestMetadata,
  PullRequestPage,
  PullRequestFile,
  PullRequestFilesPage,
  RepositoryMetadata,
  RepositoryPage,
} from './types';
import { repositoryMetadataSchema } from './repository-validation';
import { pullRequestFileSchema, pullRequestSchema } from './pull-request-validation';
import { mapGitHubApiError } from './github-errors';
import { AppError } from '../utils/errors';

const MAX_FILTER_SOURCE_PAGES = 1000;
const GITHUB_PULL_REQUEST_FILES_LIMIT = 3000;
type GitHubAppInstallationData = Awaited<ReturnType<Octokit['rest']['apps']['getInstallation']>>['data'];

export class GitHubApiClient {
  constructor(
    private readonly env: Environment,
    private readonly auth: GitHubAppAuth,
    private readonly createOctokit: (token: string) => Octokit =
      (token) => new Octokit({
        auth: token,
        baseUrl: env.GITHUB_API_BASE_URL,
      }),
  ) {}

  async getAppMetadata(): Promise<{ id: number; slug: string }> {
    const token = await this.auth.createAppJwt();
    const octokit = this.createOctokit(token);

    const response = await octokit.rest.apps.getAuthenticated();
    if (!response.data) {
      throw new Error('GitHub returned no authenticated app metadata');
    }
    return {
      id: response.data.id,
      slug: response.data.slug ?? '',
    };
  }

  async getInstallationMetadata(installationId: number): Promise<{
    installationId: number;
    accountId: number;
    accountLogin: string;
    accountType: 'Organization' | 'User' | 'Bot';
    repositorySelection: 'all' | 'selected';
    appSlug?: string;
    suspendedAt?: Date;
    permissions?: Record<string, string>;
    events?: string[];
  }> {
    const token = await this.auth.createAppJwt();
    const octokit = this.createOctokit(token);
    let data: GitHubAppInstallationData;
    try {
      const response = await octokit.rest.apps.getInstallation({ installation_id: installationId });
      data = response.data;
    } catch (error) {
      throw mapGitHubApiError(error, 'installation');
    }
    return this.mapInstallationMetadata(data);
  }

  async getUserInstallationMetadata(username: string): Promise<{
    installationId: number;
    accountId: number;
    accountLogin: string;
    accountType: 'Organization' | 'User' | 'Bot';
    repositorySelection: 'all' | 'selected';
    appSlug?: string;
    suspendedAt?: Date;
    permissions?: Record<string, string>;
    events?: string[];
  } | null> {
    const token = await this.auth.createAppJwt();
    const octokit = this.createOctokit(token);
    let data: GitHubAppInstallationData;
    try {
      const response = await octokit.rest.apps.getUserInstallation({ username });
      data = response.data;
    } catch (error) {
      if (getErrorStatus(error) === 404) return null;
      throw mapGitHubApiError(error, 'installation');
    }
    return this.mapInstallationMetadata(data);
  }

  async listRepositories(
    installationId: number,
    page: number,
    perPage: number,
    search?: string,
    visibility: 'all' | 'public' | 'private' | 'internal' = 'all',
  ): Promise<RepositoryPage> {
    return this.withInstallationClient(
      installationId,
      'repository-list',
      async (octokit) => search || visibility !== 'all'
        ? this.listFilteredRepositories(octokit, page, perPage, search, visibility)
        : this.listUnfilteredRepositories(octokit, page, perPage),
      401,
    );
  }

  async getRepository(
    installationId: number,
    owner: string,
    repo: string,
  ): Promise<RepositoryMetadata> {
    return this.withInstallationClient(
      installationId,
      'repository',
      async (octokit) => {
        const response = await octokit.rest.repos.get({ owner, repo });
        return normalizeRepository(response.data);
      },
      401,
    );
  }

  private mapInstallationMetadata(installation: GitHubAppInstallationData): {
    installationId: number;
    accountId: number;
    accountLogin: string;
    accountType: 'Organization' | 'User' | 'Bot';
    repositorySelection: 'all' | 'selected';
    appSlug?: string;
    suspendedAt?: Date;
    permissions?: Record<string, string>;
    events?: string[];
  } {
    const account = installation.account;
    if (!account || !('id' in account) || !('login' in account) || !('type' in account)) {
      throw new AppError(502, 'GITHUB_API_INVALID_RESPONSE', 'GitHub returned invalid installation data');
    }
    const accountType = account.type;
    if (accountType !== 'User' && accountType !== 'Organization' && accountType !== 'Bot') {
      throw new AppError(502, 'GITHUB_API_INVALID_RESPONSE', 'GitHub returned invalid installation data');
    }
    return {
      installationId: installation.id,
      accountId: account.id,
      accountLogin: account.login,
      accountType,
      repositorySelection: installation.repository_selection,
      appSlug: installation.app_slug,
      suspendedAt: installation.suspended_at ? new Date(installation.suspended_at) : undefined,
      permissions: installation.permissions as Record<string, string> | undefined,
      events: installation.events,
    };
  }

  async listPullRequests(
    installationId: number,
    owner: string,
    repo: string,
    options: {
      page: number;
      perPage: number;
      state: 'open' | 'closed' | 'all';
      sort: 'created' | 'updated' | 'popularity' | 'long-running';
      direction: 'asc' | 'desc';
    },
  ): Promise<PullRequestPage> {
    return this.withInstallationClient(
      installationId,
      'pull-request-list',
      async (octokit) => {
        const repository = await this.getAccessibleRepository(octokit, owner, repo);
        const response = await octokit.rest.pulls.list({
          owner,
          repo,
          page: options.page,
          per_page: options.perPage,
          state: options.state,
          sort: options.sort,
          direction: options.direction,
        });

        if (!Array.isArray(response.data)) {
          throw new AppError(502, 'GITHUB_API_INVALID_RESPONSE', 'GitHub returned invalid pull request data');
        }

        const pullRequests = response.data.map((pullRequest) =>
          normalizePullRequest(pullRequest, repository));
        const linkHeader = response.headers.link;
        const hasNextPage = typeof linkHeader === 'string'
          ? linkHeaderHasNext(linkHeader)
          : await this.hasNextPullRequestPage(octokit, owner, repo, options, response.data.length);

        return {
          pullRequests,
          pagination: {
            page: options.page,
            perPage: options.perPage,
            totalCount: null,
            hasNextPage,
          },
        };
      },
      401,
    );
  }

  async getPullRequest(
    installationId: number,
    owner: string,
    repo: string,
    pullNumber: number,
  ): Promise<PullRequestMetadata> {
    return this.withInstallationClient(
      installationId,
      'pull-request',
      async (octokit) => {
        const repository = await this.getAccessibleRepository(octokit, owner, repo);
        try {
          const response = await octokit.rest.pulls.get({
            owner,
            repo,
            pull_number: pullNumber,
          });
          return normalizePullRequest(response.data, repository);
        } catch (error) {
          if (getErrorStatus(error) === 404) {
            throw new AppError(404, 'GITHUB_PULL_REQUEST_NOT_FOUND', 'Pull Request not found');
          }
          throw error;
        }
      },
      401,
    );
  }

  async getPullRequestFiles(
    installationId: number,
    owner: string,
    repo: string,
    pullNumber: number,
    page: number,
    perPage: number,
  ): Promise<PullRequestFilesPage> {
    if (perPage > this.env.GITHUB_PR_FILES_MAX_PER_REQUEST) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Requested file page size exceeds the configured limit');
    }

    return this.withInstallationClient(
      installationId,
      'pull-request-files',
      async (octokit) => {
        const repository = await this.getAccessibleRepository(octokit, owner, repo);
        let pullRequest: PullRequestMetadata;
        try {
          const response = await octokit.rest.pulls.get({
            owner,
            repo,
            pull_number: pullNumber,
          });
          pullRequest = normalizePullRequest(response.data, repository);
        } catch (error) {
          if (getErrorStatus(error) === 404) {
            throw new AppError(404, 'GITHUB_PULL_REQUEST_NOT_FOUND', 'Pull Request not found');
          }
          throw error;
        }

        const response = await octokit.rest.pulls.listFiles({
          owner,
          repo,
          pull_number: pullNumber,
          page,
          per_page: perPage,
        });
        if (!Array.isArray(response.data)) {
          throw new AppError(502, 'GITHUB_API_INVALID_RESPONSE', 'GitHub returned invalid Pull Request file data');
        }

        const files = response.data.map(normalizePullRequestFile);
        const githubFileLimitReached = pullRequest.changedFiles !== null
          && pullRequest.changedFiles > GITHUB_PULL_REQUEST_FILES_LIMIT;
        const maxAccessibleFiles = pullRequest.changedFiles === null
          ? null
          : Math.min(pullRequest.changedFiles, GITHUB_PULL_REQUEST_FILES_LIMIT);
        const linkHeader = response.headers.link;
        const reachedAccessibleEnd = maxAccessibleFiles !== null
          && page * perPage >= maxAccessibleFiles;
        const hasNextPage = reachedAccessibleEnd
          ? false
          : typeof linkHeader === 'string'
            ? linkHeaderHasNext(linkHeader)
          : maxAccessibleFiles !== null
            ? page * perPage < maxAccessibleFiles
            : files.length < perPage
              ? false
              : null;

        const result: PullRequestFilesPage = {
          files,
          pagination: {
            page,
            perPage,
            totalCount: pullRequest.changedFiles,
            hasNextPage,
            githubFileLimitReached,
            complete: githubFileLimitReached || hasNextPage === true
              ? false
              : hasNextPage === null
                ? null
                : page === 1,
          },
          limits: {
            maxFilesPerRequest: this.env.GITHUB_PR_FILES_MAX_PER_REQUEST,
            maxPatchBytesPerFile: this.env.GITHUB_PR_FILE_PATCH_MAX_BYTES,
            maxTotalPatchBytes: this.env.GITHUB_PR_TOTAL_PATCH_MAX_BYTES,
            maxResponseBytes: this.env.GITHUB_PR_FILES_RESPONSE_MAX_BYTES,
            patchBytesIncluded: 0,
            patchesTruncated: 0,
            patchesOmittedByResponseLimit: 0,
            responseBytes: 0,
            responseSizeLimitReached: false,
          },
        };

        applyPatchLimits(result, this.env);
        enforceResponseSizeLimit(result, this.env.GITHUB_PR_FILES_RESPONSE_MAX_BYTES);
        return result;
      },
      401,
    );
  }

  private async withInstallationClient<T>(
    installationId: number,
    operation: string,
    request: (octokit: Octokit) => Promise<T>,
    retryStatus: number,
  ): Promise<T> {
    let attemptedRefresh = false;
    let stage: 'installation-token' | 'github-request' = 'installation-token';

    while (true) {
      stage = 'installation-token';
      try {
        const token = await this.auth.getInstallationAccessToken(installationId);
        const octokit = this.createOctokit(token);
        stage = 'github-request';
        return await request(octokit);
      } catch (error) {
        if (error instanceof AppError) {
          throw error;
        }
        const status = getErrorStatus(error);
        if (!attemptedRefresh && status === retryStatus) {
          attemptedRefresh = true;
          this.auth.clearInstallationToken(installationId);
          continue;
        }
        throw mapGitHubApiError(error, operation, stage);
      }
    }
  }

  private async getAccessibleRepository(
    octokit: Octokit,
    owner: string,
    repo: string,
  ): Promise<RepositoryMetadata> {
    try {
      const response = await octokit.rest.repos.get({ owner, repo });
      return normalizeRepository(response.data);
    } catch (error) {
      if (getErrorStatus(error) === 404) {
        throw new AppError(
          404,
          'GITHUB_REPOSITORY_NOT_ACCESSIBLE',
          'Repository is unavailable or inaccessible through this installation',
        );
      }
      throw error;
    }
  }

  private async hasNextPullRequestPage(
    octokit: Octokit,
    owner: string,
    repo: string,
    options: {
      page: number;
      perPage: number;
      state: 'open' | 'closed' | 'all';
      sort: 'created' | 'updated' | 'popularity' | 'long-running';
      direction: 'asc' | 'desc';
    },
    currentPageSize: number,
  ): Promise<boolean> {
    if (currentPageSize < options.perPage) return false;

    const response = await octokit.rest.pulls.list({
      owner,
      repo,
      page: options.page + 1,
      per_page: 1,
      state: options.state,
      sort: options.sort,
      direction: options.direction,
    });
    if (!Array.isArray(response.data)) {
      throw new AppError(502, 'GITHUB_API_INVALID_RESPONSE', 'GitHub returned invalid pull request data');
    }
    return response.data.length > 0;
  }

  private async listUnfilteredRepositories(
    octokit: Octokit,
    page: number,
    perPage: number,
  ): Promise<RepositoryPage> {
    const response = await octokit.rest.apps.listReposAccessibleToInstallation({
      page,
      per_page: perPage,
    });
    const rawRepositories = response.data.repositories;
    const totalCount = response.data.total_count;
    if (!Array.isArray(rawRepositories) || typeof totalCount !== 'number') {
      throw new AppError(
        502,
        'GITHUB_API_INVALID_RESPONSE',
        'GitHub returned an invalid repository response',
      );
    }

    return {
      repositories: rawRepositories.map(normalizeRepository),
      pagination: {
        page,
        perPage,
        totalCount,
        hasNextPage: page * perPage < totalCount,
        sourcePagesScanned: 1,
      },
    };
  }

  private async listFilteredRepositories(
    octokit: Octokit,
    page: number,
    perPage: number,
    search: string | undefined,
    visibility: 'all' | 'public' | 'private' | 'internal',
  ): Promise<RepositoryPage> {
    const resultOffset = (page - 1) * perPage;
    const repositories: RepositoryMetadata[] = [];
    let matchingRepositoriesBeforePage = 0;
    let sourcePagesScanned = 0;
    let sourceTotalCount: number | undefined;
    let hasNextPage: boolean | null = null;
    let filteredTotalCount: number | null = null;

    for (let sourcePage = 1; sourcePage <= MAX_FILTER_SOURCE_PAGES; sourcePage += 1) {
      const response = await octokit.rest.apps.listReposAccessibleToInstallation({
        page: sourcePage,
        per_page: perPage,
      });
      sourcePagesScanned += 1;

      const rawRepositories = response.data.repositories;
      if (!Array.isArray(rawRepositories) || typeof response.data.total_count !== 'number') {
        throw new AppError(
          502,
          'GITHUB_API_INVALID_RESPONSE',
          'GitHub returned an invalid repository response',
        );
      }

      sourceTotalCount = response.data.total_count;

      for (const rawRepository of rawRepositories) {
        const repository = normalizeRepository(rawRepository);
        if (!matchesRepository(repository, search, visibility)) continue;

        if (matchingRepositoriesBeforePage < resultOffset) {
          matchingRepositoriesBeforePage += 1;
          continue;
        }

        if (repositories.length < perPage) {
          repositories.push(repository);
          continue;
        }

        hasNextPage = true;
        break;
      }

      if (hasNextPage === true) break;

      const hasMoreSourcePages = sourcePage * perPage < sourceTotalCount;
      if (!hasMoreSourcePages || rawRepositories.length === 0) {
        filteredTotalCount = matchingRepositoriesBeforePage + repositories.length;
        hasNextPage = false;
        break;
      }
    }

    if (hasNextPage === null && sourcePagesScanned < MAX_FILTER_SOURCE_PAGES) {
      hasNextPage = false;
    }

    return {
      repositories,
      pagination: {
        page,
        perPage,
        totalCount: filteredTotalCount,
        hasNextPage,
        sourcePagesScanned,
      },
    };
  }
}

function linkHeaderHasNext(linkHeader: string): boolean {
  return /<[^>]+>;\s*rel="next"/i.test(linkHeader);
}

export function normalizePullRequest(
  pullRequest: unknown,
  repository: RepositoryMetadata,
): PullRequestMetadata {
  const result = pullRequestSchema.safeParse(pullRequest);
  if (!result.success) {
    throw new AppError(
      502,
      'GITHUB_API_INVALID_RESPONSE',
      'GitHub returned invalid pull request data',
    );
  }

  const data = result.data;
  return {
    number: data.number,
    title: data.title,
    body: data.body,
    state: data.state,
    author: data.user
      ? { id: data.user.id, login: data.user.login, type: data.user.type ?? null }
      : null,
    head: { branch: data.head.ref, sha: data.head.sha },
    base: { branch: data.base.ref, sha: data.base.sha },
    createdAt: data.created_at,
    updatedAt: data.updated_at,
    closedAt: data.closed_at,
    mergedAt: data.merged_at,
    draft: data.draft ?? false,
    merged: data.merged ?? null,
    mergeable: data.mergeable ?? null,
    additions: data.additions ?? null,
    deletions: data.deletions ?? null,
    changedFiles: data.changed_files ?? null,
    repository: {
      id: repository.id,
      name: repository.name,
      fullName: repository.fullName,
      htmlUrl: repository.htmlUrl,
    },
    htmlUrl: data.html_url,
    labels: data.labels.map((label) => ({
      name: label.name,
      color: label.color ?? null,
    })),
    assignees: (data.assignees ?? []).map((assignee) => ({
      id: assignee.id,
      login: assignee.login,
    })),
  };
}

export function normalizePullRequestFile(file: unknown): PullRequestFile {
  const result = pullRequestFileSchema.safeParse(file);
  if (!result.success) {
    throw new AppError(
      502,
      'GITHUB_API_INVALID_RESPONSE',
      'GitHub returned invalid Pull Request file data',
    );
  }

  const data = result.data;
  const patch = data.patch ?? null;
  return {
    filename: data.filename,
    previousFilename: data.previous_filename ?? null,
    status: data.status,
    additions: data.additions,
    deletions: data.deletions,
    changes: data.changes,
    blobSha: data.sha ?? null,
    contentsUrl: data.contents_url ?? null,
    rawUrl: data.raw_url ?? null,
    patch,
    patchAvailable: patch !== null,
    patchTruncated: false,
    patchOmittedReason: patch === null ? 'not_provided_by_github' : null,
    isBinary: null,
  };
}

function applyPatchLimits(result: PullRequestFilesPage, env: Environment): void {
  for (const file of result.files) {
    if (file.patch === null) continue;

    const sourceBytes = Buffer.from(file.patch, 'utf8');
    const allowedBytes = Math.min(
      sourceBytes.byteLength,
      env.GITHUB_PR_FILE_PATCH_MAX_BYTES,
      env.GITHUB_PR_TOTAL_PATCH_MAX_BYTES - result.limits.patchBytesIncluded,
    );
    const truncated = allowedBytes < sourceBytes.byteLength;

    if (truncated) {
      const reason = allowedBytes < Math.min(sourceBytes.byteLength, env.GITHUB_PR_FILE_PATCH_MAX_BYTES)
        ? 'total_limit'
        : 'per_file_limit';
      file.patch = decodeUtf8Prefix(sourceBytes, allowedBytes);
      file.patchTruncated = true;
      file.patchOmittedReason = reason;
      result.limits.patchesTruncated += 1;
    }

    result.limits.patchBytesIncluded += allowedBytes;
  }
}

function enforceResponseSizeLimit(result: PullRequestFilesPage, maxResponseBytes: number): void {
  while (updateResponseByteCount(result) > maxResponseBytes) {
    const file = [...result.files].reverse().find((candidate) =>
      candidate.patch !== null && candidate.patch.length > 0);

    if (!file) {
      throw new AppError(
        502,
        'GITHUB_RESPONSE_LIMIT_EXCEEDED',
        'Pull Request file metadata exceeds the configured response size limit',
      );
    }

    result.limits.patchBytesIncluded -= Buffer.byteLength(file.patch ?? '', 'utf8');
    if (file.patchTruncated) result.limits.patchesTruncated -= 1;
    file.patch = null;
    file.patchTruncated = false;
    file.patchOmittedReason = 'response_limit';
    result.limits.patchesOmittedByResponseLimit += 1;
    result.limits.responseSizeLimitReached = true;
  }
}

function updateResponseByteCount(result: PullRequestFilesPage): number {
  let previousBytes = -1;
  for (let attempt = 0; attempt < 10; attempt += 1) {
    result.limits.responseBytes = Math.max(previousBytes, 0);
    const bytes = Buffer.byteLength(JSON.stringify({ success: true, data: result }), 'utf8');
    if (bytes === previousBytes) return bytes;
    previousBytes = bytes;
  }
  result.limits.responseBytes = previousBytes;
  return previousBytes;
}

function decodeUtf8Prefix(source: Buffer, maxBytes: number): string {
  if (maxBytes <= 0) return '';

  const decoder = new TextDecoder('utf-8', { fatal: true });
  let end = Math.min(maxBytes, source.byteLength);
  while (end > 0) {
    try {
      return decoder.decode(source.subarray(0, end));
    } catch {
      end -= 1;
    }
  }
  return '';
}

function matchesRepository(
  repository: RepositoryMetadata,
  search: string | undefined,
  visibility: 'all' | 'public' | 'private' | 'internal',
): boolean {
  if (visibility !== 'all' && repository.visibility !== visibility) return false;
  if (!search) return true;

  const query = search.toLowerCase();
  return repository.name.toLowerCase().includes(query)
  || repository.fullName.toLowerCase().includes(query)
  || repository.description?.toLowerCase().includes(query) === true;
}

export function normalizeRepository(repository: unknown): RepositoryMetadata {
  const result = repositoryMetadataSchema.safeParse(repository);
  if (!result.success) {
    throw new AppError(
      502,
      'GITHUB_API_INVALID_RESPONSE',
      'GitHub returned invalid repository data',
    );
  }

  const data = result.data;
  const visibility = data.visibility
    ?? (data.private ? 'private' : 'public');

  return {
    id: data.id,
    name: data.name,
    fullName: data.full_name,
    owner: data.owner,
    description: data.description,
    defaultBranch: data.default_branch ?? null,
    visibility,
    url: data.url,
    htmlUrl: data.html_url,
    language: data.language,
    isFork: data.fork,
    isArchived: data.archived,
    permissions: data.permissions ?? {},
  };
}

function getErrorStatus(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  if ('status' in error && typeof error.status === 'number') return error.status;
  return undefined;
}
