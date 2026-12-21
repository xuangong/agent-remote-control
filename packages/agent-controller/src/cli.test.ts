import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { acquireStartupLock, authenticateSavedDaemon, createControllerDiagnosticLog, daemonDiagnosticLine, removeOwnedDaemonState, uplinkDiagnosticLine, withDaemonLifecycleLock, within } from './cli.js';

const temporary: string[] = [];
afterEach(async () => { await Promise.all(temporary.splice(0).map((path) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }))); });

describe('Agent Host daemon lifecycle', () => {
  it('adds to a dropped connection\'s line the stall of the event loop, the load, the free memory and how long it had lasted', () => {
    const record = JSON.parse(uplinkDiagnosticLine({ event: 'disconnected', uplinkGeneration: 1, connectionId: 4, registered: true, reason: 'socket_closed', connectionMs: 61_000,
      drop: { eventLoopLagMs: 8400, loadAverage: [182.4, 163.9, 120.2], freeMemoryRatio: 0.05, previousConnectionMs: 61_000 } }));
    expect(record).toMatchObject({ event: 'uplink_disconnected', connectionMs: 61_000, eventLoopLagMs: 8400, loadAverage: [182.4, 163.9, 120.2], freeMemoryRatio: 0.05 });
    expect(JSON.parse(uplinkDiagnosticLine({ event: 'connecting', uplinkGeneration: 1, connectionId: 5, registered: false, registrationTimeoutMs: 30_000 }))).toMatchObject({ registrationTimeoutMs: 30_000 });
  });
  it('formats timestamped uplink diagnostics as one JSON line using only safe fields', () => {
    const before = Date.now();
    const line = uplinkDiagnosticLine({ event: 'disconnected', uplinkGeneration: 2, connectionId: 3, registered: true,
      reason: 'heartbeat_timeout', closeCode: 1006, heartbeatTimeoutMs: 40000, lastHeartbeatAgeMs: 40005,
      peerReason: 'heartbeat_timeout',
      message: 'remote-key\nmanagement-token', payload: { credential: 'remote-key' }, url: 'wss://user:secret@example.test',
    } as Parameters<typeof uplinkDiagnosticLine>[0]);
    expect(line.endsWith('\n')).toBe(true);
    expect(line.trim().split('\n')).toHaveLength(1);
    const record = JSON.parse(line);
    expect(record).toEqual({ timestamp: expect.any(String), pid: process.pid, event: 'uplink_disconnected',
      uplinkGeneration: 2, connectionId: 3, registered: true, reason: 'heartbeat_timeout', closeCode: 1006,
      peerReason: 'heartbeat_timeout', heartbeatTimeoutMs: 40000, lastHeartbeatAgeMs: 40005 });
    expect(record.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(Date.parse(record.timestamp)).toBeGreaterThanOrEqual(before);
    expect(Date.parse(record.timestamp)).toBeLessThanOrEqual(Date.now());
  });

  it('does not remove another daemon generation state during shutdown', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agent-host-owner-')); temporary.push(root);
    const path = join(root, 'daemon.json');
    await writeFile(path, JSON.stringify({ pid: 222, token: 'replacement' }));
    await removeOwnedDaemonState(path, { pid: 111, token: 'original' });
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ pid: 222, token: 'replacement' });
    await removeOwnedDaemonState(path, { pid: 222, token: 'original' });
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ pid: 222, token: 'replacement' });
    await removeOwnedDaemonState(path, { pid: 222, token: 'replacement' });
    await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' });
  });
  it('excludes concurrent lifecycle mutations and releases ownership after failure', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agent-host-lifecycle-')); temporary.push(root);
    let release!: () => void, entered!: () => void;
    const acquired = new Promise<void>(resolve => { entered = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    const first = withDaemonLifecycleLock(root, async () => { entered(); await gate; });
    await acquired;
    try {
      await expect(withDaemonLifecycleLock(root, () => writeFile(join(root, 'unexpected'), 'conflict'))).rejects.toThrow(/lifecycle command owns/);
      await expect(readFile(join(root, 'unexpected'))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally { release(); await first; }
    await expect(withDaemonLifecycleLock(root, async () => { throw new Error('operation failed'); })).rejects.toThrow('operation failed');
    await withDaemonLifecycleLock(root, () => writeFile(join(root, 'completed'), 'ok'));
    expect(await readFile(join(root, 'completed'), 'utf8')).toBe('ok');
  });
  it('preserves stale and active locks until explicit manual recovery', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agent-host-lock-')); temporary.push(root);
    const stale = join(root, 'stale'); await mkdir(stale);
    await writeFile(join(stale, 'owner.json'), JSON.stringify({ pid: 2_147_483_647 }));
    const recoverers = [acquireStartupLock(stale), acquireStartupLock(stale)];
    await Promise.all(recoverers.map((operation) => expect(operation).rejects.toThrow(/remove this private stale lock/i)));
    expect(JSON.parse(await readFile(join(stale, 'owner.json'), 'utf8')).pid).toBe(2_147_483_647);
    const active = join(root, 'active'); await mkdir(active);
    await writeFile(join(active, 'owner.json'), JSON.stringify({ pid: process.pid }));
    await expect(acquireStartupLock(active)).rejects.toThrow(/remove this private stale lock/i);
  });

  it('requires authenticated local management before trusting a live saved PID', async () => {
    const state = { pid: process.pid, token: 'saved', socket: '/unused', startedAt: new Date().toISOString() };
    await expect(authenticateSavedDaemon(state, async () => { throw new Error('wrong daemon'); })).resolves.toBe(false);
    await expect(authenticateSavedDaemon(state, async () => ({ running: true }))).resolves.toBe(true);
  });

  it('returns at the shutdown deadline when cleanup is blocked', async () => {
    const started = Date.now();
    await within(new Promise<void>(() => undefined), 25);
    expect(Date.now() - started).toBeLessThan(200);
  });

  it('removes pairing and management credentials from retained native diagnostics', () => {
    expect(daemonDiagnosticLine('native failed key-pair token-local', ['key-pair', 'token-local']))
      .toBe('native failed [redacted] [redacted]\n');
  });

  it('redacts a complete credential before applying the diagnostic line byte limit', () => {
    const secret = 'credential-that-crosses-the-limit';
    const line = daemonDiagnosticLine(`prefix:${secret}:${'tail'.repeat(12)}`, [secret], 24);
    expect(Buffer.byteLength(line)).toBeLessThanOrEqual(24);
    expect(line).toContain('[redacted]');
    expect(line).not.toContain('credential');
    expect(line.endsWith('\n')).toBe(true);
  });

});

