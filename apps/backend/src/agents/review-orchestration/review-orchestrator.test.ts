import assert from 'node:assert/strict';
import test from 'node:test';
import type { BugDetectionExecution } from '../bug-detection/bug-detection-schema';
import { bugDetectionFindingSchema } from '../bug-detection/bug-detection-schema';
import type { BugDetectionRunner } from '../bug-detection/bug-detection-service';
import type { CodeAnalyzerExecution, CodeAnalyzerFinding } from '../code-analyzer/code-analyzer-schema';
import { codeAnalyzerFindingSchema } from '../code-analyzer/code-analyzer-schema';
import type { CodeAnalyzerRunner } from '../code-analyzer/code-analyzer-service';
import type { SecurityAnalysisExecution } from '../security-analysis/security-analysis-schema';
import { securityAnalysisFindingSchema } from '../security-analysis/security-analysis-schema';
import type { SecurityAnalysisRunner } from '../security-analysis/security-analysis-service';
import type { ReviewAgentInput } from '../review-input';
import { consolidateFindings } from './finding-consolidation';
import { ReviewOrchestrator } from './review-orchestrator';

const sharedDescription = 'A rejected operation is not handled, so the caller receives an invalid result.';
const sharedTitle = 'Handle the rejected operation';

function reviewInput(overrides: Partial<ReviewAgentInput> = {}): ReviewAgentInput {
  return {
    repository: { fullName: 'octo-org/reviewer' },
    pullRequest: {
      number: 12,
      title: 'Handle rejected operations',
      body: null,
      bodyTruncated: false,
      state: 'open',
      headBranch: 'feature/errors',
      baseBranch: 'main',
    },
    diff: {
      rawRetrievalStatus: 'complete',
      parsingStatus: 'complete',
      page: 1,
      perPage: 30,
      totalCount: 1,
      hasNextPage: false,
      githubFileLimitReached: false,
      complete: true,
      files: [],
    },
    ...overrides,
  };
}

function codeFinding(
  overrides: Partial<CodeAnalyzerFinding> = {},
): CodeAnalyzerFinding {
  return codeAnalyzerFindingSchema.parse({
    agentId: 'code-analyzer',
    findingId: '11111111-1111-4111-8111-111111111111',
    category: 'error_handling',
    severity: 'Medium',
    title: sharedTitle,
    description: sharedDescription,
    reasoningSummary: 'The operation rejects without an appropriate fallback.',
    filePath: 'src/worker.ts',
    lineNumber: 14,
    side: 'RIGHT',
    confidence: 0.9,
    evidence: 'await operation()',
    suggestedImprovement: 'Handle the rejected operation.',
    ...overrides,
  });
}

function bugFinding(
  overrides: Partial<ReturnType<typeof bugDetectionFindingSchema.parse>> = {},
): ReturnType<typeof bugDetectionFindingSchema.parse> {
  return bugDetectionFindingSchema.parse({
    agentId: 'bug-detection',
    findingId: '22222222-2222-4222-8222-222222222222',
    category: 'error_handling',
    severity: 'High',
    title: sharedTitle,
    description: sharedDescription,
    reasoningSummary: 'The rejection is allowed to escape and break the caller.',
    filePath: 'src/worker.ts',
    lineNumber: 14,
    side: 'RIGHT',
    confidence: 0.88,
    evidence: 'await operation()',
    suggestedImprovement: 'Catch and handle the rejection.',
    ...overrides,
  });
}

function securityFinding(
  overrides: Partial<ReturnType<typeof securityAnalysisFindingSchema.parse>> = {},
): ReturnType<typeof securityAnalysisFindingSchema.parse> {
  return securityAnalysisFindingSchema.parse({
    agentId: 'security-analysis',
    findingId: '33333333-3333-4333-8333-333333333333',
    category: 'security_error_handling',
    severity: 'High',
    title: 'Return a generic error to callers',
    description: 'The response includes internal diagnostic data that can disclose sensitive details.',
    reasoningSummary: 'The returned diagnostic text is visible to an untrusted caller.',
    securityImpact: 'An attacker may learn internal system details.',
    attackSurface: 'The externally visible error response.',
    filePath: 'src/worker.ts',
    lineNumber: 14,
    side: 'RIGHT',
    confidence: 0.9,
    evidence: 'await operation()',
    suggestedRemediation: 'Return a generic response and keep details server-side.',
    cweIds: ['CWE-209'],
    ...overrides,
  });
}

