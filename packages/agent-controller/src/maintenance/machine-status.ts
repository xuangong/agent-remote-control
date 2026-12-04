import type { MachineStatus } from '@orchardworks/agent-remote-protocol';
import { linuxMemory, macMemory } from '../host-status.js';
import type { ProcessRow } from '../host-processes.js';
import type { Supervisor, TrackedProcess } from './types.js';

/**
 * Machine status: what a person at the keyboard would look at when a Mac is slow, read in one call.
 *
 * Contract. `readMachineStatus(ports)` returns the public `MachineStatus`: load, cpu count, memory used and free, swap where the platform says it, the free space of
 * the home and state volumes, uptime, the Controller's pid, resident memory and version, and a list of the Controller and each native process it tracks.
 * - A native process's memory and cpu are summed with what runs under it. The list is largest memory first.
 * - Every other process is only counted and its memory summed (`others`): no name, command, user or pid.
 * - A figure the platform cannot give is left out; a source that fails never fails the status.
 *
 * Ports: platform, clock, os figures, a command runner, a file reader, statfs, the process table, the tracked processes. Mutable state: none.
 */
export interface MachineStatusPorts {
  platform: NodeJS.Platform;
  now(): number;
  cpuCount(): number;
  loadavg(): number[];
  totalmem(): number;
  freemem(): number;
  uptime(): number;
  run(command: string, args: readonly string[]): Promise<string>;
  readFile(path: string): Promise<string>;
  statfs(path: string): Promise<{ blocks: number | bigint; bsize: number | bigint; bavail: number | bigint }>;
  processRows(): Promise<ProcessRow[]>;
  tracked(): Promise<TrackedProcess[]>;
  controller: { pid: number; rss(): number; version?: string; startedAt: number; supervisor?: Supervisor['kind'] };
  homeDir: string;
  stateDir: string;
}

const UNITS: Record<string, number> = { K: 1024, M: 1024 ** 2, G: 1024 ** 3, T: 1024 ** 4 };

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

export async function readMachineStatus(ports: MachineStatusPorts): Promise<MachineStatus> {
  const platform = ports.platform === 'darwin' || ports.platform === 'win32' ? ports.platform : 'linux';
  const total = ports.totalmem();
  const memory = await optional(async () => {
    if (platform === 'darwin') return macMemory(await ports.run('vm_stat', []), total);
    if (platform === 'linux') return linuxMemory(await ports.readFile('/proc/meminfo'));
    return { total, used: Math.max(0, total - ports.freemem()) };
  }) ?? { total, used: Math.max(0, total - ports.freemem()) };
  const swap = await optional(async () => platform === 'darwin' ? darwinSwap(await ports.run('sysctl', ['vm.swapusage'])) : platform === 'linux' ? linuxSwap(await ports.readFile('/proc/meminfo')) : undefined);
  const disks: MachineStatus['disks'] = [];
  for (const [kind, path] of [['home', ports.homeDir], ['state', ports.stateDir]] as const) {
    const volume = await optional(() => ports.statfs(path));
    if (volume) { const size = Number(volume.bsize); disks.push({ kind, total: Number(volume.blocks) * size, free: Number(volume.bavail) * size }); }
  }
  const [rows, tracked] = await Promise.all([optional(() => ports.processRows()).then(value => value ?? []), optional(() => ports.tracked()).then(value => value ?? [])]);
  const children = new Map<number, ProcessRow[]>();
  for (const row of rows) children.set(row.ppid, [...children.get(row.ppid) ?? [], row]);
  const byPid = new Map(rows.map(row => [row.pid, row]));
  const covered = new Set<number>();
  const tree = (pid: number): { rss: number; cpu: number } => {
    const sum = { rss: 0, cpu: 0 }, stack = [pid];
    while (stack.length) {
      const next = stack.pop()!;
      if (covered.has(next)) continue;
      covered.add(next);
      const row = byPid.get(next);
      if (row) { sum.rss += row.memory; sum.cpu += row.cpu; }
      for (const child of children.get(next) ?? []) stack.push(child.pid);
    }
    return sum;
  };
  const selfRow = byPid.get(ports.controller.pid);
  covered.add(ports.controller.pid);
  const processes: MachineStatus['processes'] = ([
    { pid: ports.controller.pid, kind: 'controller' as const, rss: selfRow?.memory ?? ports.controller.rss(), cpu: selfRow?.cpu ?? 0, endable: false },
    ...tracked.filter(item => item.pid !== ports.controller.pid).map(item => {
      const use = tree(item.pid);
      return { pid: item.pid, kind: 'native' as const, providerId: item.providerId, ...(item.title ? { title: item.title.slice(0, 200) } : {}), address: item.address, rss: use.rss, cpu: use.cpu,
        ...(item.ageMs === undefined ? {} : { ageMs: Math.max(0, Math.round(item.ageMs)) }), endable: item.alive };
    }),
  ] satisfies MachineStatus['processes']).sort((a, b) => b.rss - a.rss).slice(0, 24);
  const others = rows.filter(row => !covered.has(row.pid));
  const load = ports.loadavg();
  return {
    sampledAt: ports.now(), platform, cpus: Math.max(1, ports.cpuCount()),
    ...(platform === 'win32' || load.length < 3 ? {} : { load: [load[0]!, load[1]!, load[2]!] as [number, number, number] }),
    memory: { total: memory.total, used: memory.used, free: Math.max(0, memory.total - memory.used) },
    ...(swap ? { swap } : {}), disks, uptime: Math.max(0, Math.floor(ports.uptime())),
    controller: { ...(ports.controller.version ? { version: ports.controller.version } : {}), pid: ports.controller.pid, rss: ports.controller.rss(), startedAt: ports.controller.startedAt,
      ...(ports.controller.supervisor ? { supervisor: ports.controller.supervisor } : {}) },
    processes, others: { count: others.length, rss: others.reduce((sum, row) => sum + row.memory, 0) },
  };
}
