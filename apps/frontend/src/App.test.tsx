import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { ApiError, api } from './api';
import { createReviewSocket } from './review-socket';
import type { ReviewExecution } from './types';
import './styles.css';

const socketState = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => void>(),
  anyListener: null as ((eventName: string, payload: unknown) => void) | null,
  disconnectCalls: 0,
}));

vi.mock('./api', () => ({
  ApiError: class ApiError extends Error {
    constructor(
      message: string,
      readonly status: number,
      readonly code: string,
      readonly details?: unknown,
    ) {
      super(message);
    }
  },
  api: {
    getLoginUrl: vi.fn(() => '/api/v1/auth/github'),
    beginInstallationConnect: vi.fn(),
    getCurrentUser: vi.fn(),
    logout: vi.fn(),
    getIntegrationStatus: vi.fn(),
    getInstallations: vi.fn(),
    getRepositories: vi.fn(),
    getPullRequests: vi.fn(),
    getPullRequestDetails: vi.fn(),
    prepareReview: vi.fn(),
    runReview: vi.fn(),
    getReviewHistorySummaries: vi.fn(),
    getReviewHistory: vi.fn(),
    deleteReviewHistory: vi.fn(),
  },
}));

vi.mock('./review-socket', () => ({
  createReviewSocket: vi.fn(() => ({
    on: (eventName: string, handler: (...args: unknown[]) => void) => {
      socketState.handlers.set(eventName, handler);
    },
    onAny: (handler: (eventName: string, payload: unknown) => void) => {
      socketState.anyListener = handler;
    },
    connect: () => socketState.handlers.get('connect')?.(),
    emit: (_eventName: string, _payload: unknown, acknowledge?: (result: { ok: boolean }) => void) => {
      acknowledge?.({ ok: true });
    },
    disconnect: () => { socketState.disconnectCalls += 1; },
  })),
}));

const review: ReviewExecution = {
  reviewId: '01234567-89ab-4cde-8fab-0123456789ab',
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
  partialReasons: ['AGENT_FAILURE', 'DIFF_INCOMPLETE'],
};

