import { mkdtemp, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, sep } from 'node:path';
import { readSource, redact } from './files.mjs';

const allowed = new Set(['paths', 'find', 'parallel', 'limit', 'maxBytes', 'trace', 'groupBy']);
const cache = new Map();
const size = (value) => Buffer.byteLength(JSON.stringify(value));
const inRange = (v, min, max) => Number.isInteger(v) && min <= v && v <= max;

function parse(input) {
  const request = JSON.parse(input);
  const { paths, find, groupBy, parallel = 3, limit = 3, maxBytes = 8192, trace = false } = request;
  if (
    Object.keys(request).some((k) => !allowed.has(k)) ||
    (groupBy !== undefined &&
      !['service', 'level', 'status', 'code', 'severity', 'component', 'method'].includes(
        groupBy,
      )) ||
    !Array.isArray(paths) ||
    !inRange(paths.length, 1, 128) ||
    paths.some((p) => typeof p !== 'string' || !inRange(p.length, 1, 512)) ||
    new Set(paths).size !== paths.length ||
    typeof find !== 'string' ||
    !inRange(find.length, 1, 128) ||
    !find.isWellFormed() ||
    /[\p{Cc}\p{Zl}\p{Zp}]/u.test(find) ||
    !inRange(parallel, 1, 8) ||
    !inRange(limit, 0, 20) ||
    !inRange(maxBytes, 1024, 65536) ||
    typeof trace !== 'boolean'
  ) {
    throw Error('invalid_query');
  }
  return { paths, find, groupBy, parallel, limit, maxBytes, trace };
}

function select(text, find, limit, groupBy) {
  const pattern = groupBy && new RegExp('(?:^|\\s)' + groupBy + '=([a-zA-Z0-9._-]{1,48})(?=\\s|$)');
  const groups = new Map();
  const excerpts = [];
  let matches = 0;
  let number = 0;
  for (const match of text.matchAll(/[^\r\n]+|(?:\r\n|[\r\n])/g)) {
    const line = match[0];
    if (line[0] === '\r' || line[0] === '\n') {
      number++;
      continue;
    }
    if (redact(line) !== line) return { error: 'sensitive' };
    const position = line.indexOf(find);
    if (position === -1) continue;
    matches++;
    if (pattern) {
      const label = pattern.exec(line)?.[1] ?? null;
      if (groups.size === 64 && !groups.has(label)) return { error: 'too_many_groups' };
      groups.set(label, (groups.get(label) ?? 0) + 1);
      if (excerpts.length < limit) excerpts.push([number + 1, label]);
    } else if (excerpts.length < limit) {
      const start = Math.max(0, position - 60);
      const end = position + find.length + 80;
      const snippet =
        (start ? '…' : '') + line.slice(start, end).toWellFormed() + (line.length > end ? '…' : '');
      excerpts.push([number + 1, snippet]);
    }
  }
  return { matches, excerpts, groups };
}

async function scan(path, { find, limit, groupBy }) {
  const start = performance.now();
  let bytes = 0;
  let cached = false;
  let result;
  try {
    const source = await readSource(path);
    bytes = source.bytes;
    const key = JSON.stringify([source.digest, find, limit, groupBy]);
    cached = cache.has(key);
    if (!cached) {
      const selected = select(source.text, find, limit, groupBy);
      if (cache.size >= 128) cache.delete(cache.keys().next().value);
      cache.set(key, selected);
    }
    result = cache.get(key);
  } catch (e) {
    if (
      !['denied', 'binary', 'missing', 'invalid_path', 'unreadable', 'too_large'].includes(e.code)
    )
      throw e;
    result = { error: e.code };
  }
  return { result, bytes, cached, ms: Math.round(performance.now() - start) };
}

async function tracePath() {
  const base = await realpath(tmpdir());
  const rel = relative(await realpath(process.cwd()), base);
  if (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)) throw Error('unsafe_temp');
  if (size(base) > 450) throw Error('trace_path_too_long');
  return join(await mkdtemp(join(base, 'codex-code-mode-')), 'trace.json');
}