function codeExecution(options: {
  status?: 'complete' | 'partial' | 'failed';
  findings?: CodeAnalyzerFinding[];
  invalidFindingCount?: number;
  duplicateFindingCount?: number;
  rejectionDiagnostics?: CodeAnalyzerExecution['rejectionDiagnostics'];
  failureCode?: string;
} = {}): CodeAnalyzerExecution {
  const findings = options.findings ?? [];
  const invalidFindingCount = options.invalidFindingCount ?? 0;
  const duplicateFindingCount = options.duplicateFindingCount ?? 0;
  const status = options.status ?? 'complete';
  return {
    agentId: 'code-analyzer',
    status,
    provider: 'mock',
    model: 'mock-model',
    durationMs: 2,
    attempts: 1,
    findingCount: findings.length + invalidFindingCount + duplicateFindingCount,
    validFindingCount: findings.length,
    invalidFindingCount,
    inputBytes: 100,
    findings,
    invalidFindings: Array.from({ length: invalidFindingCount }, (_, index) => ({
      index,
      reason: 'EVIDENCE_NOT_IN_LINE' as const,
    })),
    ...(options.rejectionDiagnostics
      ? { rejectionDiagnostics: options.rejectionDiagnostics }
      : {}),
    ...(options.failureCode ? { failureCode: options.failureCode } : {}),
  };
}

function bugExecution(options: {
  status?: 'complete' | 'partial' | 'failed';
  findings?: ReturnType<typeof bugDetectionFindingSchema.parse>[];
  invalidFindingCount?: number;
  duplicateFindingCount?: number;
  failureCode?: string;
} = {}): BugDetectionExecution {
  const findings = options.findings ?? [];
  const invalidFindingCount = options.invalidFindingCount ?? 0;
  const duplicateFindingCount = options.duplicateFindingCount ?? 0;
  const status = options.status ?? 'complete';
  return {
    agentId: 'bug-detection',
    status,
    provider: 'mock',
    model: 'mock-model',
    durationMs: 3,
    attempts: 1,
    findingCount: findings.length + invalidFindingCount + duplicateFindingCount,
    validFindingCount: findings.length,
    invalidFindingCount,
    duplicateFindingCount,
    inputBytes: 100,
    findings,
    invalidFindings: Array.from({ length: invalidFindingCount }, (_, index) => ({
      index,
      reason: 'EVIDENCE_NOT_IN_LINE' as const,
    })),
    ...(options.failureCode ? { failureCode: options.failureCode } : {}),
  };
}

function securityExecution(options: {
  status?: 'complete' | 'partial' | 'failed';
  findings?: ReturnType<typeof securityAnalysisFindingSchema.parse>[];
  invalidFindingCount?: number;
  duplicateFindingCount?: number;
  failureCode?: string;
} = {}): SecurityAnalysisExecution {
  const findings = options.findings ?? [];
  const invalidFindingCount = options.invalidFindingCount ?? 0;
  const duplicateFindingCount = options.duplicateFindingCount ?? 0;
  const status = options.status ?? 'complete';
  return {
    agentId: 'security-analysis',
    status,
    provider: 'mock',
    model: 'mock-model',
    durationMs: 4,
    attempts: 1,
    findingCount: findings.length + invalidFindingCount + duplicateFindingCount,
    validFindingCount: findings.length,
    invalidFindingCount,
    duplicateFindingCount,
    inputBytes: 100,
    findings,
    invalidFindings: Array.from({ length: invalidFindingCount }, (_, index) => ({
      index,
      reason: 'EVIDENCE_NOT_IN_LINE' as const,
    })),
    ...(options.failureCode ? { failureCode: options.failureCode } : {}),
  };
}

