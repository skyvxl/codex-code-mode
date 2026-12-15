import { Buffer, isUtf8 } from 'node:buffer';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { join } from 'node:path';

const maxBytes = 2 * 1024 * 1024;
const statOptions = { bigint: true };
const openFlags =
  constants.O_RDONLY |
  (constants.O_NOFOLLOW ?? 0) |
  (constants.O_NONBLOCK ?? 0) |
  (constants.O_NOCTTY ?? 0);

const portableName = /^[^<>:"/\\|?*~\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u;
const deviceName = /^(?:aux|clock\$|con|conin\$|conout\$|nul|prn|com[0-9]|lpt[0-9])$/;
const sensitiveName =
  /(?:^|[._ -])(?:secrets?|credentials?|passwords?|passwd|passphrases?|private|sensitive|(?:api[-_. ]?)?keys?|tokens?|service[-_. ]?accounts?|configs?|configuration)(?=$|[._ -])/;
const sensitiveBasename =
  /^(?:env|authorized_keys|known_hosts|id_(?:dsa|ecdsa|ed25519|rsa)|kubeconfig|netrc|npmrc|pypirc|htpasswd|htaccess|shadow|settings(?:[-_. ]local)?)(?:$|[._ -])/;
const keyExtension =
  /\.(?:asc|cer|crt|der|gpg|jks|kdbx|keystore|mobileprovision|ovpn|p8|p12|pem|pfx|pkcs12|ppk|pub|truststore)(?:$|[._ -])/;
const binaryControls = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u;

class SourceError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function checkedSegments(relativePath) {
  if (typeof relativePath !== 'string' || !relativePath.isWellFormed()) {
    throw new SourceError('invalid_path');
  }
  const segments = relativePath.split('/');
  for (const segment of segments) {
    const name = segment.normalize('NFKC').toLowerCase();
    const base = name.split('.')[0].trimEnd();
    if (
      !portableName.test(name) ||
      name !== name.trim() ||
      name.endsWith('.') ||
      deviceName.test(base)
    ) {
      throw new SourceError('invalid_path');
    }
    if (
      name.startsWith('.') ||
      sensitiveName.test(name) ||
      sensitiveBasename.test(name) ||
      keyExtension.test(name)
    ) {
      throw new SourceError('denied');
    }
  }
  return segments;
}

async function snapshotPath(root, segments) {
  const rootInfo = await lstat(root, statOptions);
  if (!rootInfo.isDirectory() || rootInfo.ino === 0n) {
    throw new SourceError('denied');
  }

  const entries = [rootInfo];
  let path = root;
  for (const [index, segment] of segments.entries()) {
    path = join(path, segment);
    const info = await lstat(path, statOptions);
    const last = index === segments.length - 1;
    if (
      info.ino === 0n ||
      info.dev !== rootInfo.dev ||
      (last ? !info.isFile() || info.nlink !== 1n : !info.isDirectory())
    ) {
      throw new SourceError('denied');
    }
    entries.push(info);
  }

  if ((await realpath(path)) !== path) {
    throw new SourceError('denied');
  }
  return { path, entries, file: entries.at(-1) };
}

function sameEntry(a, b) {
  return a.dev === b.dev && a.ino === b.ino && a.birthtimeNs === b.birthtimeNs;
}

function sameFile(a, b) {
  return (
    sameEntry(a, b) &&
    a.size === b.size &&
    a.nlink === b.nlink &&
    a.mtimeNs === b.mtimeNs &&
    a.ctimeNs === b.ctimeNs
  );
}

function checkSnapshot(initial, current, opened) {
  if (!opened.isFile() || opened.nlink !== 1n) {
    throw new SourceError('denied');
  }
  if (opened.size > BigInt(maxBytes)) {
    throw new SourceError('too_large');
  }
  if (
    !sameFile(initial.file, opened) ||
    !sameFile(current.file, opened) ||
    !initial.entries.every((entry, index) => sameEntry(entry, current.entries[index]))
  ) {
    throw new SourceError('unreadable');
  }
}

/**
 * Read a complete UTF-8 file relative to the real working directory. Returns
 * raw text for local processing. Apply the disclosure policy before emitting it.
 * The portable path and descriptor checks narrow races, but Node cannot do
 * an atomic descriptor-relative walk on every platform. Use a trusted workspace.
 * @returns {Promise<{text: string, bytes: number, digest: string}>}
 */
export async function readSource(relativePath) {
  const segments = checkedSegments(relativePath);
  try {
    const root = await realpath(process.cwd());
    const initial = await snapshotPath(root, segments);
    if (initial.file.size > BigInt(maxBytes)) {
      throw new SourceError('too_large');
    }

    const handle = await open(initial.path, openFlags);
    try {
      const opened = await handle.stat(statOptions);
      checkSnapshot(initial, await snapshotPath(root, segments), opened);

      const size = Number(opened.size);
      const buffer = Buffer.alloc(Math.min(size + 1, maxBytes));
      let bytes = 0;
      while (bytes < buffer.length) {
        const { bytesRead } = await handle.read(buffer, bytes, buffer.length - bytes, bytes);
        if (bytesRead === 0) {
          break;
        }
        bytes += bytesRead;
      }

      const current = await snapshotPath(root, segments);
      checkSnapshot(initial, current, await handle.stat(statOptions));
      if (bytes !== size) {
        throw new SourceError('unreadable');
      }

      const data = buffer.subarray(0, bytes);
      if (!isUtf8(data)) {
        throw new SourceError('binary');
      }
      const text = data.toString('utf8');
      if (binaryControls.test(text)) {
        throw new SourceError('binary');
      }
      return { text, bytes, digest: createHash('sha256').update(data).digest('hex') };
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (error instanceof SourceError) {
      throw error;
    }
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') {
      throw new SourceError('missing');
    }
    if (error?.code === 'ELOOP') {
      throw new SourceError('denied');
    }
    if (error?.code === 'ENAMETOOLONG') {
      throw new SourceError('invalid_path');
    }
    throw new SourceError('unreadable');
  }
}

const credentialPatterns = [
  /-----\s*(?:BEGIN|END)\s+[ A-Z]{0,80}(?:PRIVATE|SECRET)[ A-Z]{0,80}-----/i,
  /\bbearer\s+[a-z0-9._~+/-]/i,
  /(?:^|[^\w.-])[\w.-]*(?:authorization|api[-_. ]?key|access[-_. ]?key(?:[-_. ]?id)?|private[-_. ]?key|signing[-_. ]?key|password|passwd|passphrase|credentials?|secrets?|tokens?|connection[-_. ]?string|database[-_. ]?url|cookie)['"\x60]?[ \t]*[:=]/i,
  /(?:^|\s)--(?:api-key|access-key|client-secret|private-key|password|token)(?:\s|=)/i,
  /\b[a-z][a-z0-9+.-]{0,30}:\/\/[^\s/:@]+:[^\s/@]+@/i,
  /\b(?:AKIA[A-Z0-9]{16}|ASIA[A-Z0-9]{16}|AIza[0-9A-Za-z_-]{35}|gh[pousr]_[a-z0-9]{20,}|github_pat_[a-z0-9_]{20,}|glpat-[a-z0-9_-]{12,}|xox[baprs]-[a-z0-9-]{12,}|(?:sk|rk)_(?:live|test)_[a-z0-9]{12,}|sk-(?:(?:proj|svcacct|admin)-)?[a-z0-9_-]{20,}|eyJ[a-z0-9_-]{5,}\.[a-z0-9_-]{6,}\.[a-z0-9_-]{6,})\b/i,
];

/**
 * Replace a recognizable credential-bearing line in full. Scan every complete
 * source line and suppress content for the file if any line is flagged, so
 * multiline values are never disclosed by skipping their opening line.
 */
export function redact(line) {
  const normalized = line.normalize('NFKC').replace(/\p{Cf}/gu, '');
  return credentialPatterns.some((pattern) => pattern.test(normalized)) ? '[REDACTED]' : line;
}
