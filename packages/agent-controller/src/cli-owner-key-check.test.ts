import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { chmod, mkdtemp, open, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import * as cliExports from './cli.js';
import { ownerKeyFile } from './local-owner-key.js';

const cliDist = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const temporary: string[] = [];

afterEach(async () => {
  for (const dir of temporary.splice(0)) {
    await rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
});

function makeKey() {
  const { publicKey } = generateKeyPairSync('ed25519');
  const spki = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  const fingerprint = createHash('sha256').update(Buffer.from(spki, 'base64')).digest('hex');
  return { spki, fingerprint };
}

function runCli(args: string[], stateDir: string, extraEnv: Record<string, string> = {}) {
  return spawnSync(process.execPath, [cliDist, ...args], {
    cwd: stateDir,
    encoding: 'utf8',
    timeout: 15000,
    windowsHide: true,
    env: { ...process.env, AGENT_HOST_LAUNCHER: undefined, AGENT_HOST_STATE_DIR: stateDir, ...extraEnv },
  });
}

describe('CLI entrypoint split and owner-key-check compatibility', () => {
  it('validates the persistent owner key file and rejects missing, foreground-only, mismatched, malformed, and permissive files', async () => {
    const root = await mkdtemp(join(tmpdir(), 'cli-owner-key-check-'));
    temporary.push(root);
    const { spki, fingerprint } = makeKey();
    const keyPath = join(root, ownerKeyFile);

    // Missing persistent file must fail even if AGENT_REMOTE_OWNER_PUBLIC_KEY is set.
    const missingWithEnv = runCli(['owner-key-check', fingerprint], root, {
      AGENT_REMOTE_OWNER_PUBLIC_KEY: spki,
    });
    expect(missingWithEnv.status).toBe(1);
    expect(missingWithEnv.stderr).toContain('Owner key missing, invalid or changed');

    // Valid persistent file succeeds and prints only the fingerprint JSON.
    await writeFile(keyPath, `${spki}\n`, { mode: 0o600 });
    const valid = runCli(['owner-key-check', fingerprint], root);
    expect(valid.status).toBe(0);
    expect(JSON.parse(valid.stdout.trim())).toEqual({ configured: true, fingerprint });

    // Wrong fingerprint and missing/extra arguments are rejected.
    expect(runCli(['owner-key-check', '0'.repeat(64)], root).status).toBe(1);
    expect(runCli(['owner-key-check'], root).status).toBe(1);
    expect(runCli(['owner-key-check', fingerprint, 'extra'], root).status).toBe(1);

    // Unsafe permissions are rejected on both POSIX and Windows NTFS.
    if (process.platform === 'win32') {
      const systemRoot = process.env.SystemRoot || process.env.SYSTEMROOT || 'C:\\Windows';
      const icacls = join(systemRoot, 'System32', 'icacls.exe');
      execFileSync(icacls, [keyPath, '/grant', '*S-1-1-0:(M)'], { stdio: 'pipe', windowsHide: true });
      const permissive = runCli(['owner-key-check', fingerprint], root);
      expect(permissive.status).toBe(1);
      execFileSync(icacls, [keyPath, '/remove', '*S-1-1-0'], { stdio: 'pipe', windowsHide: true });
    } else {
      await chmod(keyPath, 0o666);
      expect(runCli(['owner-key-check', fingerprint], root).status).toBe(1);
      await chmod(keyPath, 0o600);
    }

    // Malformed key content is rejected.
    await writeFile(keyPath, 'not-a-valid-key\n', { mode: 0o600 });
    expect(runCli(['owner-key-check', fingerprint], root).status).toBe(1);
  });

  it('preserves dynamic command dispatch and named exports', async () => {
    const root = await mkdtemp(join(tmpdir(), 'cli-compat-'));
    temporary.push(root);

    const help = runCli(['--help'], root);
    expect(help.status).toBe(0);
    expect(help.stdout).toContain('owner-key-check SHA256');

    for (const symbol of [
      'createControllerDiagnosticLog',
      'authenticateSavedDaemon',
      'acquireStartupLock',
      'withDaemonLifecycleLock',
      'removeOwnedDaemonState',
      'within',
      'daemonDiagnosticLine',
      'uplinkDiagnosticLine',
    ]) {
      expect(typeof (cliExports as Record<string, unknown>)[symbol]).toBe('function');
    }
  });

  it('installs login autostart pointing to dist/cli.js rather than cli-main.js', async () => {
    const root = await mkdtemp(join(tmpdir(), 'cli-autostart-'));
    temporary.push(root);

    const isolatedEnv = {
      HOME: root,
      USERPROFILE: root,
      APPDATA: root,
      LOCALAPPDATA: root,
    };
    const status = runCli(['autostart', 'status'], root, isolatedEnv);
    expect(status.status).toBe(0);
    expect(status.stdout).toContain('Agent Host autostart is');

    if (process.platform === 'win32') {
      const startupFileMatch = status.stdout.match(/startup file: (.+)\./);
      expect(startupFileMatch?.[1]).toBeTruthy();
      const vbsPath = startupFileMatch![1]!;
      expect(resolve(vbsPath).startsWith(resolve(root))).toBe(true);

      const child = spawn(process.execPath, [cliDist, 'autostart', 'enable'], {
        cwd: root,
        windowsHide: true,
        stdio: 'ignore',
        env: {
          ...process.env,
          AGENT_HOST_LAUNCHER: undefined,
          AGENT_HOST_STATE_DIR: root,
          ...isolatedEnv,
          AGENT_HOST_SERVER: 'http://127.0.0.1:1',
          AGENT_HOST_REMOTE_KEY: 'synthetic-key',
          AGENT_HOST_CODEX_AUTO_START: '0',
          AGENT_HOST_OPENCODE_AUTO_START: '0',
          AGENT_HOST_PROVIDERS: 'codex',
        },
      });
      let vbs = '';
      const deadline = Date.now() + 8000;
      try {
        while (Date.now() < deadline) {
          try {
            vbs = await readFile(vbsPath, 'utf8');
            if (vbs.includes('-EncodedCommand')) break;
          } catch { /* wait for VBS write */ }
          await new Promise(done => setTimeout(done, 100));
        }
      } finally {
        if (child.pid) {
          spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
        }
        await new Promise(done => setTimeout(done, 150));
      }
      const encodedMatch = vbs.match(/-EncodedCommand ([A-Za-z0-9+/=]+)/);
      expect(encodedMatch?.[1]).toBeTruthy();
      const decoded = Buffer.from(encodedMatch![1]!, 'base64').toString('utf16le');
      expect(decoded).toContain(resolve(cliDist));
      expect(decoded).not.toContain('cli-main.js');
    }
  });

  it('bounds the daemon log before reporting an initialization failure', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agent-host-startup-log-'));
    temporary.push(root);
    const path = join(root, 'agent-host.log');
    const maxBytes = 5 * 1024 * 1024;
    await writeFile(path, Buffer.alloc(maxBytes + 128, 'x'), { mode: 0o600 });
    const writer = await open(path, 'a', 0o600);
    try {
      const child = spawn(process.execPath, [cliDist, '_serve'], {
        env: { HOME: root, PATH: process.env.PATH, AGENT_HOST_STATE_DIR: root },
        stdio: ['ignore', writer.fd, writer.fd],
        windowsHide: true,
      });
      const code = await new Promise<number | null>((resolveCode, reject) => {
        child.once('error', reject);
        child.once('close', resolveCode);
      });
      expect(code).toBe(1);
      expect((await stat(path)).size).toBeLessThan(maxBytes);
      expect((await stat(`${path}.1`)).size).toBe(maxBytes);
    } finally {
      await writer.close();
    }
  });
});
