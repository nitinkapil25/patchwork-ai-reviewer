import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, api } from '../api';
import type { ReviewHistoryRecord, ReviewHistorySummary } from '../types';
import ReviewHistoryView from './ReviewHistoryView';

vi.mock('../api', () => ({
  ApiError: class ApiError extends Error {
    constructor(
      message: string,
      readonly status: number,
      readonly code: string,
      readonly details?: unknown,
    ) {
      super(message);
      this.name = 'ApiError';
    }
  },
  api: {
    getReviewHistorySummaries: vi.fn(),
    getReviewHistory: vi.fn(),
    deleteReviewHistory: vi.fn(),
    runReview: vi.fn(),
    prepareReview: vi.fn(),
  },
}));

const reviewId = '01234567-89ab-4cde-8fab-0123456789ab';
const summary: ReviewHistorySummary = {
  reviewId,
  repository: { fullName: 'acme/alpha-service' },
  pullRequest: { number: 42, title: 'Handle missing profile data' },
  status: 'partial',
  completedAt: '2026-11-29T10:00:18.200Z',
  durationMs: 18200,
  findingCount: 1,
};

const record: ReviewHistoryRecord = {
  reviewId,
  schemaVersion: 1,
  installationId: 55,
  repository: { fullName: 'acme/alpha-service' },
  pullRequest: { number: 42, title: 'Handle missing profile data' },
  status: 'partial',
  completedAt: '2026-11-29T10:00:18.200Z',
  durationMs: 18200,
  findingCount: 1,
  createdAt: '2026-11-29T10:01:00.000Z',
  updatedAt: '2026-11-29T10:01:00.000Z',
  execution: {
    reviewId,
    status: 'partial',
    startedAt: '2026-11-29T10:00:00.000Z',
    durationMs: 18200,
    repository: { fullName: 'acme/alpha-service' },
    pullRequest: {
      number: 42,
      title: 'Handle missing profile data',
      state: 'open',
      headBranch: 'fix/profile',
      baseBranch: 'main',
    },
    diff: {
      rawRetrievalStatus: 'partial',
      parsingStatus: 'partial',
      complete: false,
      page: 1,
      perPage: 30,
      totalCount: 34,
      hasNextPage: true,
      githubFileLimitReached: false,
    },
    agentExecutions: [
      { agentId: 'code-analyzer', status: 'complete', durationMs: 7000, attempts: 1, findingCount: 0, validFindingCount: 0, invalidFindingCount: 0, duplicateFindingCount: 0 },
      { agentId: 'bug-detection', status: 'partial', durationMs: 6000, attempts: 1, findingCount: 1, validFindingCount: 1, invalidFindingCount: 0, duplicateFindingCount: 0 },
      { agentId: 'security-analysis', status: 'failed', durationMs: 5000, attempts: 1, findingCount: 0, validFindingCount: 0, invalidFindingCount: 0, duplicateFindingCount: 0, failureCode: 'AI_PROVIDER_TIMEOUT' },
    ],
    findings: [{
      representative: {
        agentId: 'bug-detection',
        findingId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        category: 'null_handling',
        severity: 'High',
        title: 'Guard the missing profile',
        description: 'The changed code reads a profile before checking that it exists.',
        reasoningSummary: 'A missing profile can cause a runtime exception.',
        filePath: 'src/profile.ts',
        lineNumber: 23,
        side: 'RIGHT',
        confidence: 0.9,
        evidence: 'user.profile.name',
        suggestedImprovement: 'Check the profile before dereferencing it.',
      },
      sourceFindings: [{
        agentId: 'bug-detection',
        findingId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        category: 'null_handling',
        severity: 'High',
        title: 'Guard the missing profile',
        description: 'The changed code reads a profile before checking that it exists.',
        reasoningSummary: 'A missing profile can cause a runtime exception.',
        filePath: 'src/profile.ts',
        lineNumber: 23,
        side: 'RIGHT',
        confidence: 0.9,
        evidence: 'user.profile.name',
        suggestedImprovement: 'Check the profile before dereferencing it.',
      }],
      reportedBy: ['bug-detection'],
      duplicateCount: 0,
    }],
    findingCounts: {
      agentReported: 1,
      consolidated: 1,
      invalid: 0,
      duplicates: { withinAgents: 0, acrossAgents: 0, total: 0 },
      bySeverity: { Critical: 0, High: 1, Medium: 0, Low: 0, Informational: 0 },
      byAgent: { 'code-analyzer': 0, 'bug-detection': 1, 'security-analysis': 0 },
    },
    errors: [{ agentId: 'security-analysis', code: 'AI_PROVIDER_TIMEOUT' }],
    partialReasons: ['AGENT_FAILURE'],
  },
};