test('finding consolidation', async (t) => {
  await t.test('merges equivalent cross-agent findings and preserves every source report', () => {
    const sourceFindings = [codeFinding(), bugFinding()];
    const result = consolidateFindings(sourceFindings);

    assert.equal(result.findings.length, 1);
    assert.equal(result.duplicateFindingCount, 1);
    assert.equal(result.findings[0]?.representative, sourceFindings[0]);
    assert.deepEqual(result.findings[0]?.sourceFindings, sourceFindings);
    assert.deepEqual(result.findings[0]?.reportedBy, ['code-analyzer', 'bug-detection']);
    assert.equal(result.findings[0]?.sourceFindings[1]?.evidence, 'await operation()');
  });

  await t.test('keeps same-line findings separate when category, impact, line, or side differs', () => {
    const findings = [
      codeFinding(),
      bugFinding({
        category: 'logic_error',
        description: sharedDescription,
      }),
      bugFinding({
        findingId: '44444444-4444-4444-8444-444444444444',
        description: 'A database update is not committed, leaving the stored account balance unchanged.',
      }),
      bugFinding({
        findingId: '55555555-5555-4555-8555-555555555555',
        lineNumber: 15,
      }),
      bugFinding({
        findingId: '66666666-6666-4666-8666-666666666666',
        side: 'LEFT',
      }),
    ];
    const result = consolidateFindings(findings);

    assert.equal(result.findings.length, findings.length);
    assert.equal(result.duplicateFindingCount, 0);
  });

  await t.test('does not merge duplicate reports from the same agent', () => {
    const result = consolidateFindings([
      codeFinding(),
      codeFinding({ findingId: '77777777-7777-4777-8777-777777777777' }),
    ]);

    assert.equal(result.findings.length, 2);
    assert.equal(result.duplicateFindingCount, 0);
  });
});

