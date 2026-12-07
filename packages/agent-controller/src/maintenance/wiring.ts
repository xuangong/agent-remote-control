import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, open, readFile, rename, statfs, writeFile } from 'node:fs/promises';
import { cpus, freemem, homedir, loadavg, totalmem, uptime } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { createActionHistory } from './action-history.js';
import { buildDiagnosticsBundle } from './diagnostics-bundle.js';
import { createEndProcess } from './end-process.js';
import { createEndProgram } from './end-program.js';
import { createProcessSignaler } from './signal-process.js';
import { createHostMaintenance } from './maintenance.js';
import { createMachineSampler } from './machine-sampler.js';
import { readMachineMemory, readMachineStatus } from './machine-status.js';
import { readProcessTable } from './process-table.js';
import { createRestart } from './restart.js';
import type { Supervisor, TrackedProcess } from './types.js';

/**
 * Host maintenance wiring: the real ports behind the fixed maintenance actions of a Controller, built once from what the command line knows (state directory, service
 * manager, configuration) and what the host runtime knows (the native processes it tracks, how to release a session, admission).
 *
 * Contract. `createHostMaintenanceRuntime(options, host)` returns `{ control, settle }`: `control` is the `/remote/maintenance/*` handler, and `settle` is called once at start to
 * confirm a restart that was accepted before this process began. Nothing here runs a command that anyone supplied: the process table is read by `ps` or PowerShell with fixed
 * arguments, volumes by statfs, and a process is ended only through the provider (`host.end`) for a session the host reports as tracked.
 */
export interface HostMaintenanceOptions {
  stateDir: string;
  version?: string;
  /** When this Controller started, in milliseconds since the epoch. */
  startedAt: number;
  /** The service manager that restarts this Controller; absent in the foreground. */
  supervisor?: Supervisor;
  /** The host's clean shutdown, then the end of the process. */
  exit(): void;
  /** The Controller's configuration as the command line holds it; only an allow-list of it ever leaves. */
  config(): unknown;
  versions(): Record<string, string>;
  /** Writes a line to the Controller log. */
  log(line: string): void;
  /** How long a process gets to answer SIGTERM before SIGKILL. */
  graceMs?: number;
  /** How long the programs of an `end-program` get to answer the polite signal before the forced one. */
  programGraceMs?: number;
}

/** What the host runtime gives the maintenance actions. */
export interface HostMaintenanceAccess {
  hostId(): Promise<string | undefined>;
  tracked(hostId: string | undefined): Promise<TrackedProcess[]>;
  /** Ends the process of the session's runtime through its provider and forgets the runtime, as a forced dispose does; rejects when the process cannot be confirmed gone. */
  end(process: TrackedProcess, graceMs: number): Promise<'exited' | 'terminated' | 'killed'>;
  release(process: TrackedProcess): Promise<void>;
  beginDrain(): boolean;
  cancelDrain(): void;
  providers(): Promise<unknown[]>;
  incidents(): Promise<unknown[]>;
  /** The keep-warm set's figures, when this Controller keeps one. */
  warm?(): { enabled: boolean; limit: number; warm: number; starting: number; capped: number; members: number } | undefined;
  /** The native processes the Controller keeps: resident of cap, by kind, releases by reason. */
  resident?(): Promise<MachineResident | undefined>;
}

type MachineResident = import('@orchardworks/agent-remote-protocol').MachineResident;
const run = promisify(execFile);

/** Writes a file only the owner can read, replacing it whole: a reader sees the old file or the new one. */
async function writePrivate(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const next = `${path}.${process.pid}.tmp`;
  await writeFile(next, text, { mode: 0o600 });
  await rename(next, path);
}
const LOG_TAIL_READ = 2 * 1024 * 1024;

async function readTail(path: string): Promise<string> {
  let file;
  try { file = await open(path, 'r'); } catch { return ''; }
  try {
    const { size } = await file.stat();
    const length = Math.min(size, LOG_TAIL_READ), buffer = Buffer.alloc(length);
    await file.read(buffer, 0, length, size - length);
    const text = buffer.toString('utf8');
    // A tail starts inside a line unless it is the whole file.
    return length < size ? text.slice(text.indexOf('\n') + 1) : text;
  } finally { await file.close(); }
}

