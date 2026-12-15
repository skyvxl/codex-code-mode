import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { link, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  readSource,
  redact,
} from '../plugins/codex-code-mode/skills/codex-code-mode/scripts/files.mjs';

test('readSource', async (t) => {
  const previousDirectory = process.cwd();
  const fixture = await mkdtemp(join(tmpdir(), 'code-mode-reader-'));
  const workspace = join(fixture, 'workspace');
  t.after(async () => {
    process.chdir(previousDirectory);
    await rm(fixture, { recursive: true, force: true });
  });
  await mkdir(join(workspace, 'src'), { recursive: true });
  process.chdir(workspace);

  await t.test('returns original UTF-8 bytes, text and SHA-256', async () => {
    const text = '\uFEFF\u03A3\r\n';
    await writeFile('src/main.txt', text);
    assert.deepEqual(await readSource('src/main.txt'), {
      text,
      bytes: 7,
      digest: '3a73bc82a13efcd610b5209695d0202276c8b02e53e1bbd55e4724ca133504ac',
    });
    await writeFile('empty.txt', '');
    assert.deepEqual(await readSource('empty.txt'), {
      text: '',
      bytes: 0,
      digest: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    });
  });

  await t.test('rejects ambiguous and nonportable paths', async () => {
    for (const path of [
      '',
      null,
      '.',
      '..',
      './main.txt',
      '../main.txt',
      'src/../main.txt',
      'src//main.txt',
      'src/',
      '/main.txt',
      'C:main.txt',
      'C:\\main.txt',
      'src\\main.txt',
      '\\\\server\\share',
      'src/main.txt:data',
      'src/foo~1.txt',
      'src/CON.txt',
      'COM\u00B9.txt',
      'NUL .txt',
      'lpt9',
      'src/filename.',
      'src/main.txt ',
      'src/\u0000.txt',
      'src/\ud800.txt',
      'src\uFF0Fmain.txt',
    ]) {
      await assert.rejects(readSource(path), { code: 'invalid_path' }, JSON.stringify(path));
    }
  });

  await t.test('denies hidden and sensitive paths without checking existence', async () => {
    for (const path of [
      '.env',
      '.env.local',
      'src/.ENV-PRODUCTION',
      '.git/config',
      '.ssh/id_rsa',
      'private/main.txt',
      'credentials.json',
      'keys/main.txt',
      'id_ed25519',
      'fixture.pem.bak',
      'TLS.PFX',
      'src/secrets.local.json',
      'settings.toml',
      'config/main.yaml',
      'app.config.ts',
      'database-passwords.txt',
    ]) {
      await assert.rejects(readSource(path), { code: 'denied' }, path);
    }
  });

  await t.test('handles missing and nonregular paths', async () => {
    await assert.rejects(readSource('missing.txt'), { code: 'missing' });
    await assert.rejects(readSource('src'), { code: 'denied' });
    await assert.rejects(readSource('src/main.txt/child.txt'), { code: 'denied' });
  });

  await t.test('denies both final and ancestor symlinks', async (t) => {
    const outside = join(fixture, 'outside.txt');
    await writeFile(outside, 'synthetic data outside the workspace');
    try {
      await symlink(outside, 'link.txt', 'file');
      await symlink(fixture, 'linked-dir', 'junction');
      await symlink(join(workspace, 'src'), 'internal-dir', 'junction');
    } catch (error) {
      if (process.platform === 'win32' && ['EACCES', 'EPERM', 'ENOSYS'].includes(error?.code)) {
        t.skip('Windows host does not permit creating symlinks');
        return;
      }
      throw error;
    }
    await assert.rejects(readSource('link.txt'), { code: 'denied' });
    await assert.rejects(readSource('linked-dir/outside.txt'), { code: 'denied' });
    await assert.rejects(readSource('internal-dir/main.txt'), { code: 'denied' });
  });

  await t.test('denies hard-linked files', async () => {
    const outside = join(fixture, 'outside-link-target.txt');
    await writeFile(outside, 'synthetic hard-link target');
    await link(outside, 'hard-link.txt');
    await assert.rejects(readSource('hard-link.txt'), { code: 'denied' });
  });

  await t.test('enforces the complete-file byte cap', async () => {
    const limit = 2 * 1024 * 1024;
    await writeFile('full.txt', Buffer.alloc(limit, 0x61));
    const full = await readSource('full.txt');
    assert.equal(full.bytes, limit);
    assert.equal(full.text.length, limit);
    await writeFile('large.txt', Buffer.alloc(limit + 1, 0x61));
    await assert.rejects(readSource('large.txt'), { code: 'too_large' });
  });

  await t.test('refuses malformed UTF-8 and binary controls', async () => {
    for (const data of [
      Buffer.from([0x61, 0xf0, 0x9f, 0x98]),
      Buffer.from([0xed, 0xa0, 0x80]),
      Buffer.from('embedded\u0000null'),
      Buffer.from('terminal\u001bcontrol'),
    ]) {
      await writeFile('binary.txt', data);
      await assert.rejects(readSource('binary.txt'), { code: 'binary' });
    }
  });
});

test('redact masks credential-bearing lines in full', () => {
  for (const line of [
    'Authorization: Bearer synthetic-value',
    '"Authorization": "Basic c3ludGhldGljOnRlc3Q="',
    'const API_KEY = "fixture-secret";',
    'options.apiKey = "fixture-secret";',
    '    "clientSecret": "fixture-secret",',
    '    "databasePassword": "fixture-secret",',
    'SESSION_TOKEN=fixture-secret',
    '    private_key: |',
    '-----BEGIN OPENSSH PRIVATE KEY-----',
    '-----END PGP PRIVATE KEY BLOCK-----',
    'curl --password fixture-secret',
    'postgres://fixture-user:fixture-pass@localhost/example',
    'use ghp_1234567890abcdefghijk for this fixture',
  ]) {
    assert.equal(redact(line), '[REDACTED]', line);
  }
});

test('redact preserves ordinary lines', () => {
  assert.equal(
    redact('export function readSource(relativePath) {'),
    'export function readSource(relativePath) {',
  );
  assert.equal(redact('  return "Hello";'), '  return "Hello";');
  assert.equal(redact(''), '');
});
