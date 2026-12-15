import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Bell,
  BookOpenCheck,
  Bug,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Clock3,
  Code2,
  FileCode2,
  GitBranch,
  GitPullRequest,
  Github,
  Globe2,
  LockKeyhole,
  Layers,
  LogOut,
  Menu,
  RefreshCw,
  Search,
  Shield,
  Sparkles,
  X,
} from 'lucide-react';
import { ApiError, api } from './api';
import FindingsPanel from './components/FindingsPanel';
import FindingRejectionDiagnosticsPanel from './components/FindingRejectionDiagnosticsPanel';
import ReviewHistoryView from './components/ReviewHistoryView';
import { createReviewSocket } from './review-socket';
import { reviewProgressEventSchema, type ParsedReviewProgressEvent } from './review-progress';
import {
  reviewExecutionSchema,
  type AgentExecution,
  type AgentId,
  type GitHubInstallation,
  type IntegrationStatus,
  type PullRequestDetail,
  type PullRequest,
  type PullRequestPage,
  type Repository,
  type RepositoryPage,
  type ReviewExecution,
  type AuthenticatedUser,
  type Visibility,
} from './types';

type View = 'repositories' | 'pull-requests' | 'review' | 'history';
type LoadState = 'idle' | 'loading' | 'success' | 'error';
interface WorkspaceNavigationState {
  patchworkWorkspace: true;
  view: View;
  installationId: number | null;
  selectedRepository: Repository | null;
  selectedPullRequest: PullRequest | null;
}

const agentDetails: Record<AgentId, { label: string; description: string; icon: typeof Code2 }> = {
  'code-analyzer': {
    label: 'Code Analyzer',
    description: 'Code quality and maintainability',
    icon: Code2,
  },
  'bug-detection': {
    label: 'Bug Detection',
    description: 'Logic errors, runtime issues and regressions',
    icon: Bug,
  },
  'security-analysis': {
    label: 'Security Analysis',
    description: 'Vulnerabilities and unsafe code patterns',
    icon: Shield,
  },
};
const reviewAgentOrder: AgentId[] = ['code-analyzer', 'bug-detection', 'security-analysis'];

const severities = [
  { name: 'Critical', className: 'severity-critical' },
  { name: 'High', className: 'severity-high' },
  { name: 'Medium', className: 'severity-medium' },
  { name: 'Low', className: 'severity-low' },
  { name: 'Informational', className: 'severity-info' },
] as const;

export default function App() {
  const [user, setUser] = useState<AuthenticatedUser | null>(null);
  const [authState, setAuthState] = useState<LoadState>('loading');
  const [authError, setAuthError] = useState('');
  const [logoutError, setLogoutError] = useState('');
  const installationResult = getInstallationResultMessage();

  useEffect(() => {
    let active = true;
    api.getCurrentUser().then((authenticatedUser) => {
      if (!active) return;
      if (window.location.pathname === '/') {
        window.history.replaceState(null, '', `/app${window.location.search}${window.location.hash}`);
      }
      setUser(authenticatedUser);
      setAuthState('success');
    }).catch((error: unknown) => {
      if (!active) return;
      if (error instanceof ApiError && error.status === 401) {
        if (window.location.pathname === '/app') {
          window.history.replaceState(null, '', `/${window.location.search}${window.location.hash}`);
        }
        setAuthState('idle');
        return;
      }
      setAuthError(getErrorMessage(error));
      setAuthState('error');
    });
    return () => { active = false; };
  }, []);

  const logout = async () => {
    setLogoutError('');
    try {
      await api.logout();
      setUser(null);
      setAuthState('idle');
      window.history.replaceState(null, '', `/${window.location.search}${window.location.hash}`);
    } catch (error) {
      setLogoutError(getErrorMessage(error));
    }
  };

  if (authState === 'loading') {
    return <AuthLoadingView />;
  }
  if (authState === 'error') {
    return <LoginView error={authError} />;
  }
  if (!user) {
    return <LoginView error={getOAuthErrorMessage()} />;
  }
  return (
    <AuthenticatedDashboard
      user={user}
      logout={logout}
      logoutError={logoutError}
      installationResult={installationResult}
    />
  );
}

function AuthLoadingView() {
  return (
    <main className="auth-page">
      <div className="auth-card" role="status">Checking your Patchwork session…</div>
    </main>
  );
}

