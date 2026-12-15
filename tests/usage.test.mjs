import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const usage = fileURLToPath(new URL('../tools/usage.mjs', import.meta.url));
const start = { type: 'turn.started' };
const done = {
  type: 'turn.completed',
  usage: {
    input_tokens: 110,
    cached_input_tokens: 100,
    output_tokens: 30,
    reasoning_output_tokens: 10,
  },
};
function run(events) {
  return spawnSync(process.execPath, [usage], {
    encoding: 'utf8',
    input: events.map((x) => JSON.stringify(x)).join('\n'),
    timeout: 5000,
  });
}
test('reports independent counters without echoing content or double-counting subsets', () => {
  const result = run([
    start,
    { type: 'item.completed', item: { text: 'unused private text' } },
    done,
    start,
    done,
  ]);
  assert.equal(result.status, 0);
  assert.deepEqual(JSON.parse(result.stdout), {
    turns: 2,
    input_tokens: 220,
    output_tokens: 60,
    cached_input_tokens: 200,
    reasoning_output_tokens: 20,
    cache_write_input_tokens: null,
  });
});
test('failed or incomplete streams provide no totals', () => {
  for (const events of [
    [],
    [start],
    [done],
    [start, { type: 'turn.failed' }],
    [start, { type: 'turn.completed' }],
    [start, done, start],
    [start, done, { type: 'error' }],
  ]) {
    const result = run(events);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
  }
});
