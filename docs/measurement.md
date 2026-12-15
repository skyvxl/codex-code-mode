# Measuring the effect

## Search output size

Run `node tools/measure.mjs` from the repository root. The test uses twelve synthetic files of one thousand lines each. It counts FAILED lines by service and selects one example per file. The check requires exactly 320 lines for api, 160 for worker and 12 correct examples. An error, omitted group or omitted file stops the test.

The table shows five local runs on macOS with Node.js 26.15.0.

| Data returned | Median, UTF-8 bytes | Minimum / maximum |
| --- | ---: | ---: |
| Contents of all files | 506,600 | 506,600 / 506,600 |
| Only the 480 matching lines, without filenames | 22,100 | 22,100 / 22,100 |
| JSON summary, line numbers, and statistics | 801 | 801 / 801 |
| Repeated JSON in the same process | 801 | 801 / 801 |

JSON size depends on the number of groups and examples and the length of numeric fields. A difference of a few bytes on another machine is possible. Comparison order alternates. The script checks that all files were read, there were no errors and the repeat produced 12 cache hits. The cache skips repeated line processing. The reader still rereads each file.

This compares representations of the same data. An optimized command with its own aggregation can also return a short result. If one already exists, call it directly. For small requests, the skill description, hint and JavaScript can cost more than the output they save.

## Tokens for the complete run

The CLI emits `turn.completed` events with a `usage` object. Use the following POSIX command to summarize a saved `codex exec --json` stream.

```sh
node tools/usage.mjs < run.jsonl
```

In PowerShell, use `Get-Content run.jsonl | node tools/usage.mjs`. The stream can also be piped directly without a file. The utility does not run a model and prints only counters. Keep raw JSONL private because it can contain commands and sensitive data. Missing, interrupted or failed events produce a nonzero exit code. Missing optional counters are `null`.

1. Choose several representative tasks and record expected answers or tests in advance. Use synthetic or authorized data.
2. Use the same model, reasoning effort, client version, MCP servers, and initial project state. Compare against the best ordinary way to solve the same task.
3. Start new sessions and alternate modes. Record whether the skill was used and which tools were actually called. Repeated calls to a real model consume quota.
4. Compare successful runs with equally complete answers. Track errors and retries separately. Compare median costs and ranges, and calculate price only under the terms of the relevant plan.
5. Inspect input, cached and output tokens separately. Do not add nested counters to their totals. Bytes do not establish subscription usage.

The `verify-codex.mjs` harness simulates provider responses. Its synthetic counters are unsuitable for this assessment.
