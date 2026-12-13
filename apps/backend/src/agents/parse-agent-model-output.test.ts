import assert from 'node:assert/strict';
import test from 'node:test';
import { parseAgentModelOutput } from './parse-agent-model-output';

test('parseAgentModelOutput classifies safe recovery failures and preserves isolated entries', async (t) => {
  await t.test('classifies a finding whose JSON cannot be isolated', () => {
    const result = parseAgentModelOutput(
      '{"findings":[{"title":"first"},{"title":"second"},{"title":"unfinished"',
    );

    assert.deepEqual(result.entries, [
      { index: 0, value: { title: 'first' } },
      { index: 1, value: { title: 'second' } },
    ]);
    assert.deepEqual(result.invalidIndexes, [2]);
    assert.deepEqual(result.parseFailures, [{
      index: 2,
      classification: 'ENTRY_ISOLATION_FAILURE',
    }]);
  });

  await t.test('classifies an isolated entry with invalid JSON and keeps later valid entries', () => {
    const result = parseAgentModelOutput(
      '{"findings":[{"title":"first"},{"title":},{"title":"third"}]}',
    );

    assert.deepEqual(result.entries, [
      { index: 0, value: { title: 'first' } },
      { index: 2, value: { title: 'third' } },
    ]);
    assert.deepEqual(result.invalidIndexes, [1]);
    assert.deepEqual(result.parseFailures, [{
      index: 1,
      classification: 'INVALID_ENTRY_JSON',
    }]);
  });

  await t.test('classifies malformed trailing response after recoverable findings', () => {
    const result = parseAgentModelOutput(
      '{"findings":[{"title":"first"},{"title":"second"}]} unexpected',
    );

    assert.deepEqual(result.entries, [
      { index: 0, value: { title: 'first' } },
      { index: 1, value: { title: 'second' } },
    ]);
    assert.deepEqual(result.invalidIndexes, [2]);
    assert.deepEqual(result.parseFailures, [{
      index: 2,
      classification: 'MALFORMED_TRAILING_RESPONSE',
    }]);
  });

  await t.test('classifies malformed top-level JSON structure without exposing its contents', () => {
    const result = parseAgentModelOutput(
      '{"findings":[{"title":"first"}],"extra":"private payload"}',
    );

    assert.deepEqual(result.parseFailures, [{
      index: 1,
      classification: 'MALFORMED_TRAILING_RESPONSE',
    }]);
  });
});
