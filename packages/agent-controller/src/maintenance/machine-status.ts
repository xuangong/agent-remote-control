import type { MachineHistory, MachineResident, MachineStatus } from '@orchardworks/agent-remote-protocol';
import { linuxMemory, macMemory } from '../host-status.js';
import type { DerivedSample } from './machine-sampler.js';
import type { Supervisor } from './types.js';

/**
 * Machine status: what a person at the keyboard would look at when a Mac is slow, read in one call.
 *
 * Contract. `readMachineStatus(ports, { watch })` returns the public `MachineStatus`: the machine's CPU now (share of all cores) and memory in use, load, cpu count, swap where the platform
 * says it, the free space of the home and state volumes, uptime, the Controller's pid, resident memory and version, and the rows: the Controller, then each session process it tracks
 * summed with what runs under it, largest memory first, then `others`, the remainder with no name, command, user or pid. CPU and memory come from the sampler (`machine-sampler.ts`), so rows plus
 * `others` add up to the meters; with `watch` the status also carries the recent history.
 * - A figure the platform cannot give is left out; a source that fails never fails the status, except that without a single sample there is nothing to report.
 *
 * Ports: platform, clock, os figures, a command runner, a file reader, statfs, the sampler. Mutable state: none.
 */
export interface MachineStatusPorts {
  platform: NodeJS.Platform;
  cpuCount(): number;
  loadavg(): number[];
  uptime(): number;
  run(command: string, args: readonly string[]): Promise<string>;
  readFile(path: string): Promise<string>;
  statfs(path: string): Promise<{ blocks: number | bigint; bsize: number | bigint; bavail: number | bigint }>;
  sample(request: { watch: boolean }): Promise<{ derived: DerivedSample; history?: MachineHistory }>;
  controller: { pid: number; rss(): number; version?: string; startedAt: number; supervisor?: Supervisor['kind'] };
  homeDir: string;
  stateDir: string;
  /** The keep-warm set's figures: how many sessions are ready ahead of the person, of how many the owner allows. */
  warm?(): { enabled: boolean; limit: number; warm: number; starting: number; capped: number; members: number } | undefined;
  /** The native processes the Controller keeps (`MachineResident`). */
  resident?(): Promise<MachineResident | undefined>;
}

const UNITS: Record<string, number> = { K: 1024, M: 1024 ** 2, G: 1024 ** 3, T: 1024 ** 4 };

/** Memory in use as the platform's own tool counts it (Activity Monitor on macOS, what is not available on Linux, total less free elsewhere), against the installed total. */
export async function readMachineMemory(ports: { platform: NodeJS.Platform; totalmem(): number; freemem(): number; run(command: string, args: readonly string[]): Promise<string>; readFile(path: string): Promise<string> }): Promise<{ total: number; used: number }> {
  const total = ports.totalmem();
  const fallback = () => ({ total, used: Math.max(0, total - ports.freemem()) });
  try {
    if (ports.platform === 'darwin') return macMemory(await ports.run('vm_stat', []), total);
    if (ports.platform === 'linux') return linuxMemory(await ports.readFile('/proc/meminfo'));
  } catch { /* Fall back to the figure every platform has. */ }
  return fallback();
}

async function optional<T>(read: () => Promise<T>): Promise<T | undefined> { try { return await read(); } catch { return undefined; } }

function darwinSwap(output: string): { total: number; used: number } | undefined {
  const amount = (name: string) => { const match = new RegExp(`${name} = ([\\d.]+)([KMGT])`).exec(output); return match ? Math.round(Number(match[1]) * UNITS[match[2]!]!) : undefined; };
  const total = amount('total'), used = amount('used');
  return total === undefined || used === undefined ? undefined : { total, used };
}
function linuxSwap(meminfo: string): { total: number; used: number } | undefined {
  const field = (name: string) => { const match = new RegExp(`^${name}:\\s+(\\d+)`, 'm').exec(meminfo); return match ? Number(match[1]) * 1024 : undefined; };
  const total = field('SwapTotal'), free = field('SwapFree');
  return total === undefined || free === undefined ? undefined : { total, used: Math.max(0, total - free) };
}

export async function readMachineStatus(ports: MachineStatusPorts, request: { watch: boolean } = { watch: false }): Promise<MachineStatus> {
  const platform = ports.platform === 'darwin' || ports.platform === 'win32' ? ports.platform : 'linux';
  const { derived, history } = await ports.sample(request);
  const swap = await optional(async () => platform === 'darwin' ? darwinSwap(await ports.run('sysctl', ['vm.swapusage'])) : platform === 'linux' ? linuxSwap(await ports.readFile('/proc/meminfo')) : undefined);
  const disks: MachineStatus['disks'] = [];
  for (const [kind, path] of [['home', ports.homeDir], ['state', ports.stateDir]] as const) {
    const volume = await optional(() => ports.statfs(path));
    if (volume) { const size = Number(volume.bsize); disks.push({ kind, total: Number(volume.blocks) * size, free: Number(volume.bavail) * size }); }
  }
  const load = ports.loadavg();
  const warm = ports.warm?.();
  const resident = ports.resident ? await optional(async () => await ports.resident!()) : undefined;
  const { memory } = derived;
  return {
    sampledAt: derived.at, platform, cpus: Math.max(1, ports.cpuCount()),
    ...(platform === 'win32' || load.length < 3 ? {} : { load: [load[0]!, load[1]!, load[2]!] as [number, number, number] }),
    memory: { total: memory.total, used: memory.used, free: Math.max(0, memory.total - memory.used) },
    cpu: { usage: derived.cpu, basis: derived.basis },
    ...(swap ? { swap } : {}), disks, uptime: Math.max(0, Math.floor(ports.uptime())),
    controller: { ...(ports.controller.version ? { version: ports.controller.version } : {}), pid: ports.controller.pid, rss: ports.controller.rss(), startedAt: ports.controller.startedAt,
      ...(ports.controller.supervisor ? { supervisor: ports.controller.supervisor } : {}) },
    processes: derived.rows.map(({ key: _key, ...row }) => row), more: derived.more, programs: derived.programs, morePrograms: derived.morePrograms, others: derived.others,
    ...(history ? { history } : {}),
    ...(warm ? { warm: { enabled: warm.enabled, limit: warm.limit, warm: warm.warm, starting: warm.starting, capped: warm.capped } } : {}),
    ...(resident ? { resident } : {}),
  };
}
