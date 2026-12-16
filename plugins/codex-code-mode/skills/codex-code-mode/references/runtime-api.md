# Local file queries

Run Node.js 22.13+ from the approved project root. Resolve `scripts/query.mjs` relative to `SKILL.md`. Send one UTF-8 JSON object per line on stdin.

```sh
printf '%s\n' \
  '{"paths":["src/a.ts","src/b.ts"],"find":"retry","parallel":2,"limit":2}' \
  '{"paths":["src/a.ts","src/b.ts","src/c.ts"],"find":"retry","parallel":2,"limit":2}' |
  node "/absolute/path/to/skills/codex-code-mode/scripts/query.mjs"
```

In PowerShell 7, pipe single-quoted JSON lines to Node. Never interpolate untrusted input into a shell command. Keep paths and queries non-sensitive.

| Field | Accepted values | Default |
| --- | --- | --- |
| `paths` | 1 to 128 distinct relative paths. Use `/` separators. Up to 512 UTF-16 units each. | Required |
| `find` | Case-sensitive, single-line literal of 1 to 128 UTF-16 units | Required |
| `groupBy` | `service`, `level`, `status`, `code`, `severity`, `component`, or `method` | Omitted |
| `parallel` | 1 to 8 concurrent reads | 3 |
| `limit` | 0 to 20 excerpts per file. Use 0 for counts only. | 3 |
| `maxBytes` | 1024 to 65536 UTF-8 bytes per response, including newline | 8192 |
| `trace` | Boolean. Enable only on request. | false |

Each query accepts up to 65536 UTF-8 bytes. Each file must be at most 2 MiB. Unknown fields are rejected. No glob expansion, shell commands, or network requests.

## Group log entries

```json
{"paths":["a.log","b.log"],"find":"FAILED","groupBy":"service","limit":1}
```

Use only public labels. The reader matches the first whitespace-delimited `key=value` for the selected field. Values accept 1 to 48 ASCII letters, digits, dots, underscores, or hyphens. Missing or unsupported values form a `null` group. More than 64 groups per file triggers `too_many_groups`.

## Interpret the response

- `files[].index` is the zero-based input index. Files without matches are absent. The byte budget covers errors first, then alternates group totals and file summaries. Remaining space goes to excerpts, one per file per round. Each excerpt pairs a one-based line number with text around the first match or the group label.
- `groups` pairs labels with counts. `stats.matches` counts matching lines in successful inputs, even for `limit: 0`. Compare per-file counts with excerpt lengths to detect clipping.
- Check `stats.failed`, `stats.omittedFiles`, and, when grouping, `stats.omittedGroups`. A successful exit can include file errors or partial output. Narrow the query if evidence is missing. Respect denials.
- `processedBytes` includes decoded files withheld by the credential check. `returnedBytes` includes the final newline. `scanMs` covers the queue through the last scan. `peak` counts simultaneous scans.
- Each query rereads and hashes inputs. A cache hit skips line scanning. Up to 128 results stay in memory until exit, keyed by SHA-256, literal, limit, and grouping field. Identical files can share results.
- With tracing enabled, `trace` contains a temporary path or `unavailable`. The trace records totals and per-index timing and status. Remove the trace and its empty directory after use.
- Invalid queries return `invalid_query` and a nonzero exit. File errors include `invalid_path`, `missing`, `denied`, `too_large`, `binary`, `unreadable`, and `sensitive`.
