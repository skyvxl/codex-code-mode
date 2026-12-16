import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const plugin = new URL('../plugins/codex-code-mode/', import.meta.url);
const script = fileURLToPath(new URL('skills/codex-code-mode/scripts/query.mjs', plugin));
const query = { paths: ['a.log'], find: 'FAIL' };

async function setup(t) {
  const temp = await mkdtemp(join(tmpdir(), 'code mode test '));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const cwd = join(temp, 'project');
  await mkdir(cwd);
  const options = {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, TMPDIR: temp, TEMP: temp, TMP: temp },
  };
  const write = (name, data) => writeFile(join(cwd, name), data);
  function run(request, exit = 0, target = options) {
    const input = typeof request === 'string' ? request : JSON.stringify(request);
    const result = spawnSync(process.execPath, [script], { ...target, input, timeout: 10000 });
    assert.equal(result.status, exit, result.stderr);
    const parsed = JSON.parse(result.stdout);
    if (!exit) {
      assert.equal(parsed.stats.returnedBytes, Buffer.byteLength(result.stdout));
      assert(parsed.stats.returnedBytes <= (request.maxBytes ?? 8192));
    }
    return parsed;
  }
  return { temp, cwd, run, write, options };
}

test('line coordinates, partial status, no disk writes and whole-file masking', async (t) => {
  const { cwd, temp, run, write } = await setup(t);
  const sample = 'ok\r\n\r\nFAIL one \u2713 FAIL\rFAIL two\n';
  await write('a.log', sample);
  await write('b.log', 'FAIL private_material\n-----BEGIN PRIVATE KEY-----\n');
  await write('c.log', 'nothing');
  const before = await readdir(cwd);
  const r = run({
    ...query,
    paths: ['a.log', 'b.log', 'c.log', '.env', '../x', 'missing'],
    parallel: 2,
  });
  assert.equal(r.stats.peak, 2);
  assert.equal(r.stats.matches, 2);
  assert.equal(r.stats.failed, 4);
  assert.deepEqual(r.files, [
    { index: 1, error: 'sensitive' },
    { index: 3, error: 'denied' },
    { index: 4, error: 'invalid_path' },
    { index: 5, error: 'missing' },
    {
      index: 0,
      matches: 2,
      excerpts: [
        [3, 'FAIL one \u2713 FAIL'],
        [4, 'FAIL two'],
      ],
    },
  ]);
  assert.deepEqual(await readdir(cwd), before);
  assert.deepEqual(await readdir(temp), ['project']);
});

test('rejects unknown operations, shell commands, oversized input and invalid limits', async (t) => {
  const { run, cwd } = await setup(t);
  for (const extra of [
    { paths: [] },
    { paths: ['a', 'a'] },
    { find: '' },
    { find: 'two\nlines' },
    { parallel: 9 },
    { parallel: 1.5 },
    { maxBytes: 100 },
    { limit: -1 },
    { trace: 'true' },
    { groupBy: 'token' },
    { command: 'echo unexpected' },
    { write: 'bad.log' },
    { paths: Array(129).fill('a') },
  ]) {
    assert.equal(run({ ...query, ...extra }, 1).error, 'invalid_query');
  }
  assert.equal(run(' '.repeat(65537) + JSON.stringify(query), 1).error, 'invalid_query');
  assert.equal(run('', 1).error, 'missing_query');
  assert.deepEqual(await readdir(cwd), []);
});

test('literal matching and complete grouped counts with no source excerpts', async (t) => {
  const { run, write } = await setup(t);
  await write(
    'a.log',
    '[x] service=web no_raw_data\n[x] service=web\n[x] service=api\n[x]\nx service=other\n',
  );
  await write('b.log', '[x] service=web');
  const r = run({ paths: ['a.log', 'b.log'], find: '[x]', groupBy: 'service', limit: 1 });
  assert.equal(r.stats.matches, 5);
  assert.deepEqual(r.groups, [
    ['web', 3],
    ['api', 1],
    [null, 1],
  ]);
  assert.deepEqual(r.files[0].excerpts, [[1, 'web']]);
  assert(!JSON.stringify(r).includes('no_raw_data'));
  await write('b.log', Array.from({ length: 65 }, (_, i) => 'FAIL service=svc' + i).join('\n'));
  assert.equal(
    run({ ...query, paths: ['b.log'], groupBy: 'service' }).files[0].error,
    'too_many_groups',
  );
});

test('one live session invalidates after an equal-size edit, query change or projection change', async (t) => {
  const { write, options } = await setup(t);
  await write('a.log', 'FAIL service=one\n');
  const proc = spawn(process.execPath, [script], { ...options, timeout: 10000 });
  t.after(() => proc.kill());
  const lines = createInterface({ input: proc.stdout })[Symbol.asyncIterator]();
  async function send(input) {
    proc.stdin.write(JSON.stringify(input) + '\n');
    return JSON.parse((await lines.next()).value);
  }
  const first = await send(query);
  assert.equal(first.stats.cacheHits, 0);
  assert.equal((await send(query)).stats.cacheHits, 1);
  await write('a.log', 'FAIL service=two\n');
  const edited = await send(query);
  assert.equal(edited.stats.cacheHits, 0);
  assert.equal(edited.files[0].excerpts[0][1], 'FAIL service=two');
  assert.deepEqual((await send({ ...query, groupBy: 'service' })).groups, [['two', 1]]);
  assert.equal((await send({ ...query, find: 'one' })).stats.matches, 0);
  assert.deepEqual((await send({ ...query, limit: 0 })).files[0].excerpts, []);
  proc.stdin.end();
  assert.equal((await once(proc, 'close'))[0], 0);
});

