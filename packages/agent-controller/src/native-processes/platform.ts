import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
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

export function machineNativeProcesses(marker: LaunchMarker, diagnostic?: (line: string) => void): NonNullable<AgentHostRuntimeOptions['nativeProcesses']> {
  return {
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