it('persists foreground diagnostics privately without losing redaction', async () => {
  const root = await mkdtemp(join(tmpdir(), 'foreground-diagnostics-')); temporary.push(root);
  const systemRoot = process.env.SystemRoot || process.env.SYSTEMROOT || 'C:\\Windows';
  const icacls = join(systemRoot, 'System32', 'icacls.exe');
  if (process.platform === 'win32') {
    execFileSync(icacls, [root, '/grant', '*S-1-1-0:(OI)(CI)(R)'], { stdio: 'pipe', windowsHide: true });
  }
  const path = join(root, 'agent-host.log');
  if (process.platform === 'win32') {
    await writeFile(path, '', { mode: 0o600 });
    execFileSync(icacls, [path, '/grant', '*S-1-1-0:(R)'], { stdio: 'pipe', windowsHide: true });
  }
  const log = createControllerDiagnosticLog(false, path);
  try {
    log.write('foreground event credential-secret', ['credential-secret']);
    expect(JSON.parse((await readFile(path, 'utf8')).trim())).toEqual({ source: 'controller', timestamp: expect.any(String), message: 'foreground event [redacted]' });
    if (process.platform === 'win32') {
      const sddlFile = join(root, 'agent-host.log.sddl');
      execFileSync(icacls, [path, '/save', sddlFile], { stdio: 'pipe', windowsHide: true });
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
    } else {
      expect((await stat(path)).mode & 0o777).toBe(0o600);
    }
  } finally { log.dispose(); }
});

it('preserves the occurrence timestamp of structured Controller records', async () => {
  const root = await mkdtemp(join(tmpdir(), 'controller-diagnostics-')); temporary.push(root);
  const path = join(root, 'agent-host.log');
  const log = createControllerDiagnosticLog(false, path);
  try {
    log.write(JSON.stringify({ event: 'uplink_registered', timestamp: '2026-09-20T00:00:00.000Z' }));
    expect(JSON.parse((await readFile(path, 'utf8')).trim())).toEqual({ source: 'controller', timestamp: '2026-09-20T00:00:00.000Z', event: 'uplink_registered' });
  } finally { log.dispose(); }
});

it('keeps oversized Controller messages as timestamped JSON records', async () => {
  const root = await mkdtemp(join(tmpdir(), 'controller-large-diagnostics-')); temporary.push(root);
  const path = join(root, 'agent-host.log');
  const log = createControllerDiagnosticLog(false, path);
  const output = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  try {
    log.write('x'.repeat(70_000));
    const contents = await readFile(path, 'utf8');
    expect(Buffer.byteLength(contents)).toBeLessThanOrEqual(64 * 1024);
    expect(JSON.parse(contents)).toMatchObject({ source: 'controller', timestamp: expect.any(String) });
  } finally { log.dispose(); output.mockRestore(); }
});
