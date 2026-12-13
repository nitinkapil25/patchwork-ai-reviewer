import type { FindingRejectionDiagnostics } from '../types';

export default function FindingRejectionDiagnosticsPanel({
  diagnostics,
}: {
  diagnostics: FindingRejectionDiagnostics | undefined;
}) {
  if (!diagnostics) return null;

  return (
    <div className="mt-3 border-t border-slate-100 pt-3 text-xs text-slate-600">
      <div>
        Findings reported: {diagnostics.reportedCount}; accepted: {diagnostics.acceptedCount};
        {' '}rejected: {diagnostics.rejectedCount}; duplicates: {diagnostics.duplicateCount}
      </div>
      {diagnostics.rejections.length > 0 && (
        <details className="mt-2">
          <summary className="cursor-pointer font-medium text-slate-700">
            Rejection details ({diagnostics.rejections.length})
          </summary>
          <ul className="mt-2 space-y-1 pl-4">
            {diagnostics.rejections.map((rejection) => (
              <li key={`${rejection.findingIndex}-${rejection.stage}-${rejection.reason}`}>
                Finding {rejection.findingIndex + 1}: {formatCode(rejection.stage)} — {formatCode(rejection.reason)}
                {rejection.parserFailure && ` (${formatCode(rejection.parserFailure)})`}
                {rejection.schemaIssues.length > 0 && (
                  <span>
                    {' '}({rejection.schemaIssues.map((issue) => `${issue.field}: ${issue.code}`).join(', ')})
                  </span>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function formatCode(value: string): string {
  return value.toLowerCase().replace(/_/g, ' ');
}