export function createHostMaintenanceRuntime(options: HostMaintenanceOptions, host: HostMaintenanceAccess) {
  const { stateDir } = options;
  const history = createActionHistory({
    read: async () => { try { return await readFile(join(stateDir, 'host-actions.json'), 'utf8'); } catch { return undefined; } },
    write: text => writePrivate(join(stateDir, 'host-actions.json'), text),
    now: Date.now, id: () => `act-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`, log: options.log,
  });
  const tracked = async () => host.tracked(await host.hostId());
  // The C locale, so the dates of `ps` read the same on every machine.
  const runCommand = async (command: string, args: readonly string[]) => (await run(command, [...args], { timeout: 5_000, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C' } })).stdout;
  const readTable = () => readProcessTable({ platform: process.platform, run: runCommand, readFile: path => readFile(path, 'utf8') });
  const sampler = createMachineSampler({
    platform: process.platform, now: Date.now, cpuCount: () => cpus().length,
    cpuTotals: () => cpus().reduce((sum, core) => { const all = Object.values(core.times).reduce((total, value) => total + value, 0); return { busy: sum.busy + all - core.times.idle, all: sum.all + all }; }, { busy: 0, all: 0 }),
    memory: () => readMachineMemory({ platform: process.platform, totalmem, freemem, run: runCommand, readFile: path => readFile(path, 'utf8') }),
    processRows: readTable,
    tracked, controllerPid: process.pid, controllerRss: () => process.memoryUsage().rss,
    later: (ms, work) => { const timer = setTimeout(work, ms); timer.unref?.(); return () => clearTimeout(timer); },
    sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
  });
  const status = (request: { watch: boolean } = { watch: false }) => readMachineStatus({
    platform: process.platform, cpuCount: () => cpus().length, loadavg, uptime,
    run: runCommand, readFile: path => readFile(path, 'utf8'), statfs, sample: sampling => sampler.read(sampling),
    controller: { pid: process.pid, rss: () => process.memoryUsage().rss, ...(options.version ? { version: options.version } : {}), startedAt: options.startedAt, ...(options.supervisor ? { supervisor: options.supervisor.kind } : {}) },
    homeDir: homedir(), stateDir, ...(host.warm ? { warm: host.warm } : {}), ...(host.resident ? { resident: host.resident } : {}),
  }, request);
  const record = async (entry: Parameters<typeof history.record>[0]) => (await history.record(entry)).id;
  const ending = createEndProcess({
    tracked,
    end: (process, graceMs) => host.end(process, graceMs),
    // The release runs to its own deadline in the background; the answer waits for it only a few seconds, so a dispose that hangs cannot hold the page.
    release: async process => { const releasing = host.release(process); releasing.catch(() => undefined); await Promise.race([releasing, new Promise<void>(done => setTimeout(done, 5_000).unref?.())]); },
    record: async entry => { await history.record({ action: 'end_process', ...entry }); },
    graceMs: options.graceMs ?? 5_000,
  });
  const endingProgram = createEndProgram({
    platform: process.platform, controllerPid: process.pid, sample: () => sampler.rows(), trackedPids: async () => (await tracked()).map(item => item.pid), table: readTable,
    signal: createProcessSignaler({ platform: process.platform, kill: (pid, signal) => { process.kill(pid, signal); },
      run: async (command, args) => { try { await run(command, [...args], { timeout: 5_000 }); return 0; } catch (error) { return typeof (error as { code?: unknown }).code === 'number' ? (error as { code: number }).code : -1; } } }),
    sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
    record: async entry => { await history.record({ action: 'end_program', ...entry }); },
    graceMs: options.programGraceMs ?? 3_000, pollMs: 250, forceWaitMs: 1_500,
  });
  const restarting = createRestart({
    ...(options.supervisor ? { supervisor: options.supervisor } : {}),
    beginDrain: host.beginDrain, cancelDrain: host.cancelDrain, exit: options.exit,
    record: entry => record({ action: 'restart', ...entry }), update: (id, patch) => history.update(id, patch),
    later: (ms, work) => { setTimeout(work, ms).unref?.(); }, startedAt: options.startedAt, delayMs: 300,
  });
  return {
    settle: () => history.settleRestarts(options.version).catch(() => undefined),
    /** Ends the sampling lease loop, if one runs. */
    stop: () => sampler.stop(),
    ...createHostMaintenance({
      status, history: () => history.list(), record, restart: restarting, endProcess: ending, endProgram: endingProgram,
      diagnostics: () => buildDiagnosticsBundle({
        now: Date.now, controllerLog: () => readTail(join(stateDir, 'agent-host.log')), relayLog: () => readTail(join(stateDir, 'relay-diagnostics.log')),
        incidents: host.incidents, status: () => status({ watch: false }), providers: host.providers, config: async () => options.config(), versions: async () => options.versions(),
      }),
    }),
  };
}
