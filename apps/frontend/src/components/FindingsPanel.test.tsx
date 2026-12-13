import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import FindingsPanel from './FindingsPanel';
import type { ConsolidatedFinding } from '../types';

const findings: ConsolidatedFinding[] = [
  {
    representative: {
      agentId: 'bug-detection',
      findingId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      category: 'null_handling',
      severity: 'High',
      title: 'Guard the missing account',
      description: 'The changed handler assumes the account lookup always succeeds.',
      reasoningSummary: 'A missing value reaches a property access.',
      filePath: 'src/accounts.ts',
      lineNumber: 48,
      side: 'RIGHT',
      confidence: 0.94,
      evidence: 'account.profile.name',
      suggestedImprovement: 'Check the account before reading profile.',
    },
    sourceFindings: [{
      agentId: 'bug-detection',
      findingId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      category: 'null_handling',
      severity: 'High',
      title: 'Guard the missing account',
      description: 'The changed handler assumes the account lookup always succeeds.',
      reasoningSummary: 'A missing value reaches a property access.',
      filePath: 'src/accounts.ts',
      lineNumber: 48,
      side: 'RIGHT',
      confidence: 0.94,
      evidence: 'account.profile.name',
      suggestedImprovement: 'Check the account before reading profile.',
    }],
    reportedBy: ['bug-detection'],
    duplicateCount: 0,
  },
  {
    representative: {
      agentId: 'security-analysis',
      findingId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      category: 'injection',
      severity: 'Critical',
      title: 'Bind the query parameter',
      description: 'Untrusted input is concatenated into a database query.',
      reasoningSummary: 'Input can modify the query expression.',
      securityImpact: 'An attacker may read records outside the intended scope.',
      attackSurface: 'A request parameter passed into the query.',
      filePath: 'src/database.ts',
      lineNumber: 19,
      side: 'RIGHT',
      confidence: 0.97,
      evidence: 'query += request.query.id',
      suggestedRemediation: 'Use parameterized query values.',
      cweIds: ['CWE-89'],
    },
    sourceFindings: [{
      agentId: 'security-analysis',
      findingId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      category: 'injection',
      severity: 'Critical',
      title: 'Bind the query parameter',
      description: 'Untrusted input is concatenated into a database query.',
      reasoningSummary: 'Input can modify the query expression.',
      securityImpact: 'An attacker may read records outside the intended scope.',
      attackSurface: 'A request parameter passed into the query.',
      filePath: 'src/database.ts',
      lineNumber: 19,
      side: 'RIGHT',
      confidence: 0.97,
      evidence: 'query += request.query.id',
      suggestedRemediation: 'Use parameterized query values.',
      cweIds: ['CWE-89'],
    }],
    reportedBy: ['security-analysis'],
    duplicateCount: 0,
  },
];

describe('FindingsPanel', () => {
  it('filters actual findings by agent, severity, file path and search, and clears filters', async () => {
    const user = userEvent.setup();
    render(<FindingsPanel findings={findings} />);

    expect(screen.getByText('Guard the missing account')).toBeInTheDocument();
    expect(screen.getByText('Bind the query parameter')).toBeInTheDocument();

    await user.selectOptions(screen.getByRole('combobox', { name: 'Filter by agent' }), 'security-analysis');
    expect(screen.queryByText('Guard the missing account')).not.toBeInTheDocument();
    expect(screen.getByText('Bind the query parameter')).toBeInTheDocument();

    await user.selectOptions(screen.getByRole('combobox', { name: 'Filter by severity' }), 'High');
    expect(screen.getByText('No findings match these filters')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(screen.getByText('Guard the missing account')).toBeInTheDocument();
    expect(screen.getByText('Bind the query parameter')).toBeInTheDocument();

    await user.type(screen.getByRole('textbox', { name: 'Filter by file path' }), 'database');
    expect(screen.queryByText('Guard the missing account')).not.toBeInTheDocument();
    expect(screen.getByText('Bind the query parameter')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Filter by category' }), 'injection');
    expect(screen.queryByText('Guard the missing account')).not.toBeInTheDocument();
    expect(screen.getByText('Bind the query parameter')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    await user.type(screen.getByRole('textbox', { name: 'Search findings' }), 'missing');
    expect(screen.getByText('Guard the missing account')).toBeInTheDocument();
    expect(screen.queryByText('Bind the query parameter')).not.toBeInTheDocument();
  });

  it('expands grounded evidence, remediation, security impact and CWE details', async () => {
    const user = userEvent.setup();
    render(<FindingsPanel findings={findings} />);
    const finding = screen.getByRole('button', { name: /Bind the query parameter/ });

    await user.click(finding);

    expect(finding).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Changed-line evidence')).toBeInTheDocument();
    expect(screen.getByText('query += request.query.id')).toBeInTheDocument();
    expect(screen.getByText('An attacker may read records outside the intended scope.')).toBeInTheDocument();
    expect(screen.getByText('Use parameterized query values.')).toBeInTheDocument();
    expect(screen.getByText('CWE-89')).toBeInTheDocument();
  });

  it('renders the successful empty findings state', () => {
    render(<FindingsPanel findings={[]} />);
    expect(screen.getByText('No findings in this review')).toBeInTheDocument();
  });
});
