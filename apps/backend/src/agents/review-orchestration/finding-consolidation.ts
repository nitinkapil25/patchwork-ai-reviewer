import type {
  ConsolidatedReviewFinding,
  ReviewAgentFinding,
} from './review-orchestration-schema';

const DESCRIPTION_SIMILARITY_THRESHOLD = 0.8;

export interface FindingConsolidationResult {
  findings: ConsolidatedReviewFinding[];
  duplicateFindingCount: number;
}

export function consolidateFindings(
  findings: readonly ReviewAgentFinding[],
): FindingConsolidationResult {
  const groups: ReviewAgentFinding[][] = [];

  for (const finding of findings) {
    const matchingGroup = groups.find((group) =>
      !group.some((source) => source.agentId === finding.agentId)
      && group.every((source) => areEquivalentFindings(source, finding)));

    if (matchingGroup) {
      matchingGroup.push(finding);
    } else {
      groups.push([finding]);
    }
  }

  const consolidated = groups.map((sourceFindings) => {
    const reportedBy = [...new Set(sourceFindings.map((finding) => finding.agentId))];
    return {
      representative: sourceFindings[0]!,
      sourceFindings,
      reportedBy,
      duplicateCount: sourceFindings.length - 1,
    };
  });

  return {
    findings: consolidated,
    duplicateFindingCount: consolidated.reduce((total, finding) => total + finding.duplicateCount, 0),
  };
}

function areEquivalentFindings(
  left: ReviewAgentFinding,
  right: ReviewAgentFinding,
): boolean {
  if (left.agentId === right.agentId
    || left.filePath !== right.filePath
    || left.lineNumber !== right.lineNumber
    || left.side !== right.side
    || left.category !== right.category
    || normalizeText(left.title) !== normalizeText(right.title)
    || descriptionSimilarity(left.description, right.description) < DESCRIPTION_SIMILARITY_THRESHOLD) {
    return false;
  }

  const leftImpact = 'securityImpact' in left ? normalizeText(left.securityImpact) : null;
  const rightImpact = 'securityImpact' in right ? normalizeText(right.securityImpact) : null;
  return leftImpact === rightImpact;
}

function normalizeText(value: string): string {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function descriptionSimilarity(left: string, right: string): number {
  const leftTokens = new Set(normalizeText(left).split(/\s+/).filter(Boolean));
  const rightTokens = new Set(normalizeText(right).split(/\s+/).filter(Boolean));
  if (leftTokens.size === 0 || rightTokens.size === 0) return 0;

  let intersectionSize = 0;
  for (const token of leftTokens) {
    if (rightTokens.has(token)) intersectionSize += 1;
  }
  const unionSize = leftTokens.size + rightTokens.size - intersectionSize;
  return intersectionSize / unionSize;
}