test('bounded multibyte output retains total counts and flags omissions', async (t) => {
  const { write, run } = await setup(t);
  const paths = Array.from({ length: 40 }, (_, i) => 'file' + i);
  await Promise.all(
    paths.map((path, i) =>
      write(path, ('FAIL service=source' + i + ' ' + '\u2605'.repeat(90) + '\n').repeat(20)),
    ),
  );
  const request = { ...query, paths, maxBytes: 1024, limit: 20, parallel: 4 };
  const r = run(request);
  assert.equal(r.stats.peak, 4);
  assert.equal(r.stats.matches, 800);
  assert(r.stats.omittedFiles > 0);
  assert.equal(r.files.length + r.stats.omittedFiles, 40);
  const grouped = run({ ...request, groupBy: 'service' });
  assert.equal(grouped.stats.omittedGroups + grouped.groups.length, 40);
});

test('larger byte budgets retain file summaries before adding excerpts', async (t) => {
  const { write, run } = await setup(t);
  const paths = Array.from({ length: 128 }, (_, i) => 'sample-' + i + '.log');
  await Promise.all(
    paths.map((path, i) =>
      write(path, ('FAIL ' + i + ' ' + '\u2605'.repeat(90) + '\n').repeat(30)),
    ),
  );
  let previous = [];
  for (const maxBytes of [1024, 4096, 8192, 16384, 65536]) {
    const request = { ...query, paths, maxBytes, limit: 20 };
    const { files, stats } = run(request);
    const indexes = files.map((file) => file.index);
    assert.equal(stats.failed, 0);
    assert.equal(stats.matches, 3840);
    assert.equal(files.length + stats.omittedFiles, paths.length);
    assert.deepEqual(indexes.slice(0, previous.length), previous);
    assert.deepEqual(indexes, run({ ...request, limit: 0 }).files.map((file) => file.index));
    if (maxBytes >= 8192) assert.equal(files.length, 128);
    previous = indexes;
  }
});

test('each file gets a first example before any file gets a second', async (t) => {
  const { write, run } = await setup(t);
  const paths = ['a.log', 'b.log', 'c.log', 'd.log'];
  await Promise.all(paths.map((path) => write(path, ('FAIL ' + 'x'.repeat(80) + '\n').repeat(20))));
  const { files } = run({ ...query, paths, maxBytes: 1024, limit: 20 });
  assert.equal(files.length, 4);
  const counts = files.map((file) => file.excerpts.length);
  assert(Math.min(...counts) >= 1);
  assert(Math.max(...counts) - Math.min(...counts) <= 1);
  for (const { excerpts } of files) {
    assert.deepEqual(
      excerpts.map(([line]) => line),
      Array.from(excerpts, (_, i) => i + 1),
    );
  }
});

test('grouped scans keep errors, group counts and file summaries under tight caps', async (t) => {
  const { write, run } = await setup(t);
  const paths = Array.from({ length: 40 }, (_, i) => 'report-' + i + '.log');
  await Promise.all(
    paths.map((path, i) => write(path, ('FAIL service=svc-' + i + '\n').repeat(10))),
  );
  paths.push('missing.log', '.env');
  let last = [];
  for (const maxBytes of [1024, 1110, 1520, 2048, 3072, 4096, 8192]) {
    const { stats, files, groups } = run({
      ...query,
      paths,
      groupBy: 'service',
      maxBytes,
      limit: 10,
    });
    assert.equal(stats.matches, 400);
    assert.equal(stats.failed, 2);
    assert.deepEqual(files.slice(0, 2), [
      { index: 40, error: 'missing' },
      { index: 41, error: 'denied' },
    ]);
    assert(groups.length > 0 && files.length > 2);
    assert(groups.every(([, count]) => count === 10));
    assert.equal(stats.omittedGroups, 40 - groups.length);
    assert.equal(stats.omittedFiles, paths.length - files.length);
    const indexes = files.map((file) => file.index);
    assert.deepEqual(indexes.slice(0, last.length), last);
    last = indexes;
  }
});

test('traces have no names, search terms or content and never use a temp dir inside cwd', async (t) => {
  const { cwd, run, write, options } = await setup(t);
  const input = 'FAIL synthetic-value';
  await write('a.log', input);
  const r = run({ ...query, trace: true });
  assert.equal(r.stats.processedBytes, Buffer.byteLength(input));
  const trace = await readFile(r.trace, 'utf8');
  assert(!/a\.log|FAIL|synthetic-value/.test(trace));
  assert.deepEqual(JSON.parse(trace).stats, r.stats);
  assert.equal(JSON.parse(trace).operations[0].matches, 1);
  if (process.platform !== 'win32') assert.equal((await stat(r.trace)).mode & 0o777, 0o600);
  const unsafe = { ...options, env: { ...options.env, TMPDIR: cwd, TEMP: cwd, TMP: cwd } };
  assert.equal(run({ ...query, trace: true }, 0, unsafe).trace, 'unavailable');
  assert.deepEqual(await readdir(cwd), ['a.log']);
});

test('startup hint works without project files and can be disabled', async (t) => {
  const { cwd, options } = await setup(t);
  const script = fileURLToPath(new URL('hooks/start.mjs', plugin));
  for (const enabled of ['0', '1']) {
    const { stdout, status } = spawnSync(process.execPath, [script], {
      ...options,
      env: { ...options.env, CODEX_CODE_MODE_HINT: enabled },
      input: '{"prompt":"do-not-echo"}',
    });
    assert.equal(status, 0);
    if (enabled === '0') assert.equal(stdout, '');
    else {
      const hook = JSON.parse(stdout).hookSpecificOutput;
      assert.equal(hook.hookEventName, 'SessionStart');
      assert(!stdout.includes('do-not-echo'));
      assert(hook.additionalContext.length < 320);
    }
  }
  assert.deepEqual(await readdir(cwd), []);
});
