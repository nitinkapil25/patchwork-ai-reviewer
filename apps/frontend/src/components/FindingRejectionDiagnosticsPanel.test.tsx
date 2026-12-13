import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import FindingRejectionDiagnosticsPanel from './FindingRejectionDiagnosticsPanel';

describe('FindingRejectionDiagnosticsPanel', () => {
  it('shows aggregate counts and safe rejection details', () => {
    render(
      <FindingRejectionDiagnosticsPanel
        diagnostics={{
          reportedCount: 3,
          acceptedCount: 1,
          rejectedCount: 2,
          duplicateCount: 0,
          rejections: [
            {
              findingIndex: 1,
              stage: 'schema_validation',
              reason: 'INVALID_MODEL_FINDING',
              schemaIssues: [{ field: 'category', code: 'invalid_value' }],
            },
            {
              findingIndex: 2,
              stage: 'output_parsing',
              reason: 'INVALID_MODEL_FINDING',
              parserFailure: 'INVALID_ENTRY_JSON',
              schemaIssues: [],
            },
          ],
        }}
      />,
    );

    expect(screen.getByText(/Findings reported: 3; accepted: 1; rejected: 2; duplicates: 0/)).toBeInTheDocument();
    expect(screen.getByText('Rejection details (2)')).toBeInTheDocument();
    expect(screen.getByText(/Finding 2: schema validation — invalid model finding/)).toBeInTheDocument();
    expect(screen.getByText(/category: invalid_value/)).toBeInTheDocument();
    expect(screen.getByText(/Finding 3: output parsing — invalid model finding \(invalid entry json\)/)).toBeInTheDocument();
  });

  it('renders nothing when an agent has no rejection diagnostics', () => {
    const { container } = render(<FindingRejectionDiagnosticsPanel diagnostics={undefined} />);

    expect(container).toBeEmptyDOMElement();
  });
});