function LoginView(props: { error: string }) {
  const previewSection = useRef<HTMLElement | null>(null);

  useLayoutEffect(() => {
    const section = previewSection.current;
    const stage = section?.querySelector<HTMLElement>('.dashboard-stage');
    const windowFrame = section?.querySelector<HTMLElement>('.dashboard-window');
    const frame = section?.querySelector<HTMLElement>('.dashboard-frame');
    if (!section || !stage || !windowFrame || !frame) return;

    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    if (reducedMotion) {
      section.classList.add('public-workspace-reduced-motion');
      return;
    }

    let naturalWidth = 0;
    let naturalHeight = 0;
    let currentProgress = 0;
    let animationFrame = 0;
    let disposed = false;
    const useStaticMobilePreview = () => {
      const isMobile = window.innerWidth <= 760;
      section.classList.toggle('public-workspace-mobile-static', isMobile);
      if (!isMobile) return false;

      section.style.removeProperty('height');
      stage.style.removeProperty('height');
      stage.style.removeProperty('top');
      frame.style.removeProperty('width');
      frame.style.removeProperty('transform');
      [
        '--dashboard-natural-width',
        '--dashboard-natural-height',
        '--dashboard-scaled-width',
        '--dashboard-scaled-height',
        '--dashboard-scale',
        '--dashboard-radius',
        '--dashboard-shadow-y',
        '--dashboard-shadow-blur',
        '--dashboard-shadow-opacity',
      ].forEach((property) => windowFrame.style.removeProperty(property));
      return true;
    };
    const measure = () => {
      const canvasWidth = section.closest<HTMLElement>('.site-canvas')?.clientWidth || window.innerWidth;
      naturalWidth = Math.min(canvasWidth * .91, 1260);
      frame.style.width = `${naturalWidth}px`;
      naturalHeight = frame.scrollHeight;
    };
    const update = () => {
      animationFrame = 0;
      if (disposed) return;
      if (useStaticMobilePreview()) return;
      if (!naturalWidth || !naturalHeight) measure();
      const initialScale = .48;
      const maxScale = .75;
      const trackDistance = Math.max(1, window.innerHeight * .2);
      const sectionTop = section.getBoundingClientRect().top + window.scrollY;
      const finalHeight = naturalHeight * maxScale;
      const releaseDistance = Math.max(1, sectionTop + trackDistance + (finalHeight - window.innerHeight) / 2);
      const targetProgress = Math.min(1, Math.max(0, window.scrollY / releaseDistance));
      currentProgress += (targetProgress - currentProgress) * .22;
      if (Math.abs(targetProgress - currentProgress) < .001) currentProgress = targetProgress;

      const scale = initialScale + (maxScale - initialScale) * currentProgress;
      const scaledWidth = naturalWidth * scale;
      const scaledHeight = naturalHeight * scale;
      section.style.height = `${finalHeight + trackDistance}px`;
      windowFrame.style.setProperty('--dashboard-natural-width', `${naturalWidth}px`);
      windowFrame.style.setProperty('--dashboard-natural-height', `${naturalHeight}px`);
      windowFrame.style.setProperty('--dashboard-scaled-width', `${scaledWidth}px`);
      windowFrame.style.setProperty('--dashboard-scaled-height', `${scaledHeight}px`);
      windowFrame.style.setProperty('--dashboard-scale', scale.toFixed(4));
      windowFrame.style.setProperty('--dashboard-radius', `${15 - currentProgress * 7}px`);
      windowFrame.style.setProperty('--dashboard-shadow-y', `${24 - currentProgress * 16}px`);
      windowFrame.style.setProperty('--dashboard-shadow-blur', `${62 - currentProgress * 34}px`);
      windowFrame.style.setProperty('--dashboard-shadow-opacity', `${.21 - currentProgress * .13}`);
      stage.style.height = `${scaledHeight}px`;
      stage.style.top = `${(window.innerHeight - scaledHeight) / 2}px`;
      frame.style.transform = `translate(-50%, -50%) scale(${scale})`;

      if (currentProgress !== targetProgress) animationFrame = requestAnimationFrame(update);
    };
    const scheduleUpdate = () => {
      if (!animationFrame) animationFrame = requestAnimationFrame(update);
    };
    const handleResize = () => {
      if (!useStaticMobilePreview()) measure();
      scheduleUpdate();
    };
    const resizeObserver = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => {
      if (!useStaticMobilePreview()) measure();
      scheduleUpdate();
    });
    if (!useStaticMobilePreview()) measure();
    update();
    resizeObserver?.observe(frame);
    window.addEventListener('scroll', scheduleUpdate, { passive: true });
    window.addEventListener('resize', handleResize);
    return () => {
      disposed = true;
      cancelAnimationFrame(animationFrame);
      resizeObserver?.disconnect();
      window.removeEventListener('scroll', scheduleUpdate);
      window.removeEventListener('resize', handleResize);
    };
  }, []);

  return (
    <main className="app-shell public-shell">
      <div className="site-canvas">
        <header className="site-nav public-site-nav">
          <span className="site-brand-copy"><strong>patchwork</strong><small>GitHub PR Review</small></span>
          <span className="site-nav-actions">GitHub PR Review</span>
          <div className="public-mobile-actions">
            <button type="button" aria-label="Connect with GitHub" onClick={() => window.location.assign(api.getLoginUrl())}><Github aria-hidden="true" /></button>
            <button type="button" aria-label="Explore features" onClick={() => document.getElementById('features-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}><Menu aria-hidden="true" /></button>
          </div>
        </header>
        <LandingHero
          onStart={() => window.location.assign(api.getLoginUrl())}
          onExplore={() => document.getElementById('features-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
        />
        {props.error && <p className="auth-error public-auth-error" role="alert">{props.error}</p>}
        <PublicWorkspacePreview sectionRef={previewSection} />
        <PublicLandingSections onStart={() => window.location.assign(api.getLoginUrl())} />
      </div>
    </main>
  );
}

function PublicWorkspacePreview({ sectionRef }: { sectionRef: { current: HTMLElement | null } }) {
  return (
    <section ref={sectionRef} className="dashboard-scroll-section public-workspace-preview" aria-label="AI pull request review preview">
      <div className="dashboard-stage">
        <div className="dashboard-window">
          <div className="dashboard-frame">
            <main className="ai-review-showcase" aria-label="Demo of Patchwork's unified AI review">
              <div className="showcase-demo-tag">SAMPLE REVIEW · DEMO DATA</div>
              <header className="showcase-heading">
                <span className="eyebrow-muted">PATCHWORK REVIEW ENGINE</span>
                <h2>Three agents. One unified review.</h2>
                <p>Specialized analysis comes together in one clear, actionable result.</p>
              </header>
              <div className="showcase-agent-grid" aria-label="Three AI review agents">
                <article className="showcase-agent-card showcase-agent-code">
                  <span className="showcase-agent-icon"><Code2 className="size-5" aria-hidden="true" /></span>
                  <h3>Code Analyzer</h3>
                  <ul><li>Code quality</li><li>Readability</li><li>Maintainability</li></ul>
                  <span className="showcase-agent-state"><CheckCircle2 className="size-3.5" aria-hidden="true" /> Analysis complete</span>
                </article>
                <article className="showcase-agent-card showcase-agent-bug">
                  <span className="showcase-agent-icon"><Bug className="size-5" aria-hidden="true" /></span>
                  <h3>Bug Detection</h3>
                  <ul><li>Logic errors</li><li>Runtime bugs</li><li>Regressions</li></ul>
                  <span className="showcase-agent-state"><CheckCircle2 className="size-3.5" aria-hidden="true" /> Analysis complete</span>
                </article>
                <article className="showcase-agent-card showcase-agent-security">
                  <span className="showcase-agent-icon"><Shield className="size-5" aria-hidden="true" /></span>
                  <h3>Security Analysis</h3>
                  <ul><li>Vulnerabilities</li><li>Unsafe code patterns</li><li>Security risks</li></ul>
                  <span className="showcase-agent-state"><CheckCircle2 className="size-3.5" aria-hidden="true" /> Analysis complete</span>
                </article>
              </div>
              <div className="showcase-agent-connector" aria-hidden="true"><span><Sparkles className="size-4" /></span></div>
              <article className="showcase-unified-card" aria-label="Unified review">
                <span className="showcase-unified-icon"><Layers className="size-5" aria-hidden="true" /></span>
                <div><h3>Unified Review</h3><p>Insights from all three agents, combined into one clear, actionable review.</p></div>
              </article>
              <section className="showcase-summary" aria-label="Demo unified review summary">
                <div className="showcase-summary-heading">
                  <div><span className="eyebrow-muted">UNIFIED REVIEW SUMMARY · DEMO</span><h3>Changes requested</h3><p>Illustrative findings from a sample pull request.</p></div>
                  <span className="showcase-status"><CircleAlert className="size-4" aria-hidden="true" /> Needs attention</span>
                </div>
                <div className="showcase-issue-counts">
                  <div className="showcase-count-critical"><strong>1</strong><span>Critical issues</span></div>
                  <div className="showcase-count-warning"><strong>2</strong><span>Warnings</span></div>
                  <div className="showcase-count-suggestion"><strong>3</strong><span>Suggestions</span></div>
                </div>
              </section>
            </main>
          </div>
        </div>
      </div>
    </section>
  );
}

function PublicLandingSections({ onStart }: { onStart: () => void }) {
  useEffect(() => {
    const sections = [...document.querySelectorAll<HTMLElement>('[data-scroll-reveal]')];
    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    if (reduceMotion || typeof IntersectionObserver === 'undefined') {
      sections.forEach((section) => section.classList.add('is-revealed'));
      return;
    }

    const observer = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        entry.target.classList.add('is-revealed');
        observer.unobserve(entry.target);
      });
    }, { threshold: .12, rootMargin: '0px 0px -36px 0px' });
    sections.forEach((section) => observer.observe(section));
    return () => observer.disconnect();
  }, []);

  const workflow = [
    { number: '01', title: 'Connect', description: 'Connect your GitHub repositories.', icon: Github },
    { number: '02', title: 'Analyze', description: 'Three AI agents inspect your pull request.', icon: Sparkles },
    { number: '03', title: 'Improve', description: 'Get actionable findings before merging.', icon: CheckCircle2 },
  ];
  const features = [
    { title: 'Code Quality Insights', description: 'Identify maintainability and readability issues.', icon: Code2, color: 'feature-violet' },
    { title: 'Intelligent Bug Detection', description: 'Detect logic errors and runtime problems.', icon: Bug, color: 'feature-amber' },
    { title: 'Security Review', description: 'Find vulnerabilities and unsafe code patterns.', icon: Shield, color: 'feature-rose' },
    { title: 'Unified Review History', description: 'Track previous reviews and findings.', icon: Clock3, color: 'feature-blue' },
    { title: 'Review Progress', description: 'Monitor the progress of AI agents during analysis.', icon: Activity, color: 'feature-green' },
  ];

  return (
    <>
      <section className="landing-workflow-section" data-scroll-reveal aria-labelledby="workflow-title">
        <div className="landing-section-inner">
          <div className="landing-section-heading">
            <span className="eyebrow-muted">A CLEARER REVIEW FLOW</span>
            <h2 id="workflow-title">From Pull Request to Peace of Mind.</h2>
            <p>Patchwork examines every change through three specialized AI agents, bringing code quality, bug detection and security insights together in one actionable review.</p>
          </div>
          <div className="workflow-steps">
            {workflow.map(({ number, title, description, icon: Icon }) => (
              <article className="workflow-step" key={number}>
                <div className="workflow-step-top"><span>{number}</span><Icon className="size-5" aria-hidden="true" /></div>
                <h3>{title}</h3><p>{description}</p>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section id="features-section" className="landing-features-section" data-scroll-reveal aria-labelledby="landing-features-title">
        <div className="landing-section-inner">
          <div className="landing-section-heading">
            <span className="eyebrow-muted">BUILT FOR BETTER PULL REQUESTS</span>
            <h2 id="landing-features-title">Everything you need for a clearer review.</h2>
          </div>
          <div className="landing-feature-grid">
            {features.map(({ title, description, icon: Icon, color }) => (
              <article className="landing-feature-card" key={title}>
                <span className={`landing-feature-icon ${color}`}><Icon className="size-5" aria-hidden="true" /></span>
                <h3>{title}</h3><p>{description}</p>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section className="landing-final-cta" data-scroll-reveal aria-labelledby="landing-final-cta-title">
        <div className="landing-final-cta-inner">
          <span className="eyebrow-muted">PATCHWORK · GITHUB PR REVIEW</span>
          <h2 id="landing-final-cta-title">Ready to ship better code?</h2>
          <p>Connect your GitHub account and let Patchwork review your next pull request.</p>
          <button className="landing-primary" type="button" onClick={onStart}><Github className="size-4" aria-hidden="true" /> Connect with GitHub</button>
        </div>
      </section>
    </>
  );
}

function getOAuthErrorMessage(): string {
  const code = new URLSearchParams(window.location.search).get('auth_error');
  switch (code) {
    case 'state':
      return 'Sign-in expired or could not be verified. Please try again.';
    case 'denied':
      return 'GitHub authorization was declined.';
    case 'unavailable':
      return 'GitHub sign-in is not configured. Contact the Patchwork administrator.';
    case 'failed':
      return 'GitHub sign-in could not be completed. Please try again.';
    default:
      return '';
  }
}

function createWorkspaceNavigationState(
  view: View,
  installationId: number | null,
  selectedRepository: Repository | null,
  selectedPullRequest: PullRequest | null,
): WorkspaceNavigationState {
  return {
    patchworkWorkspace: true,
    view,
    installationId,
    selectedRepository,
    selectedPullRequest,
  };
}

function getWorkspaceNavigationState(value: unknown): WorkspaceNavigationState | null {
  if (typeof value !== 'object' || value === null) return null;
  const state = value as Partial<WorkspaceNavigationState>;
  if (state.patchworkWorkspace !== true
    || !['repositories', 'pull-requests', 'review', 'history'].includes(state.view ?? '')
    || (state.installationId !== null
      && (typeof state.installationId !== 'number' || !Number.isSafeInteger(state.installationId) || state.installationId <= 0))) {
    return null;
  }
  return state as WorkspaceNavigationState;
}

function getInstallationSettingsUrl(installation: GitHubInstallation): string {
  const settingsPath = installation.accountType === 'Organization'
    ? `/organizations/${encodeURIComponent(installation.accountLogin)}/settings/installations/${installation.installationId}`
    : `/settings/installations/${installation.installationId}`;
  return new URL(settingsPath, 'https://github.com').toString();
}

function getInstallationResultMessage(): { success: boolean; message: string } | null {
  const result = new URLSearchParams(window.location.search).get('installation');
  if (result === 'connected') {
    return { success: true, message: 'GitHub installation connected. Your accessible repositories are loading.' };
  }
  if (result === 'updated') {
    return { success: true, message: 'GitHub repository access updated. Your accessible repositories are loading.' };
  }
  const messages: Record<string, string> = {
    GITHUB_INSTALLATION_STATE_INVALID: 'The connection request expired or could not be verified. Start again.',
    GITHUB_INSTALLATION_CALLBACK_INVALID: 'GitHub did not complete the installation setup. Try again.',
    GITHUB_INSTALLATION_OWNER_MISMATCH: 'That installation belongs to a different GitHub account. Sign in with its owner account and try again.',
    GITHUB_INSTALLATION_NOT_CONFIGURED: 'GitHub installation linking is not configured. Contact the Patchwork administrator.',
  };
  return result && messages[result] ? { success: false, message: messages[result] } : null;
}

function AuthenticatedDashboard(props: {
  user: AuthenticatedUser;
  logout: () => Promise<void>;
  logoutError: string;
  installationResult: { success: boolean; message: string } | null;
}) {
  const initialNavigation = getWorkspaceNavigationState(window.history.state);
  const [view, setView] = useState<View>(initialNavigation?.view ?? 'repositories');
  const [installationNotice, setInstallationNotice] = useState(props.installationResult);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [integrationStatus, setIntegrationStatus] = useState<IntegrationStatus | null>(null);
  const [integrationStatusUnavailable, setIntegrationStatusUnavailable] = useState(false);
  const [installations, setInstallations] = useState<GitHubInstallation[]>([]);
  const [installationId, setInstallationId] = useState<number | null>(initialNavigation?.installationId ?? null);
  const [installationState, setInstallationState] = useState<LoadState>('loading');
  const [installationError, setInstallationError] = useState('');
  const [connectError, setConnectError] = useState('');
  const [connectPending, setConnectPending] = useState(false);
  const [connectSuccess, setConnectSuccess] = useState('');
  const [connectionRetry, setConnectionRetry] = useState(0);
  const [repositoryPage, setRepositoryPage] = useState<RepositoryPage | null>(null);
  const [repositoriesState, setRepositoriesState] = useState<LoadState>('idle');
  const [repositoriesError, setRepositoriesError] = useState('');
  const [repositoryRetry, setRepositoryRetry] = useState(0);
  const [repositoryPageNumber, setRepositoryPageNumber] = useState(1);
  const [repositorySearch, setRepositorySearch] = useState('');
  const [repositoryQuery, setRepositoryQuery] = useState('');
  const [visibility, setVisibility] = useState<Visibility | 'all'>('all');
  const [selectedRepository, setSelectedRepository] = useState<Repository | null>(initialNavigation?.selectedRepository ?? null);
  const [pullRequestPage, setPullRequestPage] = useState<PullRequestPage | null>(null);
  const [pullRequestsState, setPullRequestsState] = useState<LoadState>('idle');
  const [pullRequestsError, setPullRequestsError] = useState('');
  const [pullRequestRetry, setPullRequestRetry] = useState(0);
  const [pullRequestPageNumber, setPullRequestPageNumber] = useState(1);
  const [pullRequestState, setPullRequestState] = useState<'open' | 'closed' | 'all'>('open');
  const [selectedPullRequest, setSelectedPullRequest] = useState<PullRequest | null>(initialNavigation?.selectedPullRequest ?? null);
  const [pullRequestDetailState, setPullRequestDetailState] = useState<LoadState>('idle');
  const [pullRequestDetailError, setPullRequestDetailError] = useState('');
  const pullRequestDetailRequest = useRef(0);
  const reviewRunSequence = useRef(0);
  const activeReviewSocket = useRef<ReturnType<typeof createReviewSocket> | null>(null);
  const activeReviewId = useRef<string | null>(null);
  const seenProgressEvents = useRef(new Set<string>());
  const [review, setReview] = useState<ReviewExecution | null>(null);
  const [reviewState, setReviewState] = useState<LoadState>('idle');
  const [reviewError, setReviewError] = useState('');
  const [reviewProgress, setReviewProgress] = useState<ParsedReviewProgressEvent[]>([]);
  const [socketConnected, setSocketConnected] = useState(false);

  useEffect(() => () => {
    activeReviewSocket.current?.disconnect();
  }, []);

  useEffect(() => {
    if (!getWorkspaceNavigationState(window.history.state)) {
      window.history.replaceState(
        createWorkspaceNavigationState(view, installationId, selectedRepository, selectedPullRequest),
        '',
        `${window.location.pathname}${window.location.search}${window.location.hash}`,
      );
    }

    const restoreNavigation = (event: PopStateEvent) => {
      const navigation = getWorkspaceNavigationState(event.state);
      activeReviewSocket.current?.disconnect();
      activeReviewSocket.current = null;
      activeReviewId.current = null;
      pullRequestDetailRequest.current += 1;
      setMobileNavOpen(false);
      setReview(null);
      setReviewProgress([]);
      setReviewState('idle');
      if (!navigation) {
        setView('repositories');
        setSelectedRepository(null);
        setSelectedPullRequest(null);
        return;
      }

      setView(navigation.view);
      setInstallationId(navigation.installationId);
      setSelectedRepository(navigation.selectedRepository);
      setSelectedPullRequest(navigation.selectedPullRequest);
    };

    window.addEventListener('popstate', restoreNavigation);
    return () => window.removeEventListener('popstate', restoreNavigation);
  }, []);

  useEffect(() => {
    const currentNavigation = getWorkspaceNavigationState(window.history.state);
    if (!currentNavigation || currentNavigation.installationId !== null || installationId === null) return;
    window.history.replaceState(
      { ...currentNavigation, installationId },
      '',
      `${window.location.pathname}${window.location.search}${window.location.hash}`,
    );
  }, [installationId]);

  useEffect(() => {
    let active = true;
    setInstallationState('loading');
    Promise.allSettled([api.getIntegrationStatus(), api.getInstallations()]).then((results) => {
      if (!active) return;
      const [statusResult, installationsResult] = results;
      if (statusResult.status === 'fulfilled') {
        setIntegrationStatus(statusResult.value);
        setIntegrationStatusUnavailable(false);
      } else {
        setIntegrationStatusUnavailable(true);
      }
      if (installationsResult.status === 'fulfilled') {
        setInstallations(installationsResult.value);
        const activeInstallation = installationsResult.value.find((item) => item.status === 'active');
        setInstallationId((current) => current ?? activeInstallation?.installationId ?? null);
        setInstallationState('success');
        setInstallationError('');
      } else {
        setInstallationState('error');
        setInstallationError(getErrorMessage(installationsResult.reason));
      }
      if (statusResult.status === 'rejected' && installationsResult.status === 'fulfilled') {
        setIntegrationStatus(null);
      }
    });
    return () => { active = false; };
  }, [connectionRetry]);

  useEffect(() => {
    const timer = window.setTimeout(() => setRepositoryQuery(repositorySearch.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [repositorySearch]);

  useEffect(() => {
    if (installationId === null
      || installations.find((item) => item.installationId === installationId)?.status !== 'active') {
      setRepositoryPage(null);
      setRepositoriesState('idle');
      return;
    }

    let active = true;
    setRepositoriesState('loading');
    setRepositoriesError('');
    setRepositoryPage(null);
    api.getRepositories(installationId, {
      page: repositoryPageNumber,
      perPage: 20,
      search: repositoryQuery,
      visibility,
    }).then((result) => {
      if (!active) return;
      setRepositoryPage(result);
      setRepositoriesState('success');
    }).catch((error: unknown) => {
      if (!active) return;
      setRepositoriesError(getErrorMessage(error));
      setRepositoriesState('error');
    });
    return () => { active = false; };
  }, [installationId, installations, repositoryPageNumber, repositoryQuery, repositoryRetry, visibility]);

  useEffect(() => {
    if (installationId === null || !selectedRepository
      || installations.find((item) => item.installationId === installationId)?.status !== 'active') {
      setPullRequestPage(null);
      setPullRequestsState('idle');
      return;
    }

    let active = true;
    setPullRequestsState('loading');
    setPullRequestsError('');
    setPullRequestPage(null);
    api.getPullRequests(installationId, selectedRepository.owner.login, selectedRepository.name, {
      page: pullRequestPageNumber,
      perPage: 20,
      state: pullRequestState,
    }).then((result) => {
      if (!active) return;
      setPullRequestPage(result);
      setPullRequestsState('success');
    }).catch((error: unknown) => {
      if (!active) return;
      setPullRequestsError(getErrorMessage(error));
      setPullRequestsState('error');
    });
    return () => { active = false; };
  }, [installationId, installations, pullRequestPageNumber, pullRequestRetry, pullRequestState, selectedRepository]);

  const selectedInstallation = useMemo(
    () => installations.find((item) => item.installationId === installationId) ?? null,
    [installationId, installations],
  );
  const activeInstallation = selectedInstallation?.status === 'active';

  const connectGitHub = async () => {
    setConnectPending(true);
    setConnectError('');
    setConnectSuccess('');
    try {
      const result = await api.beginInstallationConnect();
      if (result.connected) {
        setConnectSuccess('GitHub installation connected.');
        setInstallationNotice(null);
        const currentUrl = new URL(window.location.href);
        currentUrl.searchParams.delete('installation');
        window.history.replaceState(window.history.state, '', `${currentUrl.pathname}${currentUrl.search}${currentUrl.hash}`);
        setConnectionRetry((retry) => retry + 1);
        setConnectPending(false);
      } else {
        window.location.assign(result.authorizationUrl);
      }
    } catch (error) {
      setConnectError(getErrorMessage(error));
      setConnectPending(false);
    }
  };

  const selectInstallation = (value: string) => {
    reviewRunSequence.current += 1;
    activeReviewSocket.current?.disconnect();
    activeReviewSocket.current = null;
    activeReviewId.current = null;
    pullRequestDetailRequest.current += 1;
    const nextInstallationId = value ? Number(value) : null;
    window.history.pushState(
      createWorkspaceNavigationState('repositories', nextInstallationId, null, null),
      '',
      `${window.location.pathname}${window.location.search}${window.location.hash}`,
    );
    setInstallationId(nextInstallationId);
    setSelectedRepository(null);
    setSelectedPullRequest(null);
    setReview(null);
    setReviewProgress([]);
    setReviewState('idle');
    setView('repositories');
    setRepositoryPageNumber(1);
  };

  const selectRepository = (repository: Repository) => {
    reviewRunSequence.current += 1;
    activeReviewSocket.current?.disconnect();
    activeReviewSocket.current = null;
    activeReviewId.current = null;
    pullRequestDetailRequest.current += 1;
    window.history.pushState(
      createWorkspaceNavigationState('pull-requests', installationId, repository, null),
      '',
      `${window.location.pathname}${window.location.search}${window.location.hash}`,
    );
    setSelectedRepository(repository);
    setSelectedPullRequest(null);
    setReview(null);
    setReviewProgress([]);
    setReviewState('idle');
    setPullRequestPageNumber(1);
    setPullRequestState('open');
    setView('pull-requests');
  };

  const selectPullRequest = (pullRequest: PullRequest) => {
    reviewRunSequence.current += 1;
    activeReviewSocket.current?.disconnect();
    activeReviewSocket.current = null;
    activeReviewId.current = null;
    window.history.pushState(
      createWorkspaceNavigationState('review', installationId, selectedRepository, pullRequest),
      '',
      `${window.location.pathname}${window.location.search}${window.location.hash}`,
    );
    setSelectedPullRequest(pullRequest);
    setPullRequestDetailState('loading');
    setPullRequestDetailError('');
    setReview(null);
    setReviewProgress([]);
    setReviewError('');
    setReviewState('idle');
    setView('review');
    const requestId = ++pullRequestDetailRequest.current;
    if (!installationId || !selectedRepository) return;
    api.getPullRequestDetails(
      installationId,
      selectedRepository.owner.login,
      selectedRepository.name,
      pullRequest.number,
    ).then((details) => {
      if (requestId !== pullRequestDetailRequest.current) return;
      setSelectedPullRequest(mergePullRequestDetails(pullRequest, details));
      setPullRequestDetailState('success');
    }).catch((error: unknown) => {
      if (requestId !== pullRequestDetailRequest.current) return;
      setPullRequestDetailError(getErrorMessage(error));
      setPullRequestDetailState('error');
    });
  };

  const runReview = async () => {
    if (!installationId || !selectedRepository || !selectedPullRequest || !activeInstallation) return;
    const requestId = ++reviewRunSequence.current;
    let reviewSocket: ReturnType<typeof createReviewSocket> | null = null;
    activeReviewSocket.current?.disconnect();
    activeReviewSocket.current = null;
    activeReviewId.current = null;
    setReview(null);
    setReviewError('');
    setReviewState('loading');
    setReviewProgress([]);
    setSocketConnected(false);
    seenProgressEvents.current.clear();
    try {
      const subscription = await api.prepareReview(
        installationId,
        selectedRepository.owner.login,
        selectedRepository.name,
        selectedPullRequest.number,
      );
      if (requestId !== reviewRunSequence.current) {
        await api.runReview(
          installationId,
          selectedRepository.owner.login,
          selectedRepository.name,
          selectedPullRequest.number,
          subscription,
        );
        return;
      }
      activeReviewId.current = subscription.reviewId;
      reviewSocket = createReviewSocket({
        reviewId: subscription.reviewId,
        accessToken: subscription.accessToken,
      });
      activeReviewSocket.current = reviewSocket;
      reviewSocket.onAny((eventName, payload: unknown) => {
        const parsed = reviewProgressEventSchema.safeParse(payload);
        if (!parsed.success
          || parsed.data.type !== eventName
          || parsed.data.reviewId !== activeReviewId.current
          || seenProgressEvents.current.has(parsed.data.eventId)) return;
        seenProgressEvents.current.add(parsed.data.eventId);
        setReviewProgress((events) =>
          [...events, parsed.data].sort((left, right) => left.sequence - right.sequence));
      });
      const subscribed = await connectReviewSocket(
        reviewSocket,
        subscription.reviewId,
        (connected) => {
          if (requestId === reviewRunSequence.current) setSocketConnected(connected);
        },
      );
      if (!subscribed) setSocketConnected(false);
      const result = await api.runReview(
        installationId,
        selectedRepository.owner.login,
        selectedRepository.name,
        selectedPullRequest.number,
        subscription,
      );
      if (requestId !== reviewRunSequence.current) return;
      setReview(result);
      setReviewState('success');
    } catch (error) {
      if (requestId !== reviewRunSequence.current) return;
      if (error instanceof ApiError) {
        const failedReview = reviewExecutionSchema.safeParse(error.details);
        if (failedReview.success) setReview(failedReview.data);
      }
      setReviewError(getErrorMessage(error));
      setReviewState('error');
    } finally {
      reviewSocket?.disconnect();
      if (activeReviewSocket.current === reviewSocket) {
        activeReviewSocket.current = null;
        activeReviewId.current = null;
        setSocketConnected(false);
      }
    }
  };

  const navTo = (nextView: View) => {
    window.history.pushState(
      createWorkspaceNavigationState(nextView, installationId, selectedRepository, selectedPullRequest),
      '',
      `${window.location.pathname}${window.location.search}${window.location.hash}`,
    );
    setView(nextView);
    setMobileNavOpen(false);
  };

  const pageTitle = view === 'repositories'
    ? 'Repositories'
    : view === 'pull-requests'
      ? 'Pull requests'
      : view === 'history'
        ? 'Review history'
        : 'Review overview';

  return (
    <div className="app-shell authenticated-shell">
      <div className="site-canvas">
        <header className="site-nav">
          <button type="button" className="site-brand" onClick={() => navTo('repositories')} aria-label="patchwork home">
            <span className="site-brand-mark"><Code2 className="size-5" aria-hidden="true" /></span>
            <span className="site-brand-copy"><strong>patchwork</strong><small>GitHub PR Review</small></span>
          </button>
          <nav className="site-links" aria-label="Workspace navigation">
            <button type="button" className={view === 'repositories' ? 'site-link site-link-active' : 'site-link'} onClick={() => navTo('repositories')}>Repositories</button>
            <button type="button" className={view === 'pull-requests' ? 'site-link site-link-active' : 'site-link'} disabled={!selectedRepository} onClick={() => selectedRepository && navTo('pull-requests')}>Pull requests</button>
            <button type="button" aria-label="Open review history from header" className={view === 'history' ? 'site-link site-link-active' : 'site-link'} onClick={() => navTo('history')}>Review history</button>
          </nav>
          <div className="site-nav-actions">
            <span className={`site-connection ${integrationStatus?.connectivity === 'connected' ? 'site-connection-on' : ''}`}>
              <span aria-hidden="true" />
              {integrationStatus?.connectivity === 'connected' ? 'GitHub online' : integrationStatusUnavailable ? 'Connection unavailable' : 'GitHub setup'}
            </span>
            {activeInstallation && selectedInstallation
              ? <a className="site-connect" href={getInstallationSettingsUrl(selectedInstallation)}><Github className="size-3.5" aria-hidden="true" /> Manage Repositories</a>
              : <button type="button" className="site-connect" onClick={() => void connectGitHub()} disabled={connectPending}>
                <Github className="size-3.5" aria-hidden="true" /> {connectPending ? 'Connecting…' : 'Install GitHub App'}
              </button>}
          </div>
        </header>
      {mobileNavOpen && (
        <button
          type="button"
          className="mobile-backdrop"
          aria-label="Close navigation"
          onClick={() => setMobileNavOpen(false)}
        />
      )}
      <section className={`dashboard-workspace ${mobileNavOpen ? 'dashboard-menu-open' : ''}`} aria-label="Patchwork workspace">
      <div className="dashboard-frame">
      <aside className={`sidebar ${mobileNavOpen ? 'sidebar-open' : ''}`} aria-label="Main navigation">
        <div className="sidebar-brand">
          <div className="brand-mark"><Code2 className="size-5" aria-hidden="true" /></div>
          <div>
            <div className="brand-title">patchwork</div>
            <div className="brand-caption">GitHub PR Review</div>
          </div>
          <button type="button" className="sidebar-close" aria-label="Close navigation" onClick={() => setMobileNavOpen(false)}>
            <X className="size-5" aria-hidden="true" />
          </button>
        </div>

        <div className="sidebar-section-label">Workspace</div>
        <div className="sidebar-installation">
          <label htmlFor="installation-select" className="mb-1.5 block text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-500">
            GitHub installation
          </label>
          <div className="relative">
            <select
              id="installation-select"
              className="installation-select"
              aria-label="Select GitHub installation"
              value={installationId ?? ''}
              disabled={installationState !== 'success' || installations.length === 0}
              onChange={(event) => selectInstallation(event.target.value)}
            >
              {installations.length === 0 && <option value="">No installations</option>}
              {installations.map((installation) => (
                <option key={installation.installationId} value={installation.installationId}>
                  {installation.accountLogin} · {installation.status}
                </option>
              ))}
            </select>
            <ChevronDown className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-slate-500" aria-hidden="true" />
          </div>
          <button className="button-secondary mt-2 block w-full text-center text-xs" onClick={connectGitHub} disabled={connectPending} type="button">
            <Github className="mr-1 inline size-3.5" aria-hidden="true" /> {connectPending ? 'Connecting…' : 'Connect GitHub'}
          </button>
          <div className="mt-2 flex items-center gap-2 text-xs">
            <span className={`connection-dot ${integrationStatus?.connectivity === 'connected' ? 'bg-emerald-400' : 'bg-amber-400'}`} aria-hidden="true" />
            <span className="text-slate-400">
              {integrationStatus?.connectivity === 'connected'
                ? 'GitHub connected'
                : integrationStatus?.connectivity === 'degraded'
                  ? 'GitHub connection degraded'
                  : integrationStatus?.connectivity === 'not_configured'
                    ? 'GitHub App not configured'
                  : integrationStatusUnavailable
                    ? 'GitHub status unavailable'
                    : 'Checking GitHub status'}
            </span>
          </div>
        </div>

        <nav className="mt-7 space-y-1">
          <button
            type="button"
            className={`nav-link ${view === 'repositories' ? 'nav-link-active' : ''}`}
            onClick={() => navTo('repositories')}
          >
            <BookOpenCheck className="size-[18px]" aria-hidden="true" />
            <span>Repositories</span>
            <ChevronRight className="ml-auto size-4 opacity-50" aria-hidden="true" />
          </button>
          <button
            type="button"
            className={`nav-link ${view === 'pull-requests' ? 'nav-link-active' : ''}`}
            onClick={() => selectedRepository && navTo('pull-requests')}
            disabled={!selectedRepository}
          >
            <GitPullRequest className="size-[18px]" aria-hidden="true" />
            <span>Pull requests</span>
            {selectedRepository && <span className="nav-trailing">{selectedRepository.name}</span>}
          </button>
          <button
            type="button"
            className={`nav-link ${view === 'review' ? 'nav-link-active' : ''}`}
            onClick={() => selectedPullRequest && navTo('review')}
            disabled={!selectedPullRequest}
          >
            <Activity className="size-[18px]" aria-hidden="true" />
            <span>Review</span>
            {review && <span className="nav-count">{review.findingCounts.consolidated}</span>}
          </button>
          <button
            type="button"
            className={`nav-link ${view === 'history' ? 'nav-link-active' : ''}`}
            onClick={() => navTo('history')}
          >
            <Clock3 className="size-[18px]" aria-hidden="true" />
            <span>Review history</span>
          </button>
        </nav>

        <div className="sidebar-bottom">
          <div className="sidebar-health">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-300">Review engine</span>
              <span className={`health-pill ${integrationStatus?.status === 'healthy' ? 'health-ok' : 'health-warn'}`}>
                <span className="size-1.5 rounded-full bg-current" />
                {integrationStatus?.status === 'healthy' ? 'Healthy' : integrationStatusUnavailable ? 'Unavailable' : 'Degraded'}
              </span>
            </div>
            <p className="mt-2 text-[11px] leading-5 text-slate-500">
              Code Analyzer · Bug Detection · Security Analysis
            </p>
          </div>
          <div className="sidebar-user">
            <div className="user-avatar">{props.user.githubLogin.slice(0, 2).toUpperCase()}</div>
            <div className="min-w-0 flex-1">
              <div className="truncate text-xs font-semibold text-slate-200">
                {props.user.name || props.user.githubLogin}
              </div>
              <div className="mt-0.5 truncate text-[11px] text-slate-500">@{props.user.githubLogin}</div>
            </div>
            <button type="button" className="sidebar-logout" onClick={() => { void props.logout(); }} aria-label="Sign out">
              <LogOut className="size-4" aria-hidden="true" />
            </button>
          </div>
          {props.logoutError && <p className="sidebar-auth-error" role="alert">{props.logoutError}</p>}
        </div>
      </aside>

      <div className="main-column">
        <header className="topbar">
          <button type="button" className="mobile-menu-button" aria-label="Open navigation" onClick={() => setMobileNavOpen(true)}>
            <Menu className="size-5" aria-hidden="true" />
          </button>
          <div className="flex min-w-0 items-center gap-2 text-sm">
            <span className="hidden text-slate-400 sm:inline">Workspace</span>
            <ChevronRight className="hidden size-4 text-slate-300 sm:block" aria-hidden="true" />
            <span className="truncate font-semibold text-slate-800">{pageTitle}</span>
            {selectedRepository && view !== 'repositories' && view !== 'history' && (
              <>
                <ChevronRight className="hidden size-4 text-slate-300 sm:block" aria-hidden="true" />
                <span className="hidden truncate text-slate-500 sm:inline">{selectedRepository.fullName}</span>
              </>
            )}
          </div>
          <div className="ml-auto flex items-center gap-3">
            <span className={`topbar-status ${integrationStatus?.connectivity === 'connected' ? 'text-emerald-700' : 'text-amber-700'}`}>
              <span className={`size-1.5 rounded-full ${integrationStatus?.connectivity === 'connected' ? 'bg-emerald-500' : 'bg-amber-500'}`} />
              {integrationStatus?.connectivity === 'connected'
                ? 'Connected'
                : integrationStatusUnavailable
                  ? 'Unavailable'
                  : 'Setup needed'}
            </span>
            <div className="topbar-avatar">
              <Github className="size-4" aria-hidden="true" />
            </div>
          </div>
        </header>

        <main className="page-content">
          {connectError && <div className="notice notice-error mb-4" role="alert">{connectError}</div>}
          {connectSuccess && <div className="notice notice-success mb-4" role="status">{connectSuccess}</div>}
          {installationNotice && (
            <div className={`notice ${installationNotice.success ? 'notice-success' : 'notice-error'} mb-4`} role={installationNotice.success ? 'status' : 'alert'}>
              {installationNotice.message}
            </div>
          )}
          {view === 'repositories' && (
            <RepositoriesView
              installationState={installationState}
              installationError={installationError}
              installations={installations}
              selectedInstallation={selectedInstallation}
              activeInstallation={Boolean(activeInstallation)}
              repositoriesState={repositoriesState}
              repositoriesError={repositoriesError}
              repositoryPage={repositoryPage}
              search={repositorySearch}
              visibility={visibility}
              pageNumber={repositoryPageNumber}
              onSearch={(value) => {
                setRepositorySearch(value);
                setRepositoryPage(null);
                setRepositoryPageNumber(1);
              }}
              onVisibility={(value) => {
                setVisibility(value);
                setRepositoryPage(null);
                setRepositoryPageNumber(1);
              }}
              onPage={setRepositoryPageNumber}
              onSelect={selectRepository}
              onRetry={() => setConnectionRetry((retry) => retry + 1)}
              onRetryRepositories={() => setRepositoryRetry((retry) => retry + 1)}
              onChooseInstallation={() => document.getElementById('installation-select')?.focus()}
              onConnectGitHub={connectGitHub}
              connectPending={connectPending}
            />
          )}

          {view === 'pull-requests' && selectedRepository && (
            <PullRequestsView
              repository={selectedRepository}
              page={pullRequestPage}
              state={pullRequestsState}
              error={pullRequestsError}
              pageNumber={pullRequestPageNumber}
              filter={pullRequestState}
              onBack={() => navTo('repositories')}
              onFilter={(next) => {
                setPullRequestState(next);
                setPullRequestPageNumber(1);
              }}
              onPage={setPullRequestPageNumber}
              onSelect={selectPullRequest}
              onRetry={() => setPullRequestRetry((retry) => retry + 1)}
            />
          )}

          {view === 'review' && selectedRepository && selectedPullRequest && (
            <ReviewView
              repository={selectedRepository}
              pullRequest={selectedPullRequest}
              detailState={pullRequestDetailState}
              detailError={pullRequestDetailError}
              review={review}
              state={reviewState}
              error={reviewError}
              progressEvents={reviewProgress}
              socketConnected={socketConnected}
              canRun={Boolean(activeInstallation)}
              onBack={() => navTo('pull-requests')}
              onRun={runReview}
            />
          )}

          {view === 'history' && <ReviewHistoryView />}
        </main>
      </div>
      </div>
      </section>
      </div>
      </div>
  );
}

function LandingHero({ onStart, onExplore }: { onStart: () => void; onExplore: () => void }) {
  return (
    <section className="landing-hero" aria-labelledby="landing-title">
      <ChromeSculpture />
      <div className="landing-copy">
        <div className="landing-kicker"><span>PATCHWORK</span><span className="landing-kicker-divider">/</span><span>GITHUB PR REVIEW</span></div>
        <h1 id="landing-title">YOUR CODE DESERVES<br />A BETTER REVIEW.</h1>
        <p>Three specialized AI agents. One unified review. Ship better code with confidence.</p>
        <div className="landing-actions">
          <button className="landing-primary" type="button" onClick={onStart}><Github className="size-4" aria-hidden="true" /> Connect with GitHub</button>
          <button className="landing-secondary" type="button" onClick={onExplore}>Explore features <ArrowRight className="size-4" aria-hidden="true" /></button>
        </div>
      </div>
    </section>
  );
}

function ChromeSculpture() {
  return (
    <svg className="chrome-sculpture" viewBox="0 0 1000 420" role="presentation" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="chrome-metal" x1="0" y1="0" x2="1" y2=".3">
          <stop offset="0" stopColor="#555a69" />
          <stop offset=".08" stopColor="#fdfdff" />
          <stop offset=".17" stopColor="#7c8190" />
          <stop offset=".25" stopColor="#ffffff" />
          <stop offset=".34" stopColor="#afb3bf" />
          <stop offset=".42" stopColor="#424756" />
          <stop offset=".53" stopColor="#f9faff" />
          <stop offset=".64" stopColor="#8b909e" />
          <stop offset=".73" stopColor="#ffffff" />
          <stop offset=".82" stopColor="#626777" />
          <stop offset=".92" stopColor="#f4f5f9" />
          <stop offset="1" stopColor="#535866" />
        </linearGradient>
        <linearGradient id="chrome-edge" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#fff" stopOpacity=".95" />
          <stop offset=".18" stopColor="#bbc0ce" stopOpacity=".2" />
          <stop offset=".48" stopColor="#242a3c" stopOpacity=".65" />
          <stop offset=".67" stopColor="#fff" stopOpacity=".92" />
          <stop offset="1" stopColor="#737988" stopOpacity=".8" />
        </linearGradient>
        <filter id="chrome-shadow" x="-30%" y="-30%" width="160%" height="180%">
          <feGaussianBlur stdDeviation="14" />
        </filter>
        <filter id="chrome-glow" x="-20%" y="-20%" width="140%" height="140%">
          <feGaussianBlur stdDeviation="2.2" result="blur" />
          <feComposite in="SourceGraphic" in2="blur" operator="over" />
        </filter>
      </defs>
      <path d="M60 292 C 98 102, 226 96, 290 246 S 390 389, 477 174 S 619 12, 666 173 S 792 371, 927 100" fill="none" stroke="#45404f" strokeOpacity=".35" strokeWidth="100" strokeLinecap="round" filter="url(#chrome-shadow)" />
      <path d="M48 277 C 94 98, 211 83, 278 230 S 388 374, 471 163 S 614 4, 661 161 S 789 355, 943 93" fill="none" stroke="url(#chrome-metal)" strokeWidth="82" strokeLinecap="round" filter="url(#chrome-glow)" />
      <path d="M48 277 C 94 98, 211 83, 278 230 S 388 374, 471 163 S 614 4, 661 161 S 789 355, 943 93" fill="none" stroke="url(#chrome-edge)" strokeOpacity=".8" strokeWidth="64" strokeLinecap="round" />
      <path d="M58 261 C 105 117, 205 104, 265 236 S 386 401, 478 183 S 606 31, 651 173 S 789 381, 929 111" fill="none" stroke="#fff" strokeOpacity=".72" strokeWidth="4" strokeLinecap="round" />
      <path d="M105 328 C 174 262, 211 320, 286 335 S 396 346, 438 277" fill="none" stroke="url(#chrome-metal)" strokeWidth="31" strokeLinecap="round" opacity=".9" />
    </svg>
  );
}

function RepositoriesView(props: {
  installationState: LoadState;
  installationError: string;
  onRetryRepositories: () => void;
  installations: GitHubInstallation[];
  selectedInstallation: GitHubInstallation | null;
  activeInstallation: boolean;
  repositoriesState: LoadState;
  repositoriesError: string;
  repositoryPage: RepositoryPage | null;
  search: string;
  visibility: Visibility | 'all';
  pageNumber: number;
  onSearch: (value: string) => void;
  onVisibility: (value: Visibility | 'all') => void;
  onPage: (page: number) => void;
  onSelect: (repository: Repository) => void;
  onRetry: () => void;
  onChooseInstallation: () => void;
  onConnectGitHub: () => void;
  connectPending: boolean;
}) {
  const {
    installationState,
    installationError,
    onRetryRepositories,
    installations,
    selectedInstallation,
    activeInstallation,
    repositoriesState,
    repositoriesError,
    repositoryPage,
    search,
    visibility,
    pageNumber,
    onSearch,
    onVisibility,
    onPage,
    onSelect,
    onRetry,
    onChooseInstallation,
    onConnectGitHub,
    connectPending,
  } = props;
  const noActiveInstallation = installationState === 'success'
    && !installations.some((installation) => installation.status === 'active');

  return (
    <div className="space-y-6">
      <AgentFeatures />

      <div id="repository-browser" className="flex flex-wrap items-end justify-between gap-4 scroll-mt-6">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="section-title">Your repositories</h2>
            {repositoryPage?.pagination.totalCount !== null
              && repositoryPage?.pagination.totalCount !== undefined
              && <span className="count-chip">{repositoryPage.pagination.totalCount}</span>}
          </div>
          <p className="mt-1 text-sm text-slate-500">
            {selectedInstallation
              ? `Repositories available to ${selectedInstallation.accountLogin}`
              : 'Connect an installation to browse repositories'}
          </p>
        </div>
        {selectedInstallation && (
          <span className={`status-chip ${activeInstallation ? 'status-chip-green' : 'status-chip-amber'}`}>
            <span className="size-1.5 rounded-full bg-current" />
            {selectedInstallation.status}
          </span>
        )}
      </div>

      {installationState === 'loading' && (
        <div className="panel flex items-center gap-3 p-6 text-sm text-slate-500" role="status">
          <span className="spinner" /> Connecting to your GitHub workspace…
        </div>
      )}
      {installationState === 'error' && (
        <ErrorPanel title="Could not load GitHub installations" message={installationError} onRetry={onRetry} />
      )}
      {noActiveInstallation && (
        <div className="panel empty-connect">
          <div className="empty-icon"><Github className="size-5" aria-hidden="true" /></div>
          <h3 className="text-base font-semibold text-slate-900">
            {installations.length ? 'No active installation' : 'Connect a GitHub App installation'}
          </h3>
          <p className="mt-2 max-w-md text-sm leading-6 text-slate-500">
            {installations.length
              ? 'The listed installations are suspended or removed. Choose an active installation to browse repositories.'
              : 'Install the reviewer GitHub App for an account to see repositories and pull requests here.'}
          </p>
          <button className="button-primary mt-5" onClick={onConnectGitHub} disabled={connectPending} type="button">
            <Github className="size-4" aria-hidden="true" /> {connectPending ? 'Connecting…' : 'Connect GitHub'} <ArrowUpRight className="size-4" aria-hidden="true" />
          </button>
        </div>
      )}
      {selectedInstallation && !activeInstallation && installationState === 'success' && !noActiveInstallation && (
        <div className="notice notice-warning">
          <CircleAlert className="size-4 shrink-0" aria-hidden="true" />
          <span>This installation is {selectedInstallation.status}. Select an active installation to browse repositories.</span>
          <button className="ml-auto text-xs font-semibold underline underline-offset-2" onClick={onChooseInstallation} type="button">Change installation</button>
        </div>
      )}

      {activeInstallation && (
        <>
          <div className="filter-toolbar" id="repository-filter-toolbar">
            <label className="relative min-w-[220px] flex-1">
              <span className="sr-only">Search repositories</span>
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" aria-hidden="true" />
              <input
                id="repository-search"
                className="control-input pl-9"
                placeholder="Search repositories…"
                value={search}
                onChange={(event) => onSearch(event.target.value)}
                aria-label="Search repositories"
              />
            </label>
            <label>
              <span className="sr-only">Filter repository visibility</span>
              <select className="control-input min-w-[145px]" aria-label="Filter repository visibility" value={visibility} onChange={(event) => onVisibility(event.target.value as Visibility | 'all')}>
                <option value="all">All visibility</option>
                <option value="public">Public</option>
                <option value="private">Private</option>
                <option value="internal">Internal</option>
              </select>
            </label>
          </div>
          {repositoriesState === 'loading' && <LoadingCards label="Loading repositories…" />}
          {repositoriesState === 'error' &&           <ErrorPanel title="Could not load repositories" message={repositoriesError} onRetry={onRetryRepositories} />}
          {repositoriesState === 'success' && repositoryPage?.repositories.length === 0 && (
            <EmptyPanel
              icon={<BookOpenCheck className="size-5" aria-hidden="true" />}
              title={search || visibility !== 'all' ? 'No matching repositories' : 'No repositories found'}
              message={search || visibility !== 'all'
                ? 'Try another search or visibility filter.'
                : 'This installation does not currently have any accessible repositories.'}
            />
          )}
          {repositoriesState === 'success' && repositoryPage && repositoryPage.repositories.length > 0 && (
            <>
              <div className="repository-grid">
                {repositoryPage.repositories.map((repository) => (
                  <button
                    className="repository-card group text-left"
                    key={repository.id}
                    type="button"
                    onClick={() => onSelect(repository)}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-3">
                        <div className="repository-icon">{repository.visibility === 'public' ? <Globe2 className="size-4" aria-hidden="true" /> : <LockKeyhole className="size-4" aria-hidden="true" />}</div>
                        <div className="min-w-0">
                          <div className="truncate text-sm font-semibold text-slate-900 group-hover:text-blue-700">{repository.name}</div>
                          <div className="truncate text-xs text-slate-500">{repository.owner.login}</div>
                        </div>
                      </div>
                      <ArrowRight className="size-4 shrink-0 text-slate-300 transition group-hover:translate-x-0.5 group-hover:text-blue-600" aria-hidden="true" />
                    </div>
                    <p className="repo-description">{repository.description || 'No description provided.'}</p>
                    <div className="mt-4 flex flex-wrap items-center gap-2">
                      <span className={`visibility-pill visibility-${repository.visibility}`}>{repository.visibility}</span>
                      {repository.language && (
                        <span className="language-pill"><span className="language-dot" />{repository.language}</span>
                      )}
                      {repository.defaultBranch && (
                        <span className="branch-pill"><GitBranch className="size-3" aria-hidden="true" />{repository.defaultBranch}</span>
                      )}
                    </div>
                  </button>
                ))}
              </div>
              <Pagination
                page={pageNumber}
                hasNext={repositoryPage.pagination.hasNextPage !== false}
                onPage={onPage}
              />
            </>
          )}
        </>
      )}
    </div>
  );
}

function AgentFeatures({ id = 'features-section' }: { id?: string }) {
  return (
    <section id={id} className="agent-overview" aria-labelledby={`${id}-title`}>
      <div className="agent-overview-heading">
        <div><span className="eyebrow-muted">THREE SPECIALIZED PASSES</span><h2 id={`${id}-title`}>A closer look at every change</h2></div>
        <span className="agent-context-note">Shared pull request diff · sequential analysis</span>
      </div>
      <div className="agent-overview-grid">
        {reviewAgentOrder.map((agentId) => {
          const agent = agentDetails[agentId];
          const Icon = agent.icon;
          return <article className={`agent-overview-card agent-overview-${agentId}`} key={agentId}>
            <span className="agent-overview-icon"><Icon className="size-4" aria-hidden="true" /></span>
            <span><strong>{agent.label}</strong><small>{agent.description}</small></span>
          </article>;
        })}
      </div>
    </section>
  );
}

function PullRequestsView(props: {
  repository: Repository;
  page: PullRequestPage | null;
  state: LoadState;
  error: string;
  pageNumber: number;
  filter: 'open' | 'closed' | 'all';
  onBack: () => void;
  onFilter: (state: 'open' | 'closed' | 'all') => void;
  onPage: (page: number) => void;
  onSelect: (pullRequest: PullRequest) => void;
  onRetry: () => void;
}) {
  const { repository, page, state, error, pageNumber, filter, onBack, onFilter, onPage, onSelect, onRetry } = props;
  return (
    <div className="space-y-6">
      <button type="button" className="back-link" onClick={onBack}>
        <ArrowLeft className="size-4" aria-hidden="true" /> All repositories
      </button>
      <section className="repo-header panel">
        <div className="repository-icon large"><BookOpenCheck className="size-5" aria-hidden="true" /></div>
        <div className="min-w-0 flex-1">
          <div className="eyebrow-muted">Repository</div>
          <h1 className="mt-1 truncate text-xl font-bold tracking-tight text-slate-900">{repository.fullName}</h1>
          <p className="mt-1 line-clamp-2 text-sm text-slate-500">{repository.description || 'Select a pull request to begin an AI review.'}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            {repository.language && <span className="language-pill"><span className="language-dot" />{repository.language}</span>}
            {repository.defaultBranch && <span className="branch-pill"><GitBranch className="size-3" aria-hidden="true" />{repository.defaultBranch}</span>}
            <span className={`visibility-pill visibility-${repository.visibility}`}>{repository.visibility}</span>
          </div>
        </div>
      </section>

      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="section-title">Pull requests</h2>
          <p className="mt-1 text-sm text-slate-500">Select a change set to inspect with the review agents.</p>
        </div>
        <label>
          <span className="sr-only">Filter pull request state</span>
          <select className="control-input min-w-[150px]" aria-label="Filter pull request state" value={filter} onChange={(event) => onFilter(event.target.value as 'open' | 'closed' | 'all')}>
            <option value="open">Open pull requests</option>
            <option value="closed">Closed pull requests</option>
            <option value="all">All pull requests</option>
          </select>
        </label>
      </div>
      {state === 'loading' && <LoadingCards label="Loading pull requests…" />}
      {state === 'error' && <ErrorPanel title="Could not load pull requests" message={error} onRetry={onRetry} />}
      {state === 'success' && page?.pullRequests.length === 0 && (
        <EmptyPanel
          icon={<GitPullRequest className="size-5" aria-hidden="true" />}
          title={filter === 'open' ? 'No open pull requests' : 'No pull requests found'}
          message="There are no pull requests to show for this selection."
        />
      )}
      {state === 'success' && page && page.pullRequests.length > 0 && (
        <>
          <div className="pull-list">
            {page.pullRequests.map((pullRequest) => (
              <PullRequestCard key={pullRequest.number} pullRequest={pullRequest} onSelect={() => onSelect(pullRequest)} />
            ))}
          </div>
          <Pagination page={pageNumber} hasNext={page.pagination.hasNextPage} onPage={onPage} />
        </>
      )}
    </div>
  );
}

function PullRequestCard({
  pullRequest,
  onSelect,
}: {
  pullRequest: PullRequest;
  onSelect: () => void;
}) {
  const isMerged = pullRequest.merged === true;
  return (
    <button className="pull-card group w-full text-left" type="button" onClick={onSelect}>
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <div className={`pr-state-icon ${pullRequest.state === 'open' ? 'pr-open' : isMerged ? 'pr-merged' : 'pr-closed'}`}>
          <GitPullRequest className="size-4" aria-hidden="true" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-sm font-semibold text-slate-900 group-hover:text-blue-700">{pullRequest.title}</span>
            {pullRequest.draft && <span className="state-label state-draft">Draft</span>}
            {isMerged && <span className="state-label state-merged">Merged</span>}
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
            <span className="font-mono">#{pullRequest.number}</span>
            <span>by <span className="font-medium text-slate-700">{pullRequest.author?.login ?? 'Unknown author'}</span></span>
            <span>updated {formatRelativeDate(pullRequest.updatedAt)}</span>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-slate-500">
            <span className="inline-flex max-w-full items-center gap-1.5"><GitBranch className="size-3.5 shrink-0" aria-hidden="true" /><span className="truncate">{pullRequest.head.branch}</span><span className="text-slate-300">→</span><span className="truncate">{pullRequest.base.branch}</span></span>
            {pullRequest.additions !== null && <span className="text-emerald-700">+{pullRequest.additions}</span>}
            {pullRequest.deletions !== null && <span className="text-rose-600">−{pullRequest.deletions}</span>}
            {pullRequest.changedFiles !== null && <span>{pullRequest.changedFiles} files</span>}
          </div>
          {pullRequest.labels.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-1.5">
              {pullRequest.labels.slice(0, 4).map((label) => <span className="pr-label" key={label.name}>{label.name}</span>)}
            </div>
          )}
        </div>
      </div>
      <ChevronRight className="mt-1 size-4 shrink-0 text-slate-300 transition group-hover:translate-x-0.5 group-hover:text-blue-600" aria-hidden="true" />
    </button>
  );
}

function ReviewView(props: {
  repository: Repository;
  pullRequest: PullRequest;
  detailState: LoadState;
  detailError: string;
  review: ReviewExecution | null;
  state: LoadState;
  error: string;
  progressEvents: ParsedReviewProgressEvent[];
  socketConnected: boolean;
  canRun: boolean;
  onBack: () => void;
  onRun: () => void;
}) {
  const {
    repository,
    pullRequest,
    detailState,
    detailError,
    review,
    state,
    error,
    progressEvents,
    socketConnected,
    canRun,
    onBack,
    onRun,
  } = props;
  const errorExecution = review?.status === 'failed';
  return (
    <div className="space-y-6">
      <button type="button" className="back-link" onClick={onBack}>
        <ArrowLeft className="size-4" aria-hidden="true" /> Pull requests
      </button>

      <section className="review-hero panel">
        <div className="min-w-0 flex-1">
          <div className="eyebrow-muted">{repository.fullName} <span className="mx-1.5 text-slate-300">/</span> Pull request #{pullRequest.number}</div>
          <h1 className="mt-2 max-w-3xl text-2xl font-bold tracking-tight text-slate-900 sm:text-[28px]">{pullRequest.title}</h1>
          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-slate-500">
            <span className="inline-flex items-center gap-1.5"><span className={`state-dot ${pullRequest.state === 'open' ? 'bg-emerald-500' : 'bg-violet-500'}`} />{pullRequest.state === 'open' ? 'Open' : pullRequest.merged ? 'Merged' : 'Closed'}</span>
            <span>by {pullRequest.author?.login ?? 'Unknown author'}</span>
            <span className="inline-flex max-w-full items-center gap-1.5"><GitBranch className="size-3.5" aria-hidden="true" /><span className="truncate">{pullRequest.head.branch}</span><span>→</span><span className="truncate">{pullRequest.base.branch}</span></span>
          </div>
          <div className="mt-4 flex flex-wrap gap-2">
            <span className="change-pill"><span className="text-emerald-700">+{pullRequest.additions ?? 0}</span><span className="text-rose-600">−{pullRequest.deletions ?? 0}</span> lines</span>
            {pullRequest.changedFiles !== null && <span className="change-pill">{pullRequest.changedFiles} changed files</span>}
            <a className="change-pill hover:border-blue-200 hover:text-blue-700" href={pullRequest.htmlUrl} target="_blank" rel="noreferrer">
              Open on GitHub <ArrowUpRight className="size-3.5" aria-hidden="true" />
            </a>
          </div>
          {detailState === 'loading' && (
            <p className="mt-3 inline-flex items-center gap-2 text-xs text-slate-400" role="status">
              <span className="spinner" /> Loading Pull Request details…
            </p>
          )}
        </div>
        <div className="review-action">
          <div className="review-action-icon"><Sparkles className="size-5" aria-hidden="true" /></div>
          <div>
            <div className="text-sm font-semibold text-slate-900">{review ? 'Run again' : 'Ready to review?'}</div>
            <div className="mt-1 text-xs leading-5 text-slate-500">Three focused agents · one consolidated result</div>
          </div>
          <button type="button" className="button-primary w-full justify-center" onClick={onRun} disabled={state === 'loading' || !canRun}>
            {state === 'loading' ? <><span className="spinner spinner-light" /> Reviewing…</> : <><Sparkles className="size-4" aria-hidden="true" /> {review ? 'Run review again' : 'Run AI review'}</>}
          </button>
          {!canRun && <p className="text-center text-xs text-amber-700">Select an active GitHub installation to run a review.</p>}
        </div>
      </section>

      {detailState === 'error' && (
        <div className="notice notice-warning" role="status">
          <CircleAlert className="size-4 shrink-0" aria-hidden="true" />
          <span>Could not refresh Pull Request details. Showing the data from the list. {detailError}</span>
        </div>
      )}
      {state === 'loading' && (
        <ReviewLoading progressEvents={progressEvents} socketConnected={socketConnected} />
      )}
      {state === 'error' && !errorExecution && (
        <div className="notice notice-error" role="alert">
          <CircleAlert className="size-5 shrink-0" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <div className="font-semibold">Review request failed</div>
            <p className="mt-1 text-sm">{error}</p>
          </div>
          <button type="button" className="button-secondary shrink-0" onClick={onRun}>Try again</button>
        </div>
      )}
      {review && (
        <>
          {review.status === 'partial' && (
            <div className="notice notice-warning" role="status">
              <CircleAlert className="size-5 shrink-0" aria-hidden="true" />
              <div>
                <div className="font-semibold">Partial review</div>
                <p className="mt-1 text-sm">
                  {review.partialReasons.includes('DIFF_INCOMPLETE')
                    ? 'Some changed files or diff lines were unavailable. Findings may not cover the full pull request.'
                    : 'One or more agents could not complete. Available findings are shown below.'}
                </p>
              </div>
            </div>
          )}
          {review.status === 'failed' && (
            <div className="notice notice-error" role="alert">
              <CircleAlert className="size-5 shrink-0" aria-hidden="true" />
              <div>
                <div className="font-semibold">Review failed</div>
                <p className="mt-1 text-sm">{error || 'All review agents failed. No findings were produced.'}</p>
              </div>
            </div>
          )}
          <ReviewSummary review={review} />
          {review.status !== 'failed' && <FindingsPanel findings={review.findings} />}
          {review.status === 'failed' && review.errors.length > 0 && (
            <AgentStatusPanel executions={review.agentExecutions} />
          )}
          {state === 'error' && review.status === 'failed' && (
            <p className="text-xs text-slate-500">Request error: {error}</p>
          )}
        </>
      )}
    </div>
  );
}

function ReviewSummary({ review }: { review: ReviewExecution }) {
  const statusLabel = review.status === 'complete' ? 'Review complete' : review.status === 'partial' ? 'Partial review' : 'Review failed';
  const statusClass = review.status === 'complete'
    ? 'review-status-complete'
    : review.status === 'partial'
      ? 'review-status-partial'
      : 'review-status-failed';
  return (
    <section className="space-y-4" aria-label="Review summary">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <span className={`review-status ${statusClass}`}>
            {review.status === 'complete' ? <CheckCircle2 className="size-4" aria-hidden="true" /> : review.status === 'partial' ? <CircleAlert className="size-4" aria-hidden="true" /> : <CircleAlert className="size-4" aria-hidden="true" />}
            {statusLabel}
          </span>
          <span className="text-xs text-slate-500">Run {review.reviewId.slice(0, 8)} · {formatDate(review.startedAt)}</span>
        </div>
        <span className="inline-flex items-center gap-1.5 text-xs text-slate-500"><Clock3 className="size-3.5" aria-hidden="true" />{formatDuration(review.durationMs)}</span>
      </div>
      <div className="summary-grid">
        <div className="summary-card summary-total">
          <div className="summary-label">Consolidated findings</div>
          <div className="summary-number">{review.findingCounts.consolidated}</div>
          <div className="summary-note">{review.findingCounts.agentReported} agent reports</div>
        </div>
        {severities.map((severity) => (
          <div className="summary-card" key={severity.name}>
            <div className="summary-label">{severity.name}</div>
            <div className={`summary-number ${severity.className}`}>{review.findingCounts.bySeverity[severity.name]}</div>
            <div className="summary-note">findings</div>
          </div>
        ))}
      </div>
      <div className="panel px-5 py-4 sm:px-6">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-800">Agent execution</h2>
          <span className={`diff-state ${review.diff.complete ? 'diff-complete' : 'diff-partial'}`}>
            {review.diff.complete ? <CheckCircle2 className="size-3.5" aria-hidden="true" /> : <CircleAlert className="size-3.5" aria-hidden="true" />}
            Diff {review.diff.complete ? 'complete' : 'incomplete'}
          </span>
        </div>
        <AgentStatusPanel executions={review.agentExecutions} />
        <div className="mt-4 flex flex-wrap gap-x-5 gap-y-2 border-t border-slate-100 pt-3 text-xs text-slate-500">
          {review.agentExecutions.map((execution) => (
            <span key={execution.agentId}>{agentDetails[execution.agentId].label}: <b className="font-semibold text-slate-700">{review.findingCounts.byAgent[execution.agentId]}</b> findings</span>
          ))}
          {review.findingCounts.duplicates.total > 0 && <span>{review.findingCounts.duplicates.total} duplicates consolidated</span>}
          {review.findingCounts.invalid > 0 && <span>{review.findingCounts.invalid} rejected findings</span>}
        </div>
        {review.errors.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-2">
            {review.errors.map((error) => (
              <span className="agent-error-chip" key={`${error.agentId}-${error.code}`}>
                {agentDetails[error.agentId].label}: {formatCode(error.code)}
              </span>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

function AgentStatusPanel({ executions }: { executions: AgentExecution[] }) {
  return (
    <div className="agent-grid">
      {executions.map((execution) => {
        const detail = agentDetails[execution.agentId];
        const Icon = detail.icon;
        const statusClass = execution.status === 'complete'
          ? 'agent-status-complete'
          : execution.status === 'partial'
            ? 'agent-status-partial'
            : 'agent-status-failed';
        return (
          <div className="agent-card" key={execution.agentId}>
            <div className="agent-icon"><Icon className="size-4" aria-hidden="true" /></div>
            <div className="min-w-0 flex-1">
              <div className="truncate text-xs font-semibold text-slate-800">{detail.label}</div>
              <div className="mt-0.5 text-[11px] text-slate-500">{detail.description}</div>
              <FindingRejectionDiagnosticsPanel diagnostics={execution.rejectionDiagnostics} />
            </div>
            <span className={`agent-status ${statusClass}`}>
              {execution.status === 'complete' ? <CheckCircle2 className="size-3.5" aria-hidden="true" /> : execution.status === 'partial' ? <CircleAlert className="size-3.5" aria-hidden="true" /> : <CircleAlert className="size-3.5" aria-hidden="true" />}
              {execution.status}
            </span>
          </div>
        );
      })}
    </div>
  );
}

function Pagination({
  page,
  hasNext,
  onPage,
}: {
  page: number;
  hasNext: boolean;
  onPage: (page: number) => void;
}) {
  return (
    <div className="flex items-center justify-between border-t border-slate-100 pt-4">
      <span className="text-xs text-slate-500">Page {page}</span>
      <div className="flex gap-2">
        <button className="pagination-button" type="button" disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label="Previous page">
          <ChevronLeft className="size-4" aria-hidden="true" /> Previous
        </button>
        <button className="pagination-button" type="button" disabled={!hasNext} onClick={() => onPage(page + 1)} aria-label="Next page">
          Next <ChevronRight className="size-4" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

function LoadingCards({ label }: { label: string }) {
  return (
    <div className="space-y-3" role="status" aria-label={label}>
      <span className="sr-only">{label}</span>
      <div className="loading-card"><span className="spinner" />{label}</div>
      <div className="skeleton-row"><span /><span /><span /></div>
      <div className="skeleton-row"><span /><span /><span /></div>
    </div>
  );
}

function ErrorPanel({
  title,
  message,
  onRetry,
}: {
  title: string;
  message: string;
  onRetry: () => void;
}) {
  return (
    <div className="error-panel" role="alert">
      <div className="error-icon"><CircleAlert className="size-5" aria-hidden="true" /></div>
      <div className="min-w-0 flex-1">
        <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
        <p className="mt-1 text-sm leading-5 text-slate-600">{message}</p>
      </div>
      <button type="button" className="button-secondary shrink-0" onClick={onRetry}><RefreshCw className="size-3.5" aria-hidden="true" /> Retry</button>
    </div>
  );
}

function EmptyPanel({
  icon,
  title,
  message,
}: {
  icon: ReactNode;
  title: string;
  message: string;
}) {
  return (
    <div className="empty-block">
      <div className="empty-icon">{icon}</div>
      <h3 className="font-semibold text-slate-800">{title}</h3>
      <p className="mt-1 max-w-sm text-sm text-slate-500">{message}</p>
    </div>
  );
}

function ReviewLoading({
  progressEvents,
  socketConnected,
}: {
  progressEvents: ParsedReviewProgressEvent[];
  socketConnected: boolean;
}) {
  const agentEvents = new Map(
    progressEvents
      .filter((event) =>
        event.type === 'agent:started'
          || event.type === 'agent:completed'
          || event.type === 'agent:failed')
      .map((event) => [event.agentId, event]),
  );
  const latestAgentEvent = [...progressEvents].reverse().find((event) =>
    event.type === 'agent:started'
      || event.type === 'agent:completed'
      || event.type === 'agent:failed');
  const currentAgent = latestAgentEvent?.type === 'agent:started' ? latestAgentEvent : null;
  const consolidationStarted = progressEvents.some((event) => event.type === 'review:consolidating');
  const finalEvent = [...progressEvents].reverse().find((event) =>
    event.type === 'review:completed'
      || event.type === 'review:partial'
      || event.type === 'review:failed');
  const started = progressEvents.some((event) => event.type === 'review:started');
  return (
    <section className="panel p-5 sm:p-7" aria-live="polite" role="status">
      <div className="flex items-center gap-3">
        <div className="review-pulse"><Sparkles className="size-5" aria-hidden="true" /></div>
        <div>
          <div className="text-sm font-semibold text-slate-900">
            {finalEvent?.type === 'review:completed'
              ? 'Review complete'
              : finalEvent?.type === 'review:partial'
                ? 'Review partially complete'
                : finalEvent?.type === 'review:failed'
                  ? 'Review failed'
                  : consolidationStarted
                    ? 'Consolidating findings'
                    : currentAgent
                      ? `${agentDetails[currentAgent.agentId].label} is running`
                      : 'Review in progress'}
          </div>
          <p className="mt-1 text-sm text-slate-500">
            {started
              ? 'Showing progress received from the review service.'
              : 'Waiting for the backend to start the review.'}
          </p>
        </div>
      </div>
      <div className="mt-4 text-xs text-slate-500" role="status">
        Live updates {socketConnected ? 'connected' : 'reconnecting or unavailable'}
      </div>
      <div className="mt-5 flex flex-wrap gap-2">
        {reviewAgentOrder.map((agentId, index) => {
          const agent = agentDetails[agentId];
          const event = agentEvents.get(agentId);
          const status = event?.type === 'agent:failed'
            ? 'failed'
            : event?.type === 'agent:completed'
              ? event.status
              : event?.type === 'agent:started'
                ? 'running'
                : 'waiting';
          return (
            <div className="review-step" key={agent.label}>
              <span className="stage-number">{index + 1}</span>
              <span>{agent.label}: {status}</span>
            </div>
          );
        })}
        {consolidationStarted && (
          <div className="review-step">
            <span className="stage-number">4</span>
            <span>Finding consolidation: {finalEvent ? 'complete' : 'running'}</span>
          </div>
        )}
      </div>
      {finalEvent && (
        <p className="mt-4 text-xs text-slate-500">
          Final event: {finalEvent.status} · {finalEvent.findingCount} findings
        </p>
      )}
    </section>
  );
}

function connectReviewSocket(
  socket: ReturnType<typeof createReviewSocket>,
  reviewId: string,
  onConnectionChange: (connected: boolean) => void,
): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (connected: boolean) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeout);
      resolve(connected);
    };
    const timeout = window.setTimeout(() => finish(false), 4000);
    socket.on('connect', () => {
      onConnectionChange(true);
      socket.emit('review:subscribe', { reviewId }, (acknowledgement) => {
        onConnectionChange(acknowledgement.ok);
        finish(acknowledgement.ok);
      });
    });
    socket.on('disconnect', () => onConnectionChange(false));
    socket.on('connect_error', () => {
      onConnectionChange(false);
      finish(false);
    });
    socket.connect();
  });
}

function formatRelativeDate(value: string): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return 'recently';
  const days = Math.max(0, Math.floor((Date.now() - date.getTime()) / 86400000));
  if (days === 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 30) return `${days} days ago`;
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
    : value;
}

function formatDuration(milliseconds: number): string {
  return milliseconds < 1000
    ? `${milliseconds} ms`
    : `${(milliseconds / 1000).toFixed(1)} s`;
}

function formatCode(value: string): string {
  return value.toLowerCase().replaceAll('_', ' ');
}

function mergePullRequestDetails(
  pullRequest: PullRequest,
  details: PullRequestDetail,
): PullRequest {
  return {
    ...pullRequest,
    number: details.number,
    title: details.title,
    state: details.state,
    author: details.author,
    head: { branch: details.head.branch, sha: details.head.sha },
    base: { branch: details.base.branch, sha: details.base.sha },
    createdAt: details.createdAt,
    updatedAt: details.updatedAt,
    closedAt: details.closedAt,
    mergedAt: details.mergedAt,
    draft: details.draft,
    merged: details.merged,
    mergeable: details.mergeable,
    additions: details.additions,
    deletions: details.deletions,
    changedFiles: details.changedFiles,
    htmlUrl: details.htmlUrl,
    labels: details.labels,
    repository: details.repository,
    assignees: details.assignees,
  };
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return 'An unexpected error occurred. Please try again.';
}