function render(stats, rows, { maxBytes, groupBy, limit }, trace) {
  const report = { stats, files: [], trace };
  stats.omittedFiles = rows.length;
  const matches = rows.filter((row) => !row.result.error);
  let groups = [];
  if (groupBy) {
    const totals = new Map();
    for (const { result } of rows) {
      for (const [label, count] of result.groups ?? []) {
        totals.set(label, (totals.get(label) ?? 0) + count);
      }
    }
    groups = [...totals].sort((a, b) => b[1] - a[1]);
    report.groups = [];
    stats.omittedGroups = groups.length;
  }

  const reservedStats = {
    ...stats,
    scanMs: Number.MAX_SAFE_INTEGER,
    cacheHits: stats.inputs,
    returnedBytes: 65536,
  };
  let remaining = maxBytes - size({ ...report, stats: reservedStats }) - 1;
  function fit(list, item) {
    const cost = size(item) + Number(list.length > 0);
    if (cost > remaining) return false;
    list.push(item);
    remaining -= cost;
    return true;
  }
  for (const row of rows) {
    if (!row.result.error) continue;
    if (!fit(report.files, { index: row.index, error: row.result.error })) break;
    stats.omittedFiles--;
  }
  const summaries = [];
  if (report.files.length === stats.failed) {
    for (let i = 0; i < Math.max(groups.length, matches.length); i++) {
      if (i < groups.length) {
        if (!fit(report.groups, groups[i])) break;
        stats.omittedGroups--;
      }
      if (i < matches.length) {
        const { index, result } = matches[i];
        const item = { index, matches: result.matches, excerpts: [] };
        if (!fit(report.files, item)) break;
        stats.omittedFiles--;
        summaries.push({ output: item.excerpts, available: result.excerpts });
      }
    }
  }
  for (let round = 0; round < limit && remaining > 0; round++) {
    for (const { output, available } of summaries) {
      if (output.length === round && round < available.length) fit(output, available[round]);
    }
  }
  let bytes;
  while ((bytes = size(report) + 1) !== stats.returnedBytes) stats.returnedBytes = bytes;
  return JSON.stringify(report);
}

async function run(query) {
  const started = performance.now();
  const rows = [];
  let next = 0;
  let active = 0;
  let peak = 0;
  async function worker() {
    while (next < query.paths.length) {
      const index = next++;
      peak = Math.max(peak, ++active);
      rows[index] = { index, ...(await scan(query.paths[index], query)) };
      active--;
    }
  }
  await Promise.all(Array.from({ length: Math.min(query.parallel, query.paths.length) }, worker));
  const stats = {
    inputs: rows.length,
    failed: 0,
    matches: 0,
    processedBytes: 0,
    cacheHits: 0,
    peak,
    scanMs: Math.round(performance.now() - started),
  };
  for (const row of rows) {
    if (row.result.error) stats.failed++;
    stats.processedBytes += row.bytes;
    stats.cacheHits += Number(row.cached);
    stats.matches += row.result.matches ?? 0;
  }
  const visible = rows.filter((r) => r.result.error || r.result.matches);
  if (!query.trace) return render(stats, visible, query);
  try {
    const path = await tracePath();
    const output = render(stats, visible, query, path);
    const operations = rows.map(({ index, result, bytes, ms, cached }) => ({
      index,
      bytes,
      ms,
      cached,
      error: result.error,
      matches: result.matches,
    }));
    await writeFile(
      path,
      JSON.stringify({ at: new Date().toISOString(), stats, operations }) + '\n',
      { flag: 'wx', mode: 0o600 },
    );
    return output;
  } catch {
    return render(stats, visible, query, 'unavailable');
  }
}

async function* lines() {
  let pending = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) {
    const parts = chunk.split('\n');
    parts[0] = pending + parts[0];
    pending = parts.pop();
    for (const line of parts) if (line.trim()) yield line;
    if (Buffer.byteLength(pending) > 65536) {
      yield pending;
      return;
    }
  }
  if (pending.trim()) yield pending;
}

let received = false;
for await (const line of lines()) {
  received = true;
  let query;
  try {
    if (Buffer.byteLength(line) > 65536) throw Error('too_large');
    query = parse(line);
    console.log(await run(query));
  } catch {
    process.exitCode = 1;
    console.log(JSON.stringify({ error: query ? 'scan_failed' : 'invalid_query' }));
  }
}
if (!received) {
  process.exitCode = 1;
  console.log('{"error":"missing_query"}');
}
