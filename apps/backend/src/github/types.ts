export type InstallationStatus = 'active' | 'suspended' | 'deleted';

export interface GitHubInstallationMetadata {
  installationId: number;
  accountId: number;
  accountLogin: string;
  accountType: 'Organization' | 'User' | 'Bot';
  repositorySelection: 'all' | 'selected';
  status: InstallationStatus;
  appSlug?: string;
  suspendedAt?: Date;
  deletedAt?: Date;
  permissions?: Record<string, string>;
  events?: string[];
}

export interface RepositoryMetadata {
  id: number;
  name: string;
  fullName: string;
  owner: {
    id: number;
    login: string;
    type: 'Organization' | 'User' | 'Bot';
  };
  description: string | null;
  defaultBranch: string | null;
  visibility: 'public' | 'private' | 'internal';
  url: string;
  htmlUrl: string;
  language: string | null;
  isFork: boolean;
  isArchived: boolean;
  permissions: Record<string, boolean>;
}

export interface RepositoryPage {
  repositories: RepositoryMetadata[];
  pagination: {
    page: number;
    perPage: number;
    totalCount: number | null;
    hasNextPage: boolean | null;
    sourcePagesScanned: number;
  };
}

export interface PullRequestUser {
  id: number;
  login: string;
  type: string | null;
}

export interface PullRequestMetadata {
  number: number;
  title: string;
  body: string | null;
  state: 'open' | 'closed';
  author: PullRequestUser | null;
  head: {
    branch: string;
    sha: string;
  };
  base: {
    branch: string;
    sha: string;
  };
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  mergedAt: string | null;
  draft: boolean;
  merged: boolean | null;
  mergeable: boolean | null;
  additions: number | null;
  deletions: number | null;
  changedFiles: number | null;
  repository: {
    id: number;
    name: string;
    fullName: string;
    htmlUrl: string;
  };
  htmlUrl: string;
  labels: Array<{
    name: string;
    color: string | null;
  }>;
  assignees: Array<{
    id: number;
    login: string;
  }>;
}

export interface PullRequestPage {
  pullRequests: PullRequestMetadata[];
  pagination: {
    page: number;
    perPage: number;
    totalCount: null;
    hasNextPage: boolean;
  };
}

export interface PullRequestFile {
  filename: string;
  previousFilename: string | null;
  status: 'added' | 'modified' | 'removed' | 'renamed' | 'copied' | 'changed' | 'unchanged';
  additions: number;
  deletions: number;
  changes: number;
  blobSha: string | null;
  contentsUrl: string | null;
  rawUrl: string | null;
  patch: string | null;
  patchAvailable: boolean;
  patchTruncated: boolean;
  patchOmittedReason:
    | 'not_provided_by_github'
    | 'per_file_limit'
    | 'total_limit'
    | 'response_limit'
    | null;
  isBinary: boolean | null;
}

export interface PullRequestFilesPage {
  files: PullRequestFile[];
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
}
