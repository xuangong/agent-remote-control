import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDiagnosticLog, restrictWindowsPrivateFile } from './diagnostic-log.js';

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })));
});

async function temporaryLog(): Promise<{ root: string; path: string }> {
  const root = await mkdtemp(join(tmpdir(), 'agent-host-diag-acl-'));
  roots.push(root);
  return { root, path: join(root, 'agent-host.log') };
}

async function expectPrivateFile(filePath: string, scratchDir: string): Promise<void> {
  if (process.platform !== 'win32') {
    expect((await stat(filePath)).mode & 0o777).toBe(0o600);
    return;
  }
  const systemRoot = process.env.SystemRoot || process.env.SYSTEMROOT || 'C:\\Windows';
  const icacls = join(systemRoot, 'System32', 'icacls.exe');
  const sddlFile = join(scratchDir, `${Math.random().toString(36).slice(2)}.sddl`);
  execFileSync(icacls, [filePath, '/save', sddlFile], { stdio: 'pipe', windowsHide: true });
  const sddl = await readFile(sddlFile, 'utf16le');
  const daclLine = sddl.split(/\r?\n/).find(line => line.startsWith('D:')) ?? '';
  expect(daclLine).toMatch(/^D:P/);
  const whoami = execFileSync(join(systemRoot, 'System32', 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true });
  const currentSid = whoami.match(/S-1-[0-9-]+/)?.[0];
  expect(currentSid).toBeTruthy();
  const allowedSids = new Set(['SY', 'BA', currentSid!]);
  const aceMatches = [...daclLine.matchAll(/\(([^)]+)\)/g)].map(match => match[1]!);
  expect(aceMatches.length).toBeGreaterThan(0);
  for (const ace of aceMatches) {
    const parts = ace.split(';');
    expect(parts[0]).toBe('A');
    expect(allowedSids.has(parts[5] ?? '')).toBe(true);
  }
}

describe('diagnostic log private file permissions across lifecycle', () => {
  it('atomically strips pre-existing explicit and inherited read grants across active and rotated logs', async () => {
    const { root, path } = await temporaryLog();
    await writeFile(path, `${'a'.repeat(40)}prior-tail`, { mode: 0o644 });
    await writeFile(`${path}.1`, `${'b'.repeat(40)}old-archive`, { mode: 0o644 });
    if (process.platform === 'win32') {
      const systemRoot = process.env.SystemRoot || process.env.SYSTEMROOT || 'C:\\Windows';
      const icacls = join(systemRoot, 'System32', 'icacls.exe');
      execFileSync(icacls, [root, '/grant', '*S-1-1-0:(OI)(CI)(R)'], { stdio: 'pipe', windowsHide: true });
      execFileSync(icacls, [path, '/grant', '*S-1-1-0:(R)', '/grant', '*S-1-5-32-545:(R)'], { stdio: 'pipe', windowsHide: true });
      execFileSync(icacls, [`${path}.1`, '/grant', '*S-1-1-0:(R)'], { stdio: 'pipe', windowsHide: true });
    }
    const log = createDiagnosticLog({
      path,
      maxBytes: 32,
      archiveCount: 2,
      cleanupIntervalMs: 60_000,
      sink: line => appendFileSync(path, line),
    });
    try {
      await expectPrivateFile(path, root);
      await expectPrivateFile(`${path}.1`, root);
      await expectPrivateFile(`${path}.2`, root);
      log.write('fresh-private-line');
      expect(await readFile(path, 'utf8')).toBe('fresh-private-line\n');
      await expectPrivateFile(path, root);
    } finally {
      log.dispose();
    }
  });

  it('preserves existing protected permissions and historical content when hardening fails inside a permissive parent', async () => {
    const { root, path } = await temporaryLog();
    await writeFile(path, 'historical-protected-entry\n', { mode: 0o600 });
    if (process.platform === 'win32') {
      restrictWindowsPrivateFile(path);
      const systemRoot = process.env.SystemRoot || process.env.SYSTEMROOT || 'C:\\Windows';
      const icacls = join(systemRoot, 'System32', 'icacls.exe');
      execFileSync(icacls, [root, '/grant', '*S-1-1-0:(OI)(CI)(R)'], { stdio: 'pipe', windowsHide: true });
    }
    const written: string[] = [];
    const log = createDiagnosticLog({
      path,
      maxBytes: 64,
      archiveCount: 2,
      cleanupIntervalMs: 60_000,
      sink: line => { written.push(line); appendFileSync(path, line); },
      restrictPrivateFile: () => { throw new Error('simulated acl failure'); },
    });
    try {
      log.write('must-not-write-unprotected');
      expect(written).toEqual([]);
      expect(await readFile(path, 'utf8')).toBe('historical-protected-entry\n');
      await expectPrivateFile(path, root);
    } finally {
      log.dispose();
    }
  });
});
