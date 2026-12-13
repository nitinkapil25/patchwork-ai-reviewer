export const agentOutputParseFailureClassifications = [
  'ENTRY_ISOLATION_FAILURE',
  'INVALID_ENTRY_JSON',
  'MALFORMED_TRAILING_RESPONSE',
] as const;

export type AgentOutputParseFailureClassification =
  typeof agentOutputParseFailureClassifications[number];

export interface ParsedAgentModelOutput {
  entries: Array<{ index: number; value: unknown }>;
  invalidIndexes: number[];
  parseFailures: Array<{
    index: number;
    classification: AgentOutputParseFailureClassification;
  }>;
  malformed: boolean;
  hasFindingsArray: boolean;
}

export function parseAgentModelOutput(content: string): ParsedAgentModelOutput {
  const text = unwrapJsonFence(content);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return recoverFindingsArray(text);
  }

  if (!isRecord(parsed) || !Array.isArray(parsed.findings)) {
    return {
      entries: [],
      invalidIndexes: [],
      parseFailures: [],
      malformed: true,
      hasFindingsArray: false,
    };
  }

  const entries = parsed.findings.map((value, index) => ({ index, value }));
  const malformed = Object.keys(parsed).some((key) => key !== 'findings');
  const output: ParsedAgentModelOutput = {
    entries,
    invalidIndexes: [],
    parseFailures: [],
    malformed,
    hasFindingsArray: true,
  };
  return classifyMalformedAgentModelOutput(output);
}

function unwrapJsonFence(content: string): string {
  const trimmed = content.trim();
  const match = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return match?.[1]?.trim() ?? trimmed;
}

function recoverFindingsArray(text: string): ParsedAgentModelOutput {
  const arrayStart = findTopLevelFindingsArray(text);
  if (arrayStart === -1) {
    return {
      entries: [],
      invalidIndexes: [],
      parseFailures: [],
      malformed: true,
      hasFindingsArray: false,
    };
  }

  const entries: ParsedAgentModelOutput['entries'] = [];
  const invalidIndexes: number[] = [];
  const parseFailures: ParsedAgentModelOutput['parseFailures'] = [];
  let cursor = arrayStart + 1;
  const malformed = true;
  let index = 0;
  let closed = false;
  let isolationFailed = false;

  while (cursor < text.length) {
    cursor = skipWhitespace(text, cursor);
    if (text[cursor] === ']') {
      closed = true;
      cursor += 1;
      break;
    }
    if (text[cursor] === ',') {
      invalidIndexes.push(index);
      parseFailures.push({ index, classification: 'ENTRY_ISOLATION_FAILURE' });
      index += 1;
      cursor += 1;
      continue;
    }

    const valueStart = cursor;
    const valueEnd = scanValueEnd(text, valueStart);
    if (valueEnd === -1) {
      invalidIndexes.push(index);
      parseFailures.push({ index, classification: 'ENTRY_ISOLATION_FAILURE' });
      isolationFailed = true;
      break;
    }

    const valueText = text.slice(valueStart, valueEnd);
    try {
      entries.push({ index, value: JSON.parse(valueText) as unknown });
    } catch {
      invalidIndexes.push(index);
      parseFailures.push({ index, classification: 'INVALID_ENTRY_JSON' });
    }
    index += 1;
    cursor = skipWhitespace(text, valueEnd);

    if (text[cursor] === ',') {
      cursor += 1;
    } else if (text[cursor] === ']') {
      closed = true;
      cursor += 1;
      break;
    } else if (cursor >= text.length) {
      break;
    }
  }

  const suffix = text.slice(cursor).trim();
  if (!isolationFailed && (!closed || (suffix !== '' && suffix !== '}'))) {
    invalidIndexes.push(index);
    parseFailures.push({ index, classification: 'MALFORMED_TRAILING_RESPONSE' });
  }

  return classifyMalformedAgentModelOutput({
    entries,
    invalidIndexes: [...new Set(invalidIndexes)],
    parseFailures,
    malformed,
    hasFindingsArray: true,
  });
}

export function classifyMalformedAgentModelOutput(
  output: ParsedAgentModelOutput,
): ParsedAgentModelOutput {
  if (!output.malformed || output.parseFailures.length > 0) return output;
  return {
    ...output,
    parseFailures: [{
      index: output.entries.length,
      classification: 'MALFORMED_TRAILING_RESPONSE',
    }],
  };
}

function findTopLevelFindingsArray(text: string): number {
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') {
        inString = false;
        if (depth === 1) {
          const keyStart = findStringStart(text, index);
          if (keyStart !== -1 && isFindingsKey(text.slice(keyStart, index + 1))) {
            const arrayStart = findArrayAfterColon(text, index + 1);
            if (arrayStart !== -1) return arrayStart;
          }
        }
      }
      continue;
    }
    if (character === '"') inString = true;
    else if (character === '{') depth += 1;
    else if (character === '}') depth -= 1;
  }
  return -1;
}

function findStringStart(text: string, end: number): number {
  for (let index = end - 1; index >= 0; index -= 1) {
    if (text[index] === '"' && !isEscaped(text, index)) return index;
  }
  return -1;
}

function isEscaped(text: string, index: number): boolean {
  let backslashes = 0;
  for (let cursor = index - 1; cursor >= 0 && text[cursor] === '\\'; cursor -= 1) {
    backslashes += 1;
  }
  return backslashes % 2 === 1;
}

function isFindingsKey(token: string): boolean {
  try {
    return JSON.parse(token) === 'findings';
  } catch {
    return false;
  }
}

function findArrayAfterColon(text: string, start: number): number {
  let cursor = skipWhitespace(text, start);
  if (text[cursor] !== ':') return -1;
  cursor = skipWhitespace(text, cursor + 1);
  return text[cursor] === '[' ? cursor : -1;
}

function scanValueEnd(text: string, start: number): number {
  let objectDepth = 0;
  let arrayDepth = 0;
  let inString = false;
  let escaped = false;
  let started = false;

  for (let index = start; index < text.length; index += 1) {
    const character = text[index]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') inString = false;
      continue;
    }
    if (character === '"') {
      inString = true;
      started = true;
    } else if (character === '{') {
      objectDepth += 1;
      started = true;
    } else if (character === '}') {
      objectDepth -= 1;
      if (objectDepth < 0) return -1;
      if (started && objectDepth === 0 && arrayDepth === 0) return index + 1;
    } else if (character === '[') {
      arrayDepth += 1;
      started = true;
    } else if (character === ']') {
      if (arrayDepth === 0 && objectDepth === 0) {
        return started ? index : -1;
      }
      arrayDepth -= 1;
      if (arrayDepth < 0) return -1;
      if (started && objectDepth === 0 && arrayDepth === 0) return index + 1;
    } else if (character === ',' && objectDepth === 0 && arrayDepth === 0) {
      return index;
    } else if (!/\s/.test(character)) {
      started = true;
    }
  }
  return -1;
}

function skipWhitespace(text: string, start: number): number {
  let cursor = start;
  while (cursor < text.length && /\s/.test(text[cursor]!)) cursor += 1;
  return cursor;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
