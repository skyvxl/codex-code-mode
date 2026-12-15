import { createInterface } from 'node:readline';

const totals = { turns: 0, input_tokens: 0, output_tokens: 0 };
const optional = ['cached_input_tokens', 'cache_write_input_tokens', 'reasoning_output_tokens'];
const absent = new Set();
let pending = 0;
let failed = false;
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue;
  let event;
  try {
    event = JSON.parse(line);
  } catch {
    failed = true;
    continue;
  }
  if (typeof event?.type !== 'string') {
    failed = true;
    continue;
  }
  if (event.type === 'turn.started') pending++;
  if (event.type === 'turn.failed' || event.type === 'error') failed = true;
  if (event.type !== 'turn.completed') continue;
  if (--pending < 0) failed = true;
  totals.turns++;
  for (const field of ['input_tokens', 'output_tokens', ...optional]) {
    const value = event.usage?.[field];
    if (value == null && optional.includes(field)) {
      absent.add(field);
      continue;
    }
    if (!Number.isSafeInteger(value) || value < 0) {
      failed = true;
      continue;
    }
    totals[field] = (totals[field] ?? 0) + value;
  }
}
for (const field of absent) totals[field] = null;
if (failed || !totals.turns || pending !== 0) {
  console.error('Incomplete, invalid or failed Codex JSONL stream. No usage comparison available.');
  process.exitCode = 1;
} else {
  console.log(JSON.stringify(totals));
}