test('review orchestration', async (t) => {
  await t.test('executes all agents sequentially with the same normalized input', async () => {
    const input = reviewInput();
    const receivedInputs: ReviewAgentInput[] = [];
    const executionOrder: string[] = [];
    const lifecycle: string[] = [];
    let activeAgents = 0;
    let maximumConcurrency = 0;
    const run = async <T>(agentId: string, result: T): Promise<T> => {
      executionOrder.push(agentId);
      activeAgents += 1;
      maximumConcurrency = Math.max(maximumConcurrency, activeAgents);
      await new Promise((resolve) => setTimeout(resolve, 1));
      activeAgents -= 1;
      return result;
    };
    const orchestrator = new ReviewOrchestrator({
      codeAnalyzer: {
        execute: async (sharedInput) => {
          receivedInputs.push(sharedInput);
          return run('code-analyzer', codeExecution({ findings: [codeFinding()] }));
        },
      } satisfies CodeAnalyzerRunner,
      bugDetection: {
        execute: async (sharedInput) => {
          receivedInputs.push(sharedInput);
          return run('bug-detection', bugExecution({ findings: [bugFinding()] }));
        },
      } satisfies BugDetectionRunner,
      securityAnalysis: {
        execute: async (sharedInput) => {
          receivedInputs.push(sharedInput);
          return run('security-analysis', securityExecution({ findings: [securityFinding()] }));
        },
      } satisfies SecurityAnalysisRunner,
    });

    const result = await orchestrator.execute(input, {
      reviewId: '01234567-89ab-4cde-8fab-0123456789ab',
      progress: {
        reviewStarted: () => lifecycle.push('review:started'),
        agentStarted: (agentId) => lifecycle.push(`agent:started:${agentId}`),
        agentCompleted: (agentId) => lifecycle.push(`agent:completed:${agentId}`),
        agentFailed: (agentId) => lifecycle.push(`agent:failed:${agentId}`),
        reviewConsolidating: () => lifecycle.push('review:consolidating'),
        reviewFinished: (status) => lifecycle.push(`review:${status}`),
      },
    });

    assert.deepEqual(executionOrder, ['code-analyzer', 'bug-detection', 'security-analysis']);
    assert.equal(maximumConcurrency, 1);
    assert.equal(receivedInputs.length, 3);
    assert.ok(receivedInputs.every((receivedInput) => receivedInput === input));
    assert.equal(result.status, 'complete');
    assert.equal(result.reviewId, '01234567-89ab-4cde-8fab-0123456789ab');
    assert.deepEqual(lifecycle, [
      'review:started',
      'agent:started:code-analyzer',
      'agent:completed:code-analyzer',
      'agent:started:bug-detection',
      'agent:completed:bug-detection',
      'agent:started:security-analysis',
      'agent:completed:security-analysis',
      'review:consolidating',
      'review:complete',
    ]);
    assert.equal(result.findings.length, 2);
    assert.equal(result.findingCounts.agentReported, 3);
    assert.equal(result.findingCounts.consolidated, 2);
    assert.equal(result.findingCounts.duplicates.acrossAgents, 1);
    assert.equal(result.findingCounts.bySeverity.Medium, 1);
    assert.equal(result.findingCounts.bySeverity.High, 2);
    assert.equal(result.findingCounts.byAgent['code-analyzer'], 1);
    assert.equal(result.findingCounts.byAgent['bug-detection'], 1);
    assert.equal(result.findingCounts.byAgent['security-analysis'], 1);
  });

  await t.test('isolates thrown failures, sanitizes errors, and retains partial findings', async () => {
    const lifecycle: string[] = [];
    const orchestrator = new ReviewOrchestrator({
      codeAnalyzer: {
        execute: async () => {
          throw new Error('secret prompt or provider credential');
        },
      },
      bugDetection: {
        execute: async () => bugExecution({
          status: 'partial',
          findings: [bugFinding()],
          invalidFindingCount: 1,
        }),
      },
      securityAnalysis: {
        execute: async () => securityExecution(),
      },
    });

    const result = await orchestrator.execute(reviewInput(), {
      progress: {
        reviewStarted: () => lifecycle.push('review:started'),
        agentStarted: (agentId) => lifecycle.push(`agent:started:${agentId}`),
        agentCompleted: (agentId, status) => lifecycle.push(`agent:${status}:${agentId}`),
        agentFailed: (agentId, _durationMs, code) => lifecycle.push(`agent:failed:${agentId}:${code}`),
        reviewConsolidating: () => lifecycle.push('review:consolidating'),
        reviewFinished: (status) => lifecycle.push(`review:${status}`),
      },
    });

    assert.equal(result.status, 'partial');
    assert.equal(result.agentExecutions[0]?.failureCode, 'AGENT_EXECUTION_FAILED');
    assert.equal(result.findings.length, 1);
    assert.equal(result.findingCounts.agentReported, 1);
    assert.equal(result.findingCounts.invalid, 1);
    assert.deepEqual(result.partialReasons, ['AGENT_FAILURE', 'AGENT_PARTIAL']);
    assert.deepEqual(lifecycle, [
      'review:started',
      'agent:started:code-analyzer',
      'agent:failed:code-analyzer:AGENT_EXECUTION_FAILED',
      'agent:started:bug-detection',
      'agent:partial:bug-detection',
      'agent:started:security-analysis',
      'agent:complete:security-analysis',
      'review:consolidating',
      'review:partial',
    ]);
    assert.equal(JSON.stringify(result).includes('secret prompt'), false);
    assert.equal(JSON.stringify(result).includes('provider credential'), false);
  });

  await t.test('reports provider timeout and still executes remaining agents', async () => {
    const calls: string[] = [];
    const orchestrator = new ReviewOrchestrator({
      codeAnalyzer: {
        execute: async () => {
          calls.push('code-analyzer');
          return codeExecution({
            status: 'failed',
            failureCode: 'AI_PROVIDER_TIMEOUT',
          });
        },
      },
      bugDetection: {
        execute: async () => {
          calls.push('bug-detection');
          return bugExecution();
        },
      },
      securityAnalysis: {
        execute: async () => {
          calls.push('security-analysis');
          return securityExecution();
        },
      },
    });

    const result = await orchestrator.execute(reviewInput());

    assert.deepEqual(calls, ['code-analyzer', 'bug-detection', 'security-analysis']);
    assert.equal(result.status, 'partial');
    assert.equal(result.agentExecutions[0]?.failureCode, 'AI_PROVIDER_TIMEOUT');
    assert.deepEqual(result.errors, [{
      agentId: 'code-analyzer',
      code: 'AI_PROVIDER_TIMEOUT',
    }]);
  });

  await t.test('rejects invalid agent execution output without aborting later agents', async () => {
    const calls: string[] = [];
    const invalidExecution = {
      ...codeExecution(),
      unexpected: 'untrusted agent output',
    };
    const orchestrator = new ReviewOrchestrator({
      codeAnalyzer: {
        execute: async () => invalidExecution,
      },
      bugDetection: {
        execute: async () => {
          calls.push('bug-detection');
          return bugExecution();
        },
      },
      securityAnalysis: {
        execute: async () => {
          calls.push('security-analysis');
          return securityExecution();
        },
      },
    });

    const result = await orchestrator.execute(reviewInput());

    assert.deepEqual(calls, ['bug-detection', 'security-analysis']);
    assert.equal(result.status, 'partial');
    assert.equal(result.agentExecutions[0]?.failureCode, 'AGENT_EXECUTION_INVALID');
    assert.equal(JSON.stringify(result).includes('untrusted agent output'), false);
  });

  await t.test('treats a successful empty review as complete', async () => {
    const orchestrator = new ReviewOrchestrator({
      codeAnalyzer: { execute: async () => codeExecution() },
      bugDetection: { execute: async () => bugExecution() },
      securityAnalysis: { execute: async () => securityExecution() },
    });
    const result = await orchestrator.execute(reviewInput());

    assert.equal(result.status, 'complete');
    assert.equal(result.findings.length, 0);
    assert.equal(result.findingCounts.consolidated, 0);
    assert.deepEqual(result.errors, []);
  });

  await t.test('retains per-finding rejection diagnostics in the review execution snapshot', async () => {
    const diagnostics: NonNullable<CodeAnalyzerExecution['rejectionDiagnostics']> = {
      reportedCount: 2,
      acceptedCount: 1,
      rejectedCount: 1,
      duplicateCount: 0,
      rejections: [{
        findingIndex: 1,
        stage: 'grounding_validation',
        reason: 'EVIDENCE_NOT_IN_LINE',
        schemaIssues: [],
      }],
    };
    const result = await new ReviewOrchestrator({
      codeAnalyzer: {
        execute: async () => codeExecution({
          status: 'partial',
          findings: [codeFinding()],
          invalidFindingCount: 1,
          rejectionDiagnostics: diagnostics,
        }),
      },
      bugDetection: { execute: async () => bugExecution() },
      securityAnalysis: { execute: async () => securityExecution() },
    }).execute(reviewInput());

    assert.deepEqual(
      result.agentExecutions.find((agent) => agent.agentId === 'code-analyzer')?.rejectionDiagnostics,
      diagnostics,
    );
  });

  await t.test('returns failed when all three agents fail', async () => {
    const orchestrator = new ReviewOrchestrator({
      codeAnalyzer: {
        execute: async () => codeExecution({
          status: 'failed',
          failureCode: 'AI_PROVIDER_TIMEOUT',
        }),
      },
      bugDetection: {
        execute: async () => bugExecution({
          status: 'failed',
          failureCode: 'AI_OUTPUT_INVALID',
        }),
      },
      securityAnalysis: {
        execute: async () => {
          throw new Error('untrusted internal details');
        },
      },
    });

    const result = await orchestrator.execute(reviewInput());

    assert.equal(result.status, 'failed');
    assert.equal(result.findings.length, 0);
    assert.equal(result.errors.length, 3);
    assert.deepEqual(result.partialReasons, ['ALL_AGENTS_FAILED']);
    assert.equal(JSON.stringify(result).includes('untrusted internal details'), false);
  });

  await t.test('keeps incomplete diffs partial even when every agent completes', async () => {
    const orchestrator = new ReviewOrchestrator({
      codeAnalyzer: { execute: async () => codeExecution() },
      bugDetection: { execute: async () => bugExecution() },
      securityAnalysis: { execute: async () => securityExecution() },
    });

    const result = await orchestrator.execute(reviewInput({
      diff: {
        ...reviewInput().diff,
        complete: false,
        rawRetrievalStatus: 'partial',
      },
    }));

    assert.equal(result.status, 'partial');
    assert.deepEqual(result.partialReasons, ['DIFF_INCOMPLETE']);
  });
});