describe('ReviewHistoryView', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.getReviewHistorySummaries).mockResolvedValue([]);
    vi.mocked(api.getReviewHistory).mockResolvedValue(record);
    vi.mocked(api.deleteReviewHistory).mockResolvedValue();
  });

  it('shows loading and empty states', async () => {
    let resolveSummaries: ((value: ReviewHistorySummary[]) => void) | undefined;
    vi.mocked(api.getReviewHistorySummaries).mockReturnValue(
      new Promise((resolve) => { resolveSummaries = resolve; }),
    );
    render(<ReviewHistoryView />);

    expect(screen.getByRole('status')).toHaveTextContent('Checking this browser’s saved review capabilities');
    resolveSummaries?.([]);

    expect(await screen.findByText('No saved reviews yet')).toBeInTheDocument();
  });

  it('paginates the locally loaded summaries', async () => {
    const summaries = Array.from({ length: 11 }, (_, index) => ({
      ...summary,
      reviewId: `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
      pullRequest: { ...summary.pullRequest, number: index + 1 },
    }));
    vi.mocked(api.getReviewHistorySummaries).mockResolvedValue(summaries);
    const user = userEvent.setup();
    render(<ReviewHistoryView />);

    expect(await screen.findByText('Page 1 of 2')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open saved review for acme/alpha-service pull request #1' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /pull request #11/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Next history page' }));

    expect(screen.getByText('Page 2 of 2')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open saved review for acme/alpha-service pull request #11' })).toBeInTheDocument();
  });

  it('reopens the saved snapshot without rerunning AI agents', async () => {
    vi.mocked(api.getReviewHistorySummaries).mockResolvedValue([summary]);
    const user = userEvent.setup();
    render(<ReviewHistoryView />);

    await user.click(await screen.findByRole('button', {
      name: 'Open saved review for acme/alpha-service pull request #42',
    }));

    expect(await screen.findByText('Guard the missing profile')).toBeInTheDocument();
    expect(screen.getByText('Saved snapshot')).toBeInTheDocument();
    expect(api.getReviewHistory).toHaveBeenCalledWith(reviewId);
    expect(api.runReview).not.toHaveBeenCalled();
    expect(api.prepareReview).not.toHaveBeenCalled();
  });

  it('requires confirmation and updates the list only after deletion succeeds', async () => {
    vi.mocked(api.getReviewHistorySummaries).mockResolvedValue([summary]);
    let finishDelete: (() => void) | undefined;
    vi.mocked(api.deleteReviewHistory).mockReturnValue(
      new Promise((resolve) => { finishDelete = resolve; }),
    );
    const user = userEvent.setup();
    render(<ReviewHistoryView />);

    await user.click(await screen.findByRole('button', {
      name: 'Delete saved review for acme/alpha-service pull request #42',
    }));
    expect(screen.getByRole('alertdialog')).toHaveTextContent('This cannot be undone.');
    await user.click(screen.getByRole('button', { name: 'Delete permanently' }));

    expect(api.deleteReviewHistory).toHaveBeenCalledWith(reviewId);
    expect(screen.getByRole('button', {
      name: 'Open saved review for acme/alpha-service pull request #42',
    })).toBeInTheDocument();
    finishDelete?.();

    expect(await screen.findByText(/Deleted the saved review/)).toBeInTheDocument();
    expect(screen.queryByRole('button', {
      name: 'Open saved review for acme/alpha-service pull request #42',
    })).not.toBeInTheDocument();
  });

  it('preserves a record and reports authorization failure when deletion fails', async () => {
    vi.mocked(api.getReviewHistorySummaries).mockResolvedValue([summary]);
    vi.mocked(api.deleteReviewHistory).mockRejectedValue(
      new ApiError('Not found', 404, 'REVIEW_HISTORY_NOT_FOUND'),
    );
    const user = userEvent.setup();
    render(<ReviewHistoryView />);

    await user.click(await screen.findByRole('button', {
      name: 'Delete saved review for acme/alpha-service pull request #42',
    }));
    await user.click(screen.getByRole('button', { name: 'Delete permanently' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('could not authorize the saved review');
    expect(screen.getByRole('button', {
      name: 'Open saved review for acme/alpha-service pull request #42',
    })).toBeInTheDocument();
  });

  it.each([
    ['expired or invalid capability', 'REVIEW_HISTORY_NOT_FOUND', 'could not authorize the saved review'],
    ['missing IndexedDB reference', 'HISTORY_REFERENCE_NOT_FOUND', 'no saved access reference'],
  ])('handles %s when reopening a snapshot', async (_label, code, message) => {
    vi.mocked(api.getReviewHistorySummaries).mockResolvedValue([summary]);
    vi.mocked(api.getReviewHistory).mockRejectedValue(
      new ApiError('History unavailable', code === 'HISTORY_REFERENCE_NOT_FOUND' ? 404 : 404, code),
    );
    const user = userEvent.setup();
    render(<ReviewHistoryView />);

    await user.click(await screen.findByRole('button', {
      name: 'Open saved review for acme/alpha-service pull request #42',
    }));

    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(api.runReview).not.toHaveBeenCalled();
  });

  it('allows retrying a history load rejected by expired capabilities', async () => {
    vi.mocked(api.getReviewHistorySummaries)
      .mockRejectedValueOnce(new ApiError('Unauthorized reference', 404, 'REVIEW_HISTORY_NOT_FOUND'))
      .mockResolvedValueOnce([]);
    const user = userEvent.setup();
    render(<ReviewHistoryView />);

    expect(await screen.findByRole('alert')).toHaveTextContent('could not authorize the saved review');
    await user.click(screen.getByRole('button', { name: 'Try again' }));

    expect(await screen.findByText('No saved reviews yet')).toBeInTheDocument();
    await waitFor(() => expect(api.getReviewHistorySummaries).toHaveBeenCalledTimes(2));
  });
});
