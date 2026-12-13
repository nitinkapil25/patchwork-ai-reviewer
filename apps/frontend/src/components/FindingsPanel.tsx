import { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Copy,
  FileCode2,
  Search,
  ShieldAlert,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import type { AgentId, ConsolidatedFinding, FindingSeverity } from '../types';

const agentLabels: Record<AgentId, string> = {
  'code-analyzer': 'Code Analyzer',
  'bug-detection': 'Bug Detection',
  'security-analysis': 'Security Analysis',
};

const severityStyles: Record<FindingSeverity, string> = {
  Critical: 'severity-critical',
  High: 'severity-high',
  Medium: 'severity-medium',
  Low: 'severity-low',
  Informational: 'severity-info',
};

interface FindingsPanelProps {
  findings: ConsolidatedFinding[];
}

export default function FindingsPanel({ findings }: FindingsPanelProps) {
  const [query, setQuery] = useState('');
  const [severity, setSeverity] = useState<FindingSeverity | 'all'>('all');
  const [agent, setAgent] = useState<AgentId | 'all'>('all');
  const [category, setCategory] = useState('all');
  const [filePath, setFilePath] = useState('');
  const [expanded, setExpanded] = useState<string | null>(null);

  const categories = useMemo(
    () => [...new Set(findings.flatMap((group) => group.sourceFindings.map((item) => item.category)))].sort(),
    [findings],
  );
  const filtered = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    const normalizedFile = filePath.trim().toLowerCase();
    return findings.filter((group) => {
      const sourceFindings = group.sourceFindings;
      const matchesSeverity = severity === 'all'
        || sourceFindings.some((item) => item.severity === severity);
      const matchesAgent = agent === 'all' || group.reportedBy.includes(agent);
      const matchesCategory = category === 'all'
        || sourceFindings.some((item) => item.category === category);
      const matchesFile = normalizedFile.length === 0
        || sourceFindings.some((item) => item.filePath.toLowerCase().includes(normalizedFile));
      const matchesQuery = normalizedQuery.length === 0 || sourceFindings.some((item) =>
        [
          item.title,
          item.description,
          item.reasoningSummary,
          item.filePath,
          item.evidence,
          item.category,
          ...group.reportedBy,
        ].join(' ').toLowerCase().includes(normalizedQuery));
      return matchesSeverity && matchesAgent && matchesCategory && matchesFile && matchesQuery;
    });
  }, [agent, category, filePath, findings, query, severity]);

  const hasFilters = severity !== 'all' || agent !== 'all' || category !== 'all'
    || filePath.length > 0 || query.length > 0;
  const clearFilters = () => {
    setQuery('');
    setSeverity('all');
    setAgent('all');
    setCategory('all');
    setFilePath('');
  };

  return (
    <section className="panel overflow-hidden" aria-labelledby="findings-title">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 px-5 py-5 sm:px-7">
        <div>
          <div className="flex items-center gap-2">
            <ShieldAlert className="size-5 text-slate-500" aria-hidden="true" />
            <h2 id="findings-title" className="text-lg font-semibold tracking-tight text-slate-900">
              Review findings
            </h2>
            <span className="count-chip">{findings.length}</span>
          </div>
          <p className="mt-1 text-sm text-slate-500">
            Consolidated proposals from the three review agents
          </p>
        </div>
        {hasFilters && (
          <button type="button" className="button-quiet" onClick={clearFilters}>
            <X className="size-4" aria-hidden="true" />
            Clear filters
          </button>
        )}
      </div>

      <div className="grid gap-3 border-b border-slate-100 bg-slate-50/70 px-5 py-4 sm:grid-cols-2 lg:grid-cols-[minmax(190px,1.3fr)_repeat(3,minmax(130px,0.8fr)] sm:px-7">
        <label className="relative block">
          <span className="sr-only">Search findings</span>
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" aria-hidden="true" />
          <input
            aria-label="Search findings"
            className="control-input pl-9"
            placeholder="Search findings…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <label>
          <span className="sr-only">Filter by severity</span>
          <select aria-label="Filter by severity" className="control-input" value={severity} onChange={(event) => setSeverity(event.target.value as FindingSeverity | 'all')}>
            <option value="all">All severities</option>
            {['Critical', 'High', 'Medium', 'Low', 'Informational'].map((value) => <option key={value}>{value}</option>)}
          </select>
        </label>
        <label>
          <span className="sr-only">Filter by agent</span>
          <select aria-label="Filter by agent" className="control-input" value={agent} onChange={(event) => setAgent(event.target.value as AgentId | 'all')}>
            <option value="all">All agents</option>
            {Object.entries(agentLabels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
        </label>
        <label>
          <span className="sr-only">Filter by category</span>
          <select aria-label="Filter by category" className="control-input" value={category} onChange={(event) => setCategory(event.target.value)}>
            <option value="all">All categories</option>
            {categories.map((value) => <option key={value} value={value}>{formatCategory(value)}</option>)}
          </select>
        </label>
        <label className="relative block sm:col-span-2 lg:col-span-4">
          <span className="sr-only">Filter by file path</span>
          <FileCode2 className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" aria-hidden="true" />
          <input
            aria-label="Filter by file path"
            className="control-input pl-9"
            placeholder="Filter by file path"
            value={filePath}
            onChange={(event) => setFilePath(event.target.value)}
          />
        </label>
      </div>

      <div className="flex items-center justify-between px-5 py-3 text-xs font-medium text-slate-500 sm:px-7">
        <span className="inline-flex items-center gap-1.5">
          <SlidersHorizontal className="size-3.5" aria-hidden="true" />
          Showing {filtered.length} of {findings.length}
        </span>
        <span>Evidence is quoted from changed lines</span>
      </div>

      {filtered.length === 0 ? (
        <div className="empty-block mx-5 mb-5 sm:mx-7">
          <div className="empty-icon"><Search className="size-5" aria-hidden="true" /></div>
          <h3 className="font-semibold text-slate-800">
            {findings.length === 0 ? 'No findings in this review' : 'No findings match these filters'}
          </h3>
          <p className="mt-1 max-w-sm text-sm text-slate-500">
            {findings.length === 0
              ? 'The agents completed without returning any validated findings.'
              : 'Try a different search or clear the selected filters.'}
          </p>
        </div>
      ) : (
        <div className="divide-y divide-slate-100">
          {filtered.map((group) => (
            <FindingCard
              key={group.representative.findingId}
              group={group}
              expanded={expanded === group.representative.findingId}
              onToggle={() => setExpanded((current) =>
                current === group.representative.findingId ? null : group.representative.findingId)}
            />
          ))}
        </div>
      )}
    </section>
  );
}

function FindingCard({
  group,
  expanded,
  onToggle,
}: {
  group: ConsolidatedFinding;
  expanded: boolean;
  onToggle: () => void;
}) {
  const finding = group.representative;
  const [copied, setCopied] = useState(false);
  const copyEvidence = async () => {
    try {
      await navigator.clipboard.writeText(finding.evidence);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  };

  return (
    <article className="px-5 py-4 transition-colors hover:bg-slate-50/70 sm:px-7">
      <button
        type="button"
        className="flex w-full items-start gap-3 text-left"
        aria-expanded={expanded}
        onClick={onToggle}
      >
        <span className={`severity-dot mt-1.5 ${severityStyles[finding.severity]}`} aria-hidden="true" />
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-semibold text-slate-900">{finding.title}</span>
            <span className={`severity-label ${severityStyles[finding.severity]}`}>{finding.severity}</span>
            {group.duplicateCount > 0 && (
              <span className="merged-label">Reported by {group.reportedBy.length} agents</span>
            )}
          </span>
          <span className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
            <span className="font-mono text-slate-700">{finding.filePath}:{finding.lineNumber}</span>
            <span aria-hidden="true">·</span>
            <span>{finding.side} side</span>
            <span aria-hidden="true">·</span>
            <span>{formatCategory(finding.category)}</span>
            <span aria-hidden="true">·</span>
            <span>{agentLabels[finding.agentId]}</span>
          </span>
        </span>
        <span className="mt-0.5 shrink-0 text-slate-400">
          {expanded ? <ChevronDown className="size-4" aria-hidden="true" /> : <ChevronRight className="size-4" aria-hidden="true" />}
        </span>
      </button>

      {expanded && (
        <div className="ml-6 mt-4 space-y-4 sm:ml-8">
          <p className="max-w-4xl text-sm leading-6 text-slate-700">{finding.description}</p>
          <div className="grid gap-4 sm:grid-cols-2">
            <Detail label="Reasoning" value={finding.reasoningSummary} />
            <Detail label="Confidence" value={`${Math.round(finding.confidence * 100)}%`} />
            {finding.securityImpact && <Detail label="Security impact" value={finding.securityImpact} />}
            {finding.attackSurface && <Detail label="Attack surface" value={finding.attackSurface} />}
          </div>
          {finding.evidence && (
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">Changed-line evidence</span>
                <button type="button" className="button-quiet px-2 py-1 text-xs" onClick={copyEvidence}>
                  <Copy className="size-3.5" aria-hidden="true" />{copied ? 'Copied' : 'Copy'}
                </button>
              </div>
              <pre className="evidence-block"><code>{finding.evidence}</code></pre>
            </div>
          )}
          {(finding.suggestedImprovement || finding.suggestedRemediation) && (
            <Detail label="Suggested remediation" value={finding.suggestedRemediation ?? finding.suggestedImprovement ?? ''} />
          )}
          {finding.cweIds && finding.cweIds.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">CWE</span>
              {finding.cweIds.map((id) => <span className="cwe-chip" key={id}>{id}</span>)}
            </div>
          )}
          <div>
            <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">Agent reports</span>
            <div className="mt-2 flex flex-wrap gap-2">
              {group.sourceFindings.map((source) => (
                <span className="agent-chip" key={source.findingId}>
                  {agentLabels[source.agentId]}
                  <span className="text-slate-400">·</span>
                  {source.severity}
                </span>
              ))}
            </div>
          </div>
          {group.sourceFindings.length > 1 && (
            <div className="space-y-3">
              <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">Preserved source details</span>
              {group.sourceFindings.filter((source) => source.findingId !== finding.findingId).map((source) => (
                <div className="rounded-lg border border-slate-100 bg-slate-50/70 p-3" key={source.findingId}>
                  <div className="mb-2 flex flex-wrap items-center gap-2 text-xs font-semibold text-slate-700">
                    <span>{agentLabels[source.agentId]}</span>
                    <span className={`severity-label ${severityStyles[source.severity]}`}>{source.severity}</span>
                    <span className="font-normal text-slate-400">{formatCategory(source.category)}</span>
                  </div>
                  <p className="text-sm leading-5 text-slate-700">{source.description}</p>
                  {source.reasoningSummary && <Detail label="Reasoning" value={source.reasoningSummary} />}
                  {source.evidence && <pre className="evidence-block mt-2"><code>{source.evidence}</code></pre>}
                  {(source.suggestedImprovement || source.suggestedRemediation) && (
                    <div className="mt-3"><Detail label="Suggested remediation" value={source.suggestedRemediation ?? source.suggestedImprovement ?? ''} /></div>
                  )}
                  {source.securityImpact && <div className="mt-3"><Detail label="Security impact" value={source.securityImpact} /></div>}
                  {source.cweIds && source.cweIds.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-2">
                      {source.cweIds.map((id) => <span className="cwe-chip" key={id}>{id}</span>)}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
          <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500">
            {finding.filePath}:{finding.lineNumber}
          </div>
        </div>
      )}
    </article>
  );
}

function Detail({ label, value }: { label: string; value: string }) {
  if (!value.trim()) return null;
  return (
    <div>
      <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</h4>
      <p className="text-sm leading-6 text-slate-700">{value}</p>
    </div>
  );
}

function formatCategory(category: string): string {
  return category
    .split('_')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}
