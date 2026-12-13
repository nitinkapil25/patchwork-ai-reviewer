import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  CircleAlert,
  Clock3,
  Eye,
  GitPullRequest,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import { ApiError, api } from '../api';
import FindingsPanel from './FindingsPanel';
import FindingRejectionDiagnosticsPanel from './FindingRejectionDiagnosticsPanel';
import type {
  AgentExecution,
  ReviewHistoryRecord,
  ReviewHistorySummary,
  ReviewStatus,
} from '../types';

const HISTORY_PAGE_SIZE = 10;
const HISTORY_BATCH_SIZE = 50;

const agentLabels: Record<AgentExecution['agentId'], string> = {
  'code-analyzer': 'Code Analyzer',
  'bug-detection': 'Bug Detection',
  'security-analysis': 'Security Analysis',
};

type LoadState = 'loading' | 'success' | 'error';

export default function ReviewHistoryView() {
  const [summaries, setSummaries] = useState<ReviewHistorySummary[]>([]);
  const [listState, setListState] = useState<LoadState>('loading');
  const [listError, setListError] = useState('');
  const [retry, setRetry] = useState(0);
  const [page, setPage] = useState(1);
  const [selectedReviewId, setSelectedReviewId] = useState<string | null>(null);
  const [selectedReview, setSelectedReview] = useState<ReviewHistoryRecord | null>(null);
  const [detailState, setDetailState] = useState<LoadState>('success');
  const [detailError, setDetailError] = useState('');
  const [pendingDelete, setPendingDelete] = useState<ReviewHistorySummary | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [notice, setNotice] = useState('');
  const summaryRequest = useRef<Promise<ReviewHistorySummary[]> | null>(null);
  const detailRequestId = useRef(0);

  useEffect(() => {
    let active = true;
    setListState('loading');
    setListError('');

    const request = summaryRequest.current ?? api.getReviewHistorySummaries();
    summaryRequest.current = request;
    request.then((results) => {
      if (!active) return;
      setSummaries(results);
      setPage(1);
      setListState('success');
    }).catch((error: unknown) => {
      if (!active) return;
      setListError(getHistoryErrorMessage(error));
      setListState('error');
    }).finally(() => {
      if (summaryRequest.current === request) summaryRequest.current = null;
    });

    return () => { active = false; };
  }, [retry]);

  useEffect(() => () => {
    detailRequestId.current += 1;
  }, []);

  const pageCount = Math.max(1, Math.ceil(summaries.length / HISTORY_PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const visibleSummaries = useMemo(
    () => summaries.slice((currentPage - 1) * HISTORY_PAGE_SIZE, currentPage * HISTORY_PAGE_SIZE),
    [currentPage, summaries],
  );
  const selectedSummary = selectedReviewId
    ? summaries.find((summary) => summary.reviewId === selectedReviewId) ?? null
    : null;

  const openReview = async (reviewId: string) => {
    const requestId = ++detailRequestId.current;
    setSelectedReviewId(reviewId);
    setSelectedReview(null);
    setDetailState('loading');
    setDetailError('');
    try {
      const record = await api.getReviewHistory(reviewId);
      if (requestId !== detailRequestId.current) return;
      setSelectedReview(record);
      setDetailState('success');
    } catch (error) {
      if (requestId !== detailRequestId.current) return;
      setDetailError(getHistoryErrorMessage(error));
      setDetailState('error');
    }
  };

  const closeReview = () => {
    detailRequestId.current += 1;
    setSelectedReviewId(null);
    setSelectedReview(null);
    setDetailError('');
  };

  const confirmDelete = async () => {
    if (!pendingDelete || deleting) return;
    const target = pendingDelete;
    setDeleting(true);
    setDeleteError('');
    setNotice('');
    try {
      await api.deleteReviewHistory(target.reviewId);
      setSummaries((current) => current.filter((summary) => summary.reviewId !== target.reviewId));
      setPage((current) => Math.min(
        current,
        Math.max(1, Math.ceil((summaries.length - 1) / HISTORY_PAGE_SIZE)),
      ));
      if (selectedReviewId === target.reviewId) closeReview();
      setPendingDelete(null);
      setNotice(`Deleted the saved review for ${target.repository.fullName} pull request #${target.pullRequest.number}.`);
    } catch (error) {
      setDeleteError(getHistoryErrorMessage(error));
    } finally {
      setDeleting(false);
    }
  };

  const isViewingReview = selectedReviewId !== null;

  return (
    <div className="space-y-6">
      {isViewingReview ? (
        <SavedReviewDetail
          record={selectedReview}
          summary={selectedSummary}
          state={detailState}
          error={detailError}
          onBack={closeReview}
          onDelete={() => selectedSummary && setPendingDelete(selectedSummary)}
        />
      ) : (
        <>
          <section className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <span className="eyebrow-muted">Saved snapshots</span>
              <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">Review history</h1>
              <p className="mt-2 max-w-2xl text-sm text-slate-500">
                Reopen a saved result without running the review agents again. Summaries are authorized in batches of up to {HISTORY_BATCH_SIZE} records.
              </p>
            </div>
            <button
              type="button"
              className="button-secondary"
              onClick={() => {
                summaryRequest.current = null;
                setRetry((value) => value + 1);
              }}
              disabled={listState === 'loading'}
            >
              <RefreshCw className="size-4" aria-hidden="true" />
              Refresh history
            </button>
          </section>

          {notice && <p className="notice notice-warning" role="status">{notice}</p>}
          {listState === 'loading' && (
            <div className="panel flex items-center gap-3 px-5 py-6 text-sm text-slate-600" role="status">
              <span className="spinner" />
              Checking this browser’s saved review capabilities in authorized batches…
            </div>
          )}
          {listState === 'error' && (
            <div className="notice notice-error" role="alert">
              <CircleAlert className="size-5 shrink-0" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <div className="font-semibold">Could not load review history</div>
                <p className="mt-1 text-sm">{listError}</p>
              </div>
              <button
                type="button"
                className="button-secondary shrink-0"
                onClick={() => setRetry((value) => value + 1)}
              >
                Try again
              </button>
            </div>
          )}
          {listState === 'success' && summaries.length === 0 && (
            <div className="empty-block panel">
              <div className="empty-icon"><Clock3 className="size-5" aria-hidden="true" /></div>
              <h2 className="font-semibold text-slate-800">No saved reviews yet</h2>
              <p className="mt-1 max-w-sm text-sm text-slate-500">
                Completed review snapshots will appear here after they are saved by the reviewer.
              </p>
            </div>
          )}
          {summaries.length > 0 && (
            <section className="space-y-4" aria-label="Saved review summaries">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                <span>{summaries.length} saved {summaries.length === 1 ? 'review' : 'reviews'}</span>
                <span>Showing {visibleSummaries.length} of {summaries.length}</span>
              </div>
              <div className="space-y-3">
                {visibleSummaries.map((summary) => (
                  <HistorySummaryCard
                    key={summary.reviewId}
                    summary={summary}
                    onOpen={() => void openReview(summary.reviewId)}
                    onDelete={() => {
                      setDeleteError('');
                      setPendingDelete(summary);
                    }}
                  />
                ))}
              </div>
              {pageCount > 1 && (
                <div className="flex items-center justify-between border-t border-slate-100 pt-4">
                  <span className="text-xs text-slate-500">Page {currentPage} of {pageCount}</span>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      className="pagination-button"
                      aria-label="Previous history page"
                      disabled={currentPage <= 1}
                      onClick={() => setPage(currentPage - 1)}
                    >
                      Previous
                    </button>
                    <button
                      type="button"
                      className="pagination-button"
                      aria-label="Next history page"
                      disabled={currentPage >= pageCount}
                      onClick={() => setPage(currentPage + 1)}
                    >
                      Next
                    </button>
                  </div>
                </div>
              )}
            </section>
          )}
        </>
      )}

      {pendingDelete && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-slate-950/45 p-4">
          <section
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="delete-history-title"
            aria-describedby="delete-history-description"
            className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-2xl"
            onKeyDown={(event) => {
              if (event.key === 'Escape' && !deleting) {
                setPendingDelete(null);
                setDeleteError('');
              }
            }}
          >
            <div className="flex items-start gap-3">
              <div className="rounded-lg bg-rose-50 p-2 text-rose-600">
                <Trash2 className="size-5" aria-hidden="true" />
              </div>
              <div className="min-w-0 flex-1">
                <h2 id="delete-history-title" className="font-semibold text-slate-900">Delete saved review?</h2>
                <p id="delete-history-description" className="mt-2 text-sm leading-6 text-slate-600">
                  Permanently delete the saved snapshot for {pendingDelete.repository.fullName} pull request #{pendingDelete.pullRequest.number}? This cannot be undone.
                </p>
              </div>
              <button
                type="button"
                className="button-quiet -mr-2 -mt-2 px-2"
                aria-label="Close delete confirmation"
                disabled={deleting}
                onClick={() => {
                  setPendingDelete(null);
                  setDeleteError('');
                }}
              >
                <X className="size-4" aria-hidden="true" />
              </button>
            </div>
            {deleteError && <p className="mt-4 text-sm text-rose-700" role="alert">{deleteError}</p>}
            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                className="button-secondary"
                autoFocus
                disabled={deleting}
                onClick={() => {
                  setPendingDelete(null);
                  setDeleteError('');
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                className="button-primary bg-rose-600 hover:bg-rose-700"
                disabled={deleting}
                onClick={() => void confirmDelete()}
              >
                {deleting ? <><span className="spinner spinner-light" /> Deleting…</> : 'Delete permanently'}
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}

function HistorySummaryCard({
  summary,
  onOpen,
  onDelete,
}: {
  summary: ReviewHistorySummary;
  onOpen: () => void;
  onDelete: () => void;
}) {
  return (
    <article className="history-entry panel">
      <div className="history-entry-icon" aria-hidden="true"><GitPullRequest className="size-4" /></div>
      <div className="min-w-0 flex-1">
        <div className="history-entry-heading">
          <div className="min-w-0">
            <span className="history-repository-label">{summary.repository.fullName}</span>
            <h2 className="history-pull-title">{summary.pullRequest.title}</h2>
          </div>
          <span className={`review-status ${getStatusClass(summary.status)}`}>
            {summary.status === 'complete'
              ? <CheckCircle2 className="size-3.5" aria-hidden="true" />
              : <CircleAlert className="size-3.5" aria-hidden="true" />}
            {getStatusLabel(summary.status)}
          </span>
        </div>
        <div className="history-entry-meta">
          <span className="history-pr-number">PR #{summary.pullRequest.number}</span>
          <time dateTime={summary.completedAt}>{formatHistoryDate(summary.completedAt)}</time>
          <span><Clock3 className="size-3.5" aria-hidden="true" />{formatDuration(summary.durationMs)}</span>
        </div>
      </div>
      <div className="history-finding-count"><strong>{summary.findingCount}</strong><span>{summary.findingCount === 1 ? 'finding' : 'findings'}</span></div>
      <div className="flex shrink-0 items-center gap-2">
        <button
          type="button"
          className="button-secondary"
          aria-label={`Open saved review for ${summary.repository.fullName} pull request #${summary.pullRequest.number}`}
          onClick={onOpen}
        >
          <Eye className="size-4" aria-hidden="true" />
          Open
        </button>
        <button
          type="button"
          className="button-quiet text-rose-700 hover:text-rose-800"
          aria-label={`Delete saved review for ${summary.repository.fullName} pull request #${summary.pullRequest.number}`}
          onClick={onDelete}
        >
          <Trash2 className="size-4" aria-hidden="true" />
          Delete
        </button>
      </div>
    </article>
  );
}

function SavedReviewDetail({
  record,
  summary,
  state,
  error,
  onBack,
  onDelete,
}: {
  record: ReviewHistoryRecord | null;
  summary: ReviewHistorySummary | null;
  state: LoadState;
  error: string;
  onBack: () => void;
  onDelete: () => void;
}) {
  if (state === 'loading') {
    return (
      <div className="space-y-5">
        <button type="button" className="back-link" onClick={onBack}>
          <ArrowLeft className="size-4" aria-hidden="true" /> Review history
        </button>
        <div className="panel flex items-center gap-3 px-5 py-6 text-sm text-slate-600" role="status">
          <span className="spinner" />
          Opening the saved review snapshot…
        </div>
      </div>
    );
  }

  if (state === 'error' || !record) {
    return (
      <div className="space-y-5">
        <button type="button" className="back-link" onClick={onBack}>
          <ArrowLeft className="size-4" aria-hidden="true" /> Review history
        </button>
        <div className="notice notice-error" role="alert">
          <CircleAlert className="size-5 shrink-0" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <div className="font-semibold">Could not open this saved review</div>
            <p className="mt-1 text-sm">{error || 'The saved review snapshot is unavailable.'}</p>
          </div>
          {summary && (
            <button type="button" className="button-secondary shrink-0" onClick={onDelete}>
              Delete record
            </button>
          )}
        </div>
      </div>
    );
  }

  const execution = record.execution;
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button type="button" className="back-link" onClick={onBack}>
          <ArrowLeft className="size-4" aria-hidden="true" /> Review history
        </button>
        <button type="button" className="button-quiet text-rose-700 hover:text-rose-800" onClick={onDelete}>
          <Trash2 className="size-4" aria-hidden="true" /> Delete saved review
        </button>
      </div>

      <section className="review-hero panel">
        <div className="min-w-0 flex-1">
          <div className="eyebrow-muted">
            {record.repository.fullName} <span className="mx-1.5 text-slate-300">/</span>
            Pull request #{record.pullRequest.number}
          </div>
          <h1 className="mt-2 max-w-3xl text-2xl font-bold tracking-tight text-slate-900">
            {record.pullRequest.title}
          </h1>
          <div className="mt-3 flex flex-wrap items-center gap-3 text-sm text-slate-500">
            <span className={`review-status ${getStatusClass(record.status)}`}>
              {record.status === 'complete'
                ? <CheckCircle2 className="size-4" aria-hidden="true" />
                : <CircleAlert className="size-4" aria-hidden="true" />}
              {getStatusLabel(record.status)}
            </span>
            <time dateTime={record.completedAt}>Completed {formatHistoryDate(record.completedAt)}</time>
            <span className="inline-flex items-center gap-1.5">
              <Clock3 className="size-3.5" aria-hidden="true" />
              {formatDuration(record.durationMs)}
            </span>
          </div>
        </div>
        <div className="review-action">
          <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">Saved snapshot</div>
          <div className="mt-2 text-sm font-semibold text-slate-900">
            {record.findingCount} {record.findingCount === 1 ? 'finding' : 'findings'}
          </div>
          <div className="mt-1 text-xs text-slate-500">No agents were rerun to open this record.</div>
        </div>
      </section>

      <section className="panel space-y-3 p-5 sm:px-6" aria-label="Saved agent statuses">
        <h2 className="text-sm font-semibold text-slate-800">Agent execution snapshot</h2>
        <div className="flex flex-wrap gap-2">
          {execution.agentExecutions.map((agent) => (
            <span
              className={`agent-error-chip ${agent.status === 'complete' ? 'text-emerald-700' : agent.status === 'partial' ? 'text-amber-700' : 'text-rose-700'}`}
              key={agent.agentId}
            >
              {agentLabels[agent.agentId]}: {agent.status}
            </span>
          ))}
        </div>
        <div className="space-y-3">
          {execution.agentExecutions.filter((agent) => agent.rejectionDiagnostics).map((agent) => (
            <div key={agent.agentId}>
              <div className="text-xs font-medium text-slate-700">{agentLabels[agent.agentId]}</div>
              <FindingRejectionDiagnosticsPanel diagnostics={agent.rejectionDiagnostics} />
            </div>
          ))}
        </div>
        {execution.errors.length > 0 && (
          <ul className="space-y-1 text-xs text-slate-600">
            {execution.errors.map((item) => (
              <li key={`${item.agentId}-${item.code}`}>
                {agentLabels[item.agentId]}: {formatCode(item.code)}
              </li>
            ))}
          </ul>
        )}
      </section>

      <FindingsPanel findings={execution.findings} />
    </div>
  );
}

function getHistoryErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === 'REVIEW_HISTORY_NOT_FOUND') {
      return 'This browser could not authorize the saved review. Its capability may be invalid or the record may have been deleted.';
    }
    if (error.code === 'HISTORY_REFERENCE_NOT_FOUND') {
      return 'This browser has no saved access reference for this review. Reopen it in the browser that saved it.';
    }
    if (error.code === 'HISTORY_STORAGE_UNAVAILABLE') {
      return 'Browser history storage is unavailable. Enable IndexedDB and try again.';
    }
    if (error.code === 'INSECURE_HISTORY_TRANSPORT') {
      return 'Review history requires a secure connection. Open the dashboard over HTTPS and try again.';
    }
    return error.message;
  }
  return error instanceof Error ? error.message : 'An unexpected error occurred. Please try again.';
}

function getStatusLabel(status: ReviewStatus): string {
  return status === 'complete' ? 'Complete' : status === 'partial' ? 'Partial' : 'Failed';
}

function getStatusClass(status: ReviewStatus): string {
  return status === 'complete'
    ? 'review-status-complete'
    : status === 'partial'
      ? 'review-status-partial'
      : 'review-status-failed';
}

function formatHistoryDate(value: string): string {
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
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
