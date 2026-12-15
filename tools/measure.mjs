import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(
  new URL('../plugins/codex-code-mode/skills/codex-code-mode/scripts/query.mjs', import.meta.url),
);
const dir = await mkdtemp(join(tmpdir(), 'codex-measure-'));
try {
  const paths = Array.from({ length: 12 }, (_, i) => 'app-' + i + '.log');
  for (const [i, path] of paths.entries()) {
    const data = Array.from({ length: 1000 }, (_, j) =>
      [
        j % 25 === 0 ? 'FAILED' : 'OK',
        'service=' + (i % 3 === 0 ? 'worker' : 'api'),
        'request=' + i + '-' + j,
        'route=/cart',
      ].join(' '),
    );
    await writeFile(join(dir, path), data.join('\n') + '\n');
  }
  const query = { paths, find: 'FAILED', groupBy: 'service', limit: 1 };
  const runs = [];
  for (let trial = 0; trial < 5; trial++) {
    const baselines = async () => {
      const raw = (await Promise.all(paths.map((p) => readFile(join(dir, p), 'utf8')))).join('');
      const matchLines = raw.split('\n').filter((line) => line.includes('FAILED'));
      assert.equal(matchLines.length, 480);
      const worker = matchLines.filter((line) => line.includes('service=worker')).length;
      assert.equal(worker, 160);
      assert.equal(matchLines.length - worker, 320);
      return {
        raw: Buffer.byteLength(raw),
        matched: Buffer.byteLength(matchLines.join('\n') + '\n'),
      };
    };
    const scan = () => {
      const p = spawnSync(process.execPath, [cli], {
        cwd: dir,
        input: (JSON.stringify(query) + '\n').repeat(2),
        encoding: 'utf8',
        timeout: 15000,
      });
      assert.equal(p.status, 0, p.stderr);
      const rows = p.stdout.trimEnd().split('\n');
      assert.equal(rows.length, 2);
      return rows.map((line, i) => {
        const { stats, files, groups } = JSON.parse(line);
        assert.equal(stats.failed, 0);
        assert.equal(stats.matches, 480);
        assert.equal(stats.omittedFiles + stats.omittedGroups, 0);
        assert.equal(stats.cacheHits, i * 12);
        assert.deepEqual(groups, [
          ['api', 320],
          ['worker', 160],
        ]);
        assert.equal(files.length, 12);
        for (const [j, file] of files.entries()) {
          assert.deepEqual(file, {
            index: j,
            matches: 40,
            excerpts: [[1, j % 3 === 0 ? 'worker' : 'api']],
          });
        }
        assert.equal(Buffer.byteLength(line + '\n'), stats.returnedBytes);
        return stats;
      });
    };
    const before = trial % 2 ? null : await baselines();
    const [cold, warm] = scan();
    const { raw, matched } = before ?? (await baselines());
    assert.equal(cold.processedBytes, raw);
    assert.equal(warm.processedBytes, raw);
    runs.push({ raw, matched, cold: cold.returnedBytes, warm: warm.returnedBytes });
  }
  assert.deepEqual((await readdir(dir)).sort(), paths.slice().sort());
  const bytes = {};
  for (const name of Object.keys(runs[0])) {
    const values = runs.map((r) => r[name]).sort((a, b) => a - b);
    bytes[name] = { min: values[0], median: values[2], max: values[4] };
  }
  console.log(
    JSON.stringify(
      { trials: runs.length, files: 12, matchedLines: 480, errors: 0, bytes },
      null,
      2,
    ),
  );
} finally {
  await rm(dir, { recursive: true, force: true });
}
