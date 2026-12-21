#!/usr/bin/env node
import { appendFileSync, realpathSync } from 'node:fs';
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boundedDiagnosticLine, createDiagnosticLog, DEFAULT_DIAGNOSTIC_LINE_MAX_BYTES, type DiagnosticLog } from './diagnostic-log.js';
import type { AgentHostUplinkDiagnostic } from './host.js';
import { ownerKeyAtStartup } from './local-owner-key.js';

interface DaemonState { launcherPid?: number; pid: number; token: string; socket: string; startedAt: string; supervisor?: 'launchd' | 'systemd' | 'windows' }
const stateDir = resolve(process.env.AGENT_HOST_STATE_DIR ?? join(homedir(), '.agent-remote-control', 'agent-host'));
const daemonLogFile = join(stateDir, 'agent-host.log');

export function createControllerDiagnosticLog(daemon: boolean, path = daemonLogFile): DiagnosticLog {
  const log = createDiagnosticLog({ path, ...(daemon ? {} : { sink: (line: string) => {
    appendFileSync(path, line, { mode: 0o600 });
    process.stderr.write(line);
  } }) });
  return { ...log, write(line, secrets) {
    let record: Record<string, unknown> = { message: line.trimEnd() };
    try {
      const parsed: unknown = JSON.parse(line);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) record = parsed as Record<string, unknown>;
    } catch { /* Native diagnostic text receives the same source and timestamp envelope. */ }
    const timestamp = record.timestamp ?? record.time;
    const metadata = { source: 'controller',
      timestamp: typeof timestamp === 'string' && Number.isFinite(Date.parse(timestamp)) ? timestamp : new Date().toISOString() };
    let output = JSON.stringify({ ...record, ...metadata });
    if (Buffer.byteLength(output) + 1 > DEFAULT_DIAGNOSTIC_LINE_MAX_BYTES) {
      // Reserve room for JSON escaping so the source and timestamp remain parseable.
      output = JSON.stringify({ ...metadata, message: boundedDiagnosticLine(line, secrets ?? [],
        Math.floor(DEFAULT_DIAGNOSTIC_LINE_MAX_BYTES / 8)).trimEnd(), truncated: true });
    }
    log.write(output, secrets);
  } };
}

function processAlive(pid: number): boolean { try { process.kill(pid, 0); return true; } catch { return false; } }

export async function authenticateSavedDaemon(
  state: DaemonState,
  call?: (state: DaemonState, payload: Record<string, unknown>) => Promise<unknown>,
): Promise<boolean> {
  if (!processAlive(state.pid)) return false;
  if (call) {
    try { await call(state, { action: 'status' }); return true; } catch { return false; }
  }
  const mod = await import('./cli-main.js');
  return mod.authenticateSavedDaemon(state);
}

export async function acquireStartupLock(lock: string): Promise<void> {
  try { await mkdir(lock); }
  catch {
    throw new Error(`Another Agent Host lifecycle command owns ${lock}. If no lifecycle command is running, remove this private stale lock and retry.`);
  }
  await writeFile(join(lock, 'owner.json'), JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }), { mode: 0o600 });
}

export async function withDaemonLifecycleLock(directory: string, operation: () => Promise<void>): Promise<void> {
  await mkdir(directory, { recursive: true, mode: 0o700 }); await chmod(directory, 0o700);
  const lock = join(directory, 'startup.lock');
  await acquireStartupLock(lock);
  try { await operation(); } finally { await rm(lock, { recursive: true, force: true }); }
}

export async function removeOwnedDaemonState(path: string, owner: { pid: number; token: string }): Promise<void> {
  try {
    const saved = JSON.parse(await readFile(path, 'utf8')) as DaemonState;
    if (saved.pid === owner.pid && saved.token === owner.token) await rm(path, { force: true });
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
}

export async function within(operation: Promise<unknown>, timeoutMs: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { await Promise.race([operation, new Promise<void>((resolve) => { timer = setTimeout(resolve, timeoutMs); timer.unref?.(); })]); }
  finally { clearTimeout(timer); }
}

export function daemonDiagnosticLine(line: string, secrets: Iterable<string>, maxBytes?: number): string {
  return boundedDiagnosticLine(line, secrets, maxBytes);
}

export function uplinkDiagnosticLine(diagnostic: AgentHostUplinkDiagnostic): string {
  const { event, uplinkGeneration, connectionId, registered, reason, peerReason, closeCode, httpStatus, errorCode, retryAttempt,
    retryDelayMs, heartbeatTimeoutMs, lastHeartbeatAgeMs, registrationTimeoutMs, connectionMs, drop } = diagnostic;
  return `${JSON.stringify({ timestamp: new Date().toISOString(), pid: process.pid, event: `uplink_${event}`,
    uplinkGeneration, connectionId, registered, reason, peerReason, closeCode, httpStatus, errorCode, retryAttempt,
    retryDelayMs, heartbeatTimeoutMs, lastHeartbeatAgeMs, registrationTimeoutMs, connectionMs, ...(drop ? { eventLoopLagMs: drop.eventLoopLagMs, loadAverage: drop.loadAverage, freeMemoryRatio: drop.freeMemoryRatio } : {}) })}\n`;
}

async function run(): Promise<void> {
  const args = process.argv.slice(2);
  if (args[0] === 'owner-key-check') {
    const anchor = await ownerKeyAtStartup(stateDir);
    if (!anchor.key || !anchor.fingerprint) {
      throw new Error('Owner key missing, invalid or changed. Restore the reviewed public file and restart before updating.');
    }
    if (args.length !== 2 || args[1] !== anchor.fingerprint) {
      throw new Error('Expected the approved owner public key SHA-256 fingerprint.');
    }
    process.stdout.write(JSON.stringify({ configured: true, fingerprint: anchor.fingerprint }) + '\n');
    return;
  }
  const { runCli } = await import('./cli-main.js');
  await runCli();
}

if (process.argv[1] && realpathSync(resolve(process.argv[1])) === fileURLToPath(import.meta.url)) {
  try {
    await run();
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
