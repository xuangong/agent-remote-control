import { execFile } from 'node:child_process';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { totalmem } from 'node:os';
import { promisify } from 'node:util';
import { linuxSwap, macSwap } from '../host-status.js';
import { readProcessTable } from '../maintenance/process-table.js';
import { linuxMemoryFacts, macMemoryFacts, type MemoryFacts } from '../session-core/resident-budget.js';
import type { AgentHostRuntimeOptions } from '../session-core/types.js';
import { endProcessGroup } from './end-group.js';
import type { LaunchMarker } from './launch-marker.js';
import { readProcessMarkers } from './process-markers.js';

/**
 * The machine behind the native process lifecycle: the process table, the markers, the end of a process group and the memory figures, each read
 * with fixed arguments in the C locale. This is the only file of `native-processes/` that touches the machine; everything else takes it as ports.
 */
const run = promisify(execFile);
const runCommand = async (command: string, args: readonly string[]) => (await run(command, [...args], { timeout: 5_000, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C' } })).stdout;
const read = (path: string) => readFile(path, 'utf8');
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; } };

/** How long a session CLI gets to answer SIGTERM before SIGKILL. */
export const NATIVE_END_GRACE_MS = 3_000;

/**
 * The start time of each running pid, as `ps` gives it (`lstart`, the same column and reading as the process table's `started`); a pid that does not
 * run is absent.
 */
export async function readStartTimes(run: (command: string, args: readonly string[]) => Promise<string>, pids: readonly number[]): Promise<Map<number, number>> {
  const wanted = [...new Set(pids.filter(pid => Number.isSafeInteger(pid) && pid > 1))];
  const started = new Map<number, number>();
  for (let at = 0; at < wanted.length; at += 100) {
    const output = await run('ps', ['-o', 'pid=,lstart=', '-p', wanted.slice(at, at + 100).join(',')]).catch(() => '');
    for (const line of output.split('\n')) {
      const match = /^\s*(\d+)\s+([A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+\d{1,2}\s+\d\d:\d\d:\d\d\s+\d{4})\s*$/.exec(line);
      const time = match ? Date.parse(match[2]!.replace(/\s+/g, ' ')) : NaN;
      if (match && !Number.isNaN(time)) started.set(Number(match[1]), time);
    }
  }
  return started;
}

/** The launch ledger at `path` (`launch-ledger.ts`): read, written whole through a temporary file, and the end of one process, never its group. */
export function machineLaunchLedger(path: string): NonNullable<NonNullable<AgentHostRuntimeOptions['nativeProcesses']>['ledger']> {
  return {
    read: () => readFile(path, 'utf8').catch(() => undefined),
    async write(text) { await mkdir(dirname(path), { recursive: true }); const temporary = `${path}.${process.pid}.tmp`; await writeFile(temporary, text, { mode: 0o600 }); await rename(temporary, path); },
    startTimes: pids => readStartTimes(runCommand, pids),
    // A negative target (the group) is refused, so `endProcessGroup` signals the recorded pid alone.
    endProcess: pid => endProcessGroup({ kill: (target, signal) => { if (target < 0) throw new Error('A recorded CLI is ended alone.'); process.kill(target, signal); }, alive,
      delay: ms => new Promise(resolve => setTimeout(resolve, ms)) }, pid, NATIVE_END_GRACE_MS),
  };
}

export function machineNativeProcesses(marker: LaunchMarker, diagnostic?: (line: string) => void, ledgerPath?: string): NonNullable<AgentHostRuntimeOptions['nativeProcesses']> {
  return {
    ...(ledgerPath ? { ledger: machineLaunchLedger(ledgerPath) } : {}),
    marker, controllerPid: process.pid,
    rows: async () => (await readProcessTable({ platform: process.platform, run: runCommand, readFile: read })).map(row => ({ pid: row.pid, ppid: row.ppid, ...(row.started === undefined ? {} : { started: row.started }) })),
    markers: pids => readProcessMarkers({ platform: process.platform, run: runCommand, readFile: read }, pids),
    end: pid => endProcessGroup({ kill: (target, signal) => { process.kill(target, signal); }, alive, delay: ms => new Promise(resolve => setTimeout(resolve, ms)) }, pid, NATIVE_END_GRACE_MS),
    ...(diagnostic ? { diagnostic } : {}),
  };
}

/**
 * The managed OpenCode server this Controller started or adopted (an update keeps it running, so its work survives): its supervisor and the native server,
 * read at most once a minute, and only while OpenCode is one of the Controller's providers.
 */
export function openCodeServers(inUse: () => boolean, read: () => Promise<{ ownership: string; pid?: number; nativePid?: number } | undefined>): () => Promise<Array<{ pid: number; purpose: string; providerId: string }>> {
  let cached: { at: number; servers: Array<{ pid: number; purpose: string; providerId: string }> } | undefined;
  return async () => {
    if (!inUse()) return [];
    if (cached && Date.now() - cached.at < 60_000) return cached.servers;
    const status = await read().catch(() => undefined);
    const servers = status?.ownership === 'managed' && status.pid ? [{ pid: status.pid, purpose: 'OpenCode server supervisor', providerId: 'opencode' },
      ...(status.nativePid ? [{ pid: status.nativePid, purpose: 'OpenCode server', providerId: 'opencode' }] : [])] : [];
    cached = { at: Date.now(), servers };
    return servers;
  };
}

/** Installed memory, available memory, swap and the compressor, as the platform gives them; Windows gives the installed memory only. */
export async function machineMemoryFacts(): Promise<MemoryFacts> {
  const total = totalmem();
  try {
    if (process.platform === 'darwin') {
      const [vmStat, swap] = await Promise.all([runCommand('vm_stat', []), runCommand('sysctl', ['-n', 'vm.swapusage']).catch(() => '')]);
      const swapFacts = macSwap(swap);
      return { total, ...macMemoryFacts(vmStat, total), ...(swapFacts ? { swap: swapFacts } : {}) };
    }
    if (process.platform === 'linux') {
      const meminfo = await read('/proc/meminfo');
      const swapFacts = linuxSwap(meminfo);
      return { total, ...linuxMemoryFacts(meminfo), ...(swapFacts ? { swap: swapFacts } : {}) };
    }
  } catch { /* The installed memory alone still gives the cap. */ }
  return { total };
}