describe('review dashboard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.history.replaceState(null, '', '/');
    socketState.handlers.clear();
    socketState.anyListener = null;
    socketState.disconnectCalls = 0;
    vi.mocked(api.getCurrentUser).mockResolvedValue({
      id: 'user-88',
      githubUserId: 88,
      githubLogin: 'octocat',
      name: 'Octo Cat',
    });
    vi.mocked(api.logout).mockResolvedValue();
    vi.mocked(api.prepareReview).mockResolvedValue({
      reviewId: '01234567-89ab-4cde-8fab-0123456789ab',
      accessToken: 'A'.repeat(43),
      expiresAt: '2026-11-29T10:05:00.000Z',
    });
    vi.mocked(api.getIntegrationStatus).mockResolvedValue({
      status: 'healthy',
      configured: true,
      connectivity: 'connected',
      database: 'connected',
    });
    vi.mocked(api.getInstallations).mockResolvedValue([
      {
        installationId: 77,
        accountId: 100,
        accountLogin: 'other-org',
        accountType: 'Organization',
        repositorySelection: 'all',
        status: 'active',
      },
      {
        installationId: 55,
        accountId: 88,
        accountLogin: 'acme',
        accountType: 'Organization',
        repositorySelection: 'selected',
        status: 'active',
      },
    ]);
    vi.mocked(api.getRepositories).mockResolvedValue({
      repositories: [{
        id: 1,
        name: 'alpha-service',
        fullName: 'acme/alpha-service',
        owner: { id: 88, login: 'acme', type: 'Organization' },
        description: 'The main service.',
        defaultBranch: 'main',
        visibility: 'private',
        language: 'TypeScript',
        isArchived: false,
      }],
      pagination: { page: 1, perPage: 20, totalCount: 1, hasNextPage: false, sourcePagesScanned: 1 },
    });
    vi.mocked(api.getPullRequests).mockResolvedValue({
      pullRequests: [{
        number: 42,
        title: 'Handle missing profile data',
        body: null,
        state: 'open',
        author: { id: 99, login: 'octocat', type: 'User' },
        head: { branch: 'fix/profile', sha: 'a'.repeat(40) },
        base: { branch: 'main', sha: 'b'.repeat(40) },
        createdAt: '2026-11-20T10:00:00Z',
        updatedAt: '2026-11-29T10:00:00Z',
        closedAt: null,
        mergedAt: null,
        draft: false,
        merged: false,
        mergeable: null,
        additions: 12,
        deletions: 3,
        changedFiles: 2,
        repository: {
          id: 1,
          name: 'alpha-service',
          fullName: 'acme/alpha-service',
          htmlUrl: 'https://github.com/acme/alpha-service',
        },
        htmlUrl: 'https://github.com/acme/alpha-service/pull/42',
        labels: [],
        assignees: [],
      }],
      pagination: { page: 1, perPage: 20, totalCount: null, hasNextPage: false },
    });
    vi.mocked(api.getPullRequestDetails).mockResolvedValue({
      number: 42,
      title: 'Handle missing profile data',
      body: null,
      state: 'open',
      author: { id: 99, login: 'octocat', type: 'User' },
      head: { branch: 'fix/profile', sha: 'a'.repeat(40) },
      base: { branch: 'main', sha: 'b'.repeat(40) },
      createdAt: '2026-11-20T10:00:00Z',
      updatedAt: '2026-11-29T10:00:00Z',
      closedAt: null,
      mergedAt: null,
      draft: false,
      merged: false,
      mergeable: null,
      additions: 12,
      deletions: 3,
      changedFiles: 2,
      repository: {
        id: 1,
        name: 'alpha-service',
        fullName: 'acme/alpha-service',
        htmlUrl: 'https://github.com/acme/alpha-service',
      },
      htmlUrl: 'https://github.com/acme/alpha-service/pull/42',
      labels: [],
      assignees: [],
    });
    vi.mocked(api.runReview).mockResolvedValue(review);
    vi.mocked(api.getReviewHistorySummaries).mockResolvedValue([]);
  });

  it.each([320, 375, 390, 430, 768, 1024, 1280])('routes authenticated users directly to the full workspace at %i px', async (viewportWidth) => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: viewportWidth });
    render(<App />);

    expect(await screen.findByText('@octocat')).toBeInTheDocument();
    expect(document.querySelector('.authenticated-shell')).not.toBeNull();
    expect(document.querySelector('.dashboard-workspace .dashboard-frame')).not.toBeNull();
    expect(screen.getAllByRole('button', { name: /Repositories/ }).length).toBeGreaterThan(0);
    expect(screen.queryByText('Three specialized AI agents. One unified review. Ship better code with confidence.')).not.toBeInTheDocument();
    expect(window.location.pathname).toBe('/app');
  });

  it('restores an existing session when the workspace is refreshed directly', async () => {
    window.history.replaceState(null, '', '/app');
    render(<App />);

    expect(await screen.findByText('@octocat')).toBeInTheDocument();
    expect(api.getCurrentUser).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Your repositories')).toBeInTheDocument();
    expect(window.location.pathname).toBe('/app');
  });

  it('keeps browser Back and Forward inside the authenticated workspace after selecting a repository', async () => {
    render(<App />);
    await screen.findByRole('button', { name: /alpha-service/ });
    await waitFor(() => expect(window.history.state?.patchworkWorkspace).toBe(true));

    fireEvent.click(screen.getByRole('button', { name: /alpha-service/ }));
    await screen.findByRole('heading', { name: 'Pull requests' });
    expect(window.history.state.view).toBe('pull-requests');

    window.history.back();
    expect(await screen.findByText('Your repositories')).toBeInTheDocument();
    await waitFor(() => expect(window.history.state.view).toBe('repositories'));
    expect(document.querySelector('.authenticated-shell')).not.toBeNull();

    window.history.forward();
    expect(await screen.findByRole('heading', { name: 'Pull requests' })).toBeInTheDocument();
    await waitFor(() => expect(window.history.state.view).toBe('pull-requests'));
    expect(document.querySelector('.authenticated-shell')).not.toBeNull();
  });

  it('shows Manage Repositories for the active installation and links to its GitHub settings', async () => {
    vi.mocked(api.getInstallations).mockResolvedValueOnce([{
      installationId: 55,
      accountId: 88,
      accountLogin: 'octocat',
      accountType: 'User',
      repositorySelection: 'selected',
      status: 'active',
    }]);
    render(<App />);

    const manageLink = await screen.findByRole('link', { name: /Manage Repositories/ });
    expect(manageLink).toHaveAttribute('href', 'https://github.com/settings/installations/55');
  });

  it.each([{ width: 768, initialScale: .48 }, { width: 1024, initialScale: .48 }, { width: 1280, initialScale: .48 }])(
    'shows the AI review showcase and preserves its public-page scroll expansion at $width px', async ({ width, initialScale }) => {
    const originalScrollY = Object.getOwnPropertyDescriptor(window, 'scrollY');
    const originalWidth = Object.getOwnPropertyDescriptor(window, 'innerWidth');
    const originalHeight = Object.getOwnPropertyDescriptor(window, 'innerHeight');
    vi.mocked(api.getCurrentUser).mockRejectedValueOnce(
      new ApiError('Authentication is required', 401, 'AUTHENTICATION_REQUIRED'),
    );
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 });
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 0 });
    render(<App />);
    await screen.findAllByRole('button', { name: /Connect with GitHub/ });

    const section = document.querySelector<HTMLElement>('.public-workspace-preview');
    const wrapper = section?.querySelector<HTMLElement>('.dashboard-window');
    const frame = section?.querySelector<HTMLElement>('.dashboard-frame');
    expect(section).not.toBeNull();
    expect(wrapper).not.toBeNull();
    expect(frame).not.toBeNull();
    Object.defineProperty(frame, 'scrollHeight', { configurable: true, value: 1000 });
    section!.getBoundingClientRect = () => ({ top: 500 - Number(window.scrollY) } as DOMRect);
    fireEvent.scroll(window);

    try {
      await waitFor(() => expect(section?.style.height).toBe('910px'));
      expect(wrapper?.style.getPropertyValue('--dashboard-scale')).toBe(initialScale.toFixed(4));
      expect(frame?.querySelector('.sidebar')).toBeNull();
      expect(screen.getByRole('heading', { name: 'Three agents. One unified review.' })).toBeInTheDocument();
      expect(frame?.querySelectorAll('.showcase-agent-card')).toHaveLength(3);
      expect(screen.getByText('Code quality')).toBeInTheDocument();
      expect(screen.getByText('Runtime bugs')).toBeInTheDocument();
      expect(screen.getByText('Unsafe code patterns')).toBeInTheDocument();
      expect(screen.getByText('SAMPLE REVIEW · DEMO DATA')).toBeInTheDocument();
      expect(screen.getByText('Changes requested')).toBeInTheDocument();
      expect(screen.getByText('Critical issues')).toBeInTheDocument();
      expect(screen.getByText('Warnings')).toBeInTheDocument();
      expect(screen.getByText('Suggestions')).toBeInTheDocument();
      expect(screen.queryByText('Your repositories')).not.toBeInTheDocument();
      expect(screen.getAllByRole('button', { name: /Connect with GitHub/ })).toHaveLength(2);
      expect(screen.queryByRole('link', { name: /Continue with GitHub/ })).not.toBeInTheDocument();
      expect(frame?.style.overflowY).toBe('');
      expect(section?.style.height).toBe('910px');

      const maxScale = .75;
      const releaseScroll = 500 + 800 * .2 + (1000 * maxScale - 800) / 2;
      Object.defineProperty(window, 'scrollY', { configurable: true, value: releaseScroll / 2 });
      fireEvent.scroll(window);
      const midpointScale = initialScale + (.75 - initialScale) * .5;
      await waitFor(() => expect(wrapper?.style.getPropertyValue('--dashboard-scale')).toBe(midpointScale.toFixed(4)));
      expect(frame?.querySelectorAll('.showcase-agent-card')).toHaveLength(3);

      Object.defineProperty(window, 'scrollY', { configurable: true, value: releaseScroll });
      fireEvent.scroll(window);
      await waitFor(() => expect(wrapper?.style.getPropertyValue('--dashboard-scale')).toBe(maxScale.toFixed(4)));
      expect(wrapper?.style.getPropertyValue('--dashboard-scaled-width')).toBe(
        `${Number.parseFloat(wrapper?.style.getPropertyValue('--dashboard-natural-width') || '0') * maxScale}px`,
      );
      expect(wrapper?.style.getPropertyValue('--dashboard-scaled-height')).toBe('750px');
      expect(section?.style.height).toBe('910px');

      Object.defineProperty(window, 'scrollY', { configurable: true, value: 0 });
      fireEvent.scroll(window);
      await waitFor(() => expect(wrapper?.style.getPropertyValue('--dashboard-scale')).toBe(initialScale.toFixed(4)));
    } finally {
      const restore = (target: object, key: PropertyKey, descriptor: PropertyDescriptor | undefined) => {
        if (descriptor) Object.defineProperty(target, key, descriptor);
        else Reflect.deleteProperty(target, key);
      };
      restore(window, 'scrollY', originalScrollY);
      restore(window, 'innerWidth', originalWidth);
      restore(window, 'innerHeight', originalHeight);
    }
    },
  );

  it.each([320, 375, 390, 430])('keeps the complete landing showcase at natural size on a %i px mobile viewport', async (width) => {
    const originalScrollY = Object.getOwnPropertyDescriptor(window, 'scrollY');
    const originalWidth = Object.getOwnPropertyDescriptor(window, 'innerWidth');
    vi.mocked(api.getCurrentUser).mockRejectedValueOnce(
      new ApiError('Authentication is required', 401, 'AUTHENTICATION_REQUIRED'),
    );
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 0 });

    try {
      render(<App />);
      await screen.findByRole('heading', { name: 'Three agents. One unified review.' });
      const section = document.querySelector<HTMLElement>('.public-workspace-preview');
      const frame = section?.querySelector<HTMLElement>('.dashboard-frame');
      expect(section?.classList.contains('public-workspace-mobile-static')).toBe(true);
      expect(section?.style.height).toBe('');
      expect(frame?.style.transform).toBe('');
      expect(frame?.querySelectorAll('.showcase-agent-card')).toHaveLength(3);
      expect(screen.getAllByRole('button', { name: /Connect with GitHub/ })).toHaveLength(2);
    } finally {
      const restore = (target: object, key: PropertyKey, descriptor: PropertyDescriptor | undefined) => {
        if (descriptor) Object.defineProperty(target, key, descriptor);
        else Reflect.deleteProperty(target, key);
      };
      restore(window, 'scrollY', originalScrollY);
      restore(window, 'innerWidth', originalWidth);
    }
  });

  it('shows the landing workflow, all five features, final CTA, and scrolls to features', async () => {
    vi.mocked(api.getCurrentUser).mockRejectedValueOnce(
      new ApiError('Authentication is required', 401, 'AUTHENTICATION_REQUIRED'),
    );
    render(<App />);
    await screen.findAllByRole('button', { name: /Connect with GitHub/ });

    expect(screen.getByRole('heading', { name: 'From Pull Request to Peace of Mind.' })).toBeInTheDocument();
    expect(screen.getByText('Connect your GitHub repositories.')).toBeInTheDocument();
    expect(screen.getByText('Three AI agents inspect your pull request.')).toBeInTheDocument();
    expect(screen.getByText('Get actionable findings before merging.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Ready to ship better code?' })).toBeInTheDocument();
    expect(document.querySelectorAll('.landing-feature-card')).toHaveLength(5);
    expect(screen.getByText('Identify maintainability and readability issues.')).toBeInTheDocument();
    expect(screen.getByText('Detect logic errors and runtime problems.')).toBeInTheDocument();
    expect(screen.getByText('Find vulnerabilities and unsafe code patterns.')).toBeInTheDocument();
    expect(screen.getByText('Track previous reviews and findings.')).toBeInTheDocument();
    expect(screen.getByText('Monitor the progress of AI agents during analysis.')).toBeInTheDocument();

    const features = document.querySelector<HTMLElement>('#features-section');
    const scrollIntoView = vi.fn();
    features!.scrollIntoView = scrollIntoView;
    fireEvent.click(screen.getByRole('button', { name: /Explore features/i }));
    expect(scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' });
    expect(screen.getAllByRole('button', { name: /Connect with GitHub/ })).toHaveLength(2);
  });

  it('selects a repository and pull request, runs a real API-backed review response, and shows partial findings', async () => {
    render(<App />);
    await screen.findByRole('button', { name: /alpha-service/ });
    fireEvent.change(screen.getByRole('combobox', { name: 'Select GitHub installation' }), {
      target: { value: '55' },
    });
    await waitFor(() => {
      expect(api.getRepositories).toHaveBeenLastCalledWith(55, expect.objectContaining({ page: 1, perPage: 20 }));
    });
    const repositoryButton = await screen.findByRole('button', { name: /alpha-service/ });
    fireEvent.click(repositoryButton);

    const pullRequestButton = await screen.findByRole('button', { name: /Handle missing profile data/ });
    fireEvent.click(pullRequestButton);

    fireEvent.click(await screen.findByRole('button', { name: /Run AI review/ }));

    expect(await screen.findAllByText('Partial review')).toHaveLength(2);
    expect(await screen.findByText('Guard the missing profile')).toBeInTheDocument();
    expect(screen.getByText('Diff incomplete')).toBeInTheDocument();
    expect(screen.getByText(/Security Analysis: ai provider timeout/i)).toBeInTheDocument();
    expect(api.prepareReview).toHaveBeenCalledWith(55, 'acme', 'alpha-service', 42);
    expect(api.runReview).toHaveBeenCalledWith(55, 'acme', 'alpha-service', 42, {
      reviewId: '01234567-89ab-4cde-8fab-0123456789ab',
      accessToken: 'A'.repeat(43),
      expiresAt: '2026-11-29T10:05:00.000Z',
    });
    expect(api.getRepositories).toHaveBeenLastCalledWith(55, expect.objectContaining({ page: 1, perPage: 20 }));
    expect(api.getPullRequests).toHaveBeenCalledWith(55, 'acme', 'alpha-service', expect.objectContaining({ state: 'open' }));
    expect(api.getPullRequestDetails).toHaveBeenCalledWith(55, 'acme', 'alpha-service', 42);
  });

  it('renders a failed run distinctly when no agents produce results', async () => {
    const failedReview = {
      ...review,
      status: 'failed' as const,
      findings: [],
      findingCounts: {
        ...review.findingCounts,
        agentReported: 0,
        consolidated: 0,
        bySeverity: { Critical: 0, High: 0, Medium: 0, Low: 0, Informational: 0 },
        byAgent: { 'code-analyzer': 0, 'bug-detection': 0, 'security-analysis': 0 },
      },
      agentExecutions: review.agentExecutions.map((execution) => ({
        ...execution,
        status: 'failed' as const,
        failureCode: 'AI_PROVIDER_TIMEOUT',
      })),
      errors: review.agentExecutions.map((execution) => ({
        agentId: execution.agentId,
        code: 'AI_PROVIDER_TIMEOUT',
      })),
      partialReasons: ['ALL_AGENTS_FAILED'],
    };
    vi.mocked(api.runReview).mockResolvedValue(failedReview);
    render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: /alpha-service/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Handle missing profile data/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Run AI review/ }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Review failed');
    expect(screen.queryByText('No findings in this review')).not.toBeInTheDocument();
  });

  it('shows the installation setup state when no installations are available', async () => {
    vi.mocked(api.getInstallations).mockResolvedValueOnce([]);
    render(<App />);

    expect(await screen.findByText('Connect a GitHub App installation')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /Connect GitHub/ })).toHaveLength(2);
    expect(screen.getByRole('combobox', { name: 'Select GitHub installation' })).toBeDisabled();
  });

  it('reports successful connection when an existing personal installation is linked directly', async () => {
    vi.mocked(api.getInstallations).mockResolvedValueOnce([]);
    vi.mocked(api.beginInstallationConnect).mockResolvedValue({ connected: true });
    render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: /Connect GitHub/ }));
    expect(await screen.findByText('GitHub installation connected.')).toBeInTheDocument();
  });

  it('requires Patchwork sign-in and offers the GitHub App authorization flow', async () => {
    vi.mocked(api.getCurrentUser).mockRejectedValueOnce(
      new ApiError('Authentication is required', 401, 'AUTHENTICATION_REQUIRED'),
    );
    render(<App />);

    expect(await screen.findAllByRole('button', { name: /Connect with GitHub/ })).toHaveLength(2);
    expect(document.querySelector('#landing-title')).toHaveTextContent('YOUR CODE DESERVESA BETTER REVIEW.');
    expect(document.querySelector('.authenticated-shell')).toBeNull();
    expect(document.querySelector('.dashboard-workspace')).toBeNull();
    expect(screen.getAllByRole('button', { name: /Connect with GitHub/ })).toHaveLength(2);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Continue with GitHub/ })).not.toBeInTheDocument();
    expect(window.location.pathname).toBe('/');
    expect(api.getInstallations).not.toHaveBeenCalled();
  });

  it('returns unauthenticated workspace visits to the public homepage', async () => {
    window.history.replaceState(null, '', '/app');
    vi.mocked(api.getCurrentUser).mockRejectedValueOnce(
      new ApiError('Authentication is required', 401, 'AUTHENTICATION_REQUIRED'),
    );
    render(<App />);

    expect(await screen.findAllByRole('button', { name: /Connect with GitHub/ })).toHaveLength(2);
    expect(window.location.pathname).toBe('/');
  });

  it('shows the authenticated GitHub identity and logs out', async () => {
    render(<App />);
    expect(await screen.findByText('@octocat')).toBeInTheDocument();
    expect(window.location.pathname).toBe('/app');
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));

    expect(await screen.findAllByRole('button', { name: /Connect with GitHub/ })).toHaveLength(2);
    expect(window.location.pathname).toBe('/');
    expect(api.logout).toHaveBeenCalledTimes(1);
  });

  it('keeps the sidebar fixed while repository content scrolls independently', async () => {
    render(<App />);
    await screen.findByRole('button', { name: /alpha-service/ });

    const sidebar = document.querySelector<HTMLElement>('.authenticated-shell .sidebar');
    const mainColumn = document.querySelector<HTMLElement>('.authenticated-shell .main-column');
    expect(sidebar).not.toBeNull();
    expect(mainColumn).not.toBeNull();
    expect(getComputedStyle(sidebar!).width).toBe('250px');
    expect(getComputedStyle(sidebar!).flexShrink).toBe('0');
    expect(getComputedStyle(sidebar!).overflowY).toBe('auto');
    expect(getComputedStyle(mainColumn!).overflowY).toBe('auto');
  });

  it('replaces a stale installation-state error after an existing installation reconnects', async () => {
    window.history.replaceState(null, '', '/?installation=GITHUB_INSTALLATION_STATE_INVALID');
    vi.mocked(api.beginInstallationConnect).mockResolvedValue({ connected: true });
    render(<App />);

    expect(await screen.findByRole('alert')).toHaveTextContent('The connection request expired or could not be verified. Start again.');
    fireEvent.click(await screen.findByRole('button', { name: /Connect GitHub/ }));

    expect(await screen.findByText('GitHub installation connected.')).toBeInTheDocument();
    expect(screen.queryByText('The connection request expired or could not be verified. Start again.')).not.toBeInTheDocument();
  });

  it('retries GitHub status and installation requests after an initial load failure', async () => {
    vi.mocked(api.getIntegrationStatus).mockRejectedValueOnce(new Error('Temporary network failure'));
    vi.mocked(api.getInstallations).mockRejectedValueOnce(new Error('Temporary network failure'));
    render(<App />);

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load GitHub installations');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByText('GitHub connected')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Select GitHub installation' })).not.toBeDisabled();
    expect(api.getIntegrationStatus).toHaveBeenCalledTimes(2);
    expect(api.getInstallations).toHaveBeenCalledTimes(2);
  });

  it('renders only validated live lifecycle events and deduplicates replayed events', async () => {
    let finishReview: ((result: ReviewExecution) => void) | undefined;
    vi.mocked(api.runReview).mockImplementation(() => new Promise((resolve) => {
      finishReview = resolve;
    }));
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: /alpha-service/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Handle missing profile data/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Run AI review/ }));
    await waitFor(() => expect(api.runReview).toHaveBeenCalled());

    const liveEvent = {
      eventId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      sequence: 2,
      reviewId: '01234567-89ab-4cde-8fab-0123456789ab',
      installationId: 55,
      repository: 'acme/alpha-service',
      pullRequestNumber: 42,
      timestamp: '2026-11-29T10:00:00.000Z',
      type: 'agent:started',
      agentId: 'code-analyzer',
      status: 'running',
    };
    socketState.anyListener?.('agent:started', liveEvent);
    socketState.anyListener?.('agent:started', liveEvent);

    expect(await screen.findByText('Code Analyzer is running')).toBeInTheDocument();
    expect(screen.getAllByText('Code Analyzer: running')).toHaveLength(1);
    expect(createReviewSocket).toHaveBeenCalledTimes(1);

    finishReview?.(review);
    expect(await screen.findByText('Guard the missing profile')).toBeInTheDocument();
  });

  it('disconnects the active socket when the dashboard unmounts', async () => {
    vi.mocked(api.runReview).mockImplementation(() => new Promise(() => undefined));
    const { unmount } = render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: /alpha-service/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Handle missing profile data/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Run AI review/ }));
    await waitFor(() => expect(api.runReview).toHaveBeenCalled());

    unmount();
    expect(socketState.disconnectCalls).toBeGreaterThan(0);
  });

  it('keeps the active review socket connected while navigating to history', async () => {
    vi.mocked(api.runReview).mockImplementation(() => new Promise(() => undefined));
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: /alpha-service/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Handle missing profile data/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Run AI review/ }));
    await waitFor(() => expect(api.runReview).toHaveBeenCalled());

    fireEvent.click(screen.getByRole('button', { name: 'Review history' }));

    expect(await screen.findByText('No saved reviews yet')).toBeInTheDocument();
    expect(socketState.disconnectCalls).toBe(0);
    expect(createReviewSocket).toHaveBeenCalledTimes(1);
  });
});
