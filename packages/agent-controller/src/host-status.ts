import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { stat, statfs } from 'node:fs/promises';
import { cpus, freemem, homedir, loadavg, totalmem, uptime, type CpuInfo } from 'node:os';
import { promisify } from 'node:util';
import { HOST_STATUS_DISK_LIMIT, type HostDiskKind, type HostStatus, type SessionActivityState } from '@orchardworks/agent-remote-protocol';

type Usage = { total: number; used: number };

function field(text: string, name: string): number {
  const match = new RegExp(`^${name}:\\s+(\\d+)`, 'm').exec(text);
  if (!match) throw new Error(`Missing ${name}.`);
  return Number(match[1]);
}

/** macOS used memory as Activity Monitor counts it: app memory (anonymous minus purgeable), wired and compressed. */
export function macMemory(vmStat: string, total: number): Usage {
  const page = /page size of (\d+) bytes/.exec(vmStat);
  if (!page) throw new Error('Missing page size.');
  const pages = field(vmStat, 'Anonymous pages') - field(vmStat, 'Pages purgeable') + field(vmStat, 'Pages wired down') + field(vmStat, 'Pages occupied by compressor');
  return { total, used: Math.min(total, Math.max(0, pages * Number(page[1]))) };
}

/** Linux used memory: what is not available to new work without swapping. */
export function linuxMemory(meminfo: string): Usage {
  const total = field(meminfo, 'MemTotal') * 1024;
  return { total, used: Math.max(0, total - field(meminfo, 'MemAvailable') * 1024) };
}

/** Linux swap as the kernel counts it, from the text `linuxMemory` reads too. */
export function linuxSwap(meminfo: string): Usage | undefined {
  const total = field(meminfo, 'SwapTotal') * 1024;
  return total > 0 ? { total, used: Math.max(0, total - field(meminfo, 'SwapFree') * 1024) } : undefined;
}

/** macOS swap from `sysctl -n vm.swapusage`: `total = 2048.00M  used = 1024.00M  free = 1024.00M  (encrypted)`. */
export function macSwap(output: string): Usage | undefined {
  const size = (name: string) => { const match = new RegExp(`${name} = ([\\d.]+)([KMGT])`).exec(output); return match ? Number(match[1]) * 1024 ** ('KMGT'.indexOf(match[2]!) + 1) : undefined; };
  const total = size('total'), used = size('used');
  return total && used !== undefined ? { total: Math.round(total), used: Math.round(Math.min(used, total)) } : undefined;
}

/** What one low-rate background reading of the machine holds. */
export interface MachineSample { at: number; cpu?: number; memory?: Usage; swap?: Usage; loadAverage?: number[] }

/** The share of time all cores were busy between two samples. */
export function cpuUsage(previous: readonly CpuInfo[], next: readonly CpuInfo[]): number {
  let busy = 0, all = 0;
  next.forEach((core, index) => {
    const before = previous[index]?.times;
    if (!before) return;
    const elapsed = (Object.keys(core.times) as Array<keyof CpuInfo['times']>).reduce((sum, key) => sum + Math.max(0, core.times[key] - before[key]), 0);
    all += elapsed;
    busy += elapsed - Math.max(0, core.times.idle - before.idle);
  });
  return all > 0 ? Math.min(1, Math.max(0, busy / all)) : 0;
}

export interface HostStatusSources {
  /** The sessions this Controller has open, with the state each shows. */
  sessions(): readonly { state: SessionActivityState }[];
  /** Directories whose volumes matter: the home directory first, then the workspaces. */
  paths(): Promise<readonly { path: string; kind: HostDiskKind }[]>;
  /** What this Controller runs, read with the status; absent when the platform cannot be read. */
  processes?(): Promise<HostStatus['processes']>;
  platform?: NodeJS.Platform;
  cpus?(): CpuInfo[];
  totalmem?(): number;
  freemem?(): number;
  /** The machine's memory in use, read instead of the platform's own reading (`vm_stat`, `/proc/meminfo`); no swap is reported with it. */
  memory?(): Promise<Usage>;
  run?(command: string, args: readonly string[]): Promise<string>;
  readFile?(path: string): Promise<string>;
  stat?(path: string): Promise<{ dev: number | bigint }>;
  statfs?(path: string): Promise<{ blocks: number | bigint; bsize: number | bigint; bavail: number | bigint }>;
  /** Seconds the machine has been up. */
  uptime?(): number;
  loadavg?(): number[];
  /** When this Controller started, in milliseconds since the epoch. */
  startedAt?: number;
  now?(): number;
  wait?(ms: number): Promise<void>;
}

/** A first read waits this long to measure CPU; later reads measure since the previous one while it is recent. */
const CPU_SAMPLE_MS = 250;
const CPU_SAMPLE_MAX_AGE_MS = 60_000;
const run = promisify(execFile);

export function createHostStatusReader(sources: HostStatusSources) {
  const platform = sources.platform ?? process.platform;
  const readCpus = sources.cpus ?? cpus, now = sources.now ?? Date.now;
  const startedAt = sources.startedAt ?? Math.round(now() - process.uptime() * 1000);
  const wait = sources.wait ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)));
  /** Each reader of CPU has its own meter, so a page's 2 s reads do not shorten the window of the 30 s background sample. */
  const cpuMeter = () => {
    let previous: { at: number; cores: CpuInfo[] } | undefined;
    return async (): Promise<HostStatus['cpu']> => {
      if (!previous || now() - previous.at > CPU_SAMPLE_MAX_AGE_MS) {
        previous = { at: now(), cores: readCpus() };
        await wait(CPU_SAMPLE_MS);
      }
      const cores = readCpus();
      const usage = cpuUsage(previous.cores, cores);
      previous = { at: now(), cores };
      return cores.length ? { cores: cores.length, usage } : undefined;
    };
  };
  const cpu = cpuMeter(), backgroundCpu = cpuMeter();
  const readText = sources.readFile ?? ((path: string) => readFile(path, 'utf8'));
  const runCommand = sources.run ?? (async (command: string, args: readonly string[]) => (await run(command, [...args], { timeout: 5_000 })).stdout);
  /** Memory and swap together: Linux reads one file for both; macOS runs the `vm_stat` the live status runs, then one `sysctl` for swap. */
  async function memoryAndSwap(): Promise<{ memory?: Usage; swap?: Usage }> {
    if (sources.memory) return { memory: await sources.memory() };
    if (platform === 'linux') { const text = await readText('/proc/meminfo'), swap = optionalSync(() => linuxSwap(text)); return { memory: linuxMemory(text), ...(swap ? { swap } : {}) }; }
    const memoryStatus = await optional(memory);
    const swap = platform === 'darwin' ? await optional(async () => macSwap(await runCommand('sysctl', ['-n', 'vm.swapusage']))) : undefined;
    return { ...(memoryStatus ? { memory: memoryStatus } : {}), ...(swap ? { swap } : {}) };
  }
  async function memory(): Promise<Usage> {
    if (sources.memory) return sources.memory();
    const total = (sources.totalmem ?? totalmem)();
    if (platform === 'darwin') return macMemory(await runCommand('vm_stat', []), total);
    if (platform === 'linux') return linuxMemory(await readText('/proc/meminfo'));
    return { total, used: Math.max(0, total - (sources.freemem ?? freemem)()) };
  }
  async function disks(): Promise<NonNullable<HostStatus['disks']>> {
    const seen = new Set<string>(), result: NonNullable<HostStatus['disks']> = [];
    for (const { path, kind } of await sources.paths()) {
      if (result.length >= HOST_STATUS_DISK_LIMIT) break;
      try {
        const device = String((await (sources.stat ?? stat)(path)).dev);
        if (seen.has(device)) continue;
        const volume = await (sources.statfs ?? statfs)(path);
        const size = Number(volume.bsize), total = Number(volume.blocks) * size;
        seen.add(device);
        result.push({ kind, path, total, used: Math.max(0, total - Number(volume.bavail) * size) });
      } catch { /* A directory that is gone or unreadable has no volume to report. */ }
    }
    return result;
  }
  const optionalSync = <T>(read: () => T): T | undefined => { try { return read(); } catch { return undefined; } };
  const optional = async <T>(read: () => Promise<T>): Promise<T | undefined> => { try { return await read(); } catch { return undefined; } };

  return {
    /** One background reading: CPU since the previous one, memory, swap and load. Runs the same commands as `read`, plus `sysctl` for swap on macOS. */
    async sample(): Promise<MachineSample> {
      const [cpuStatus, both] = await Promise.all([optional(backgroundCpu), optional(memoryAndSwap)]);
      const load = platform === 'win32' ? undefined : optionalSync(() => (sources.loadavg ?? loadavg)().map(value => Math.round(value * 100) / 100).slice(0, 3));
      return { at: now(), ...(cpuStatus ? { cpu: cpuStatus.usage } : {}), ...(both?.memory ? { memory: both.memory } : {}), ...(both?.swap ? { swap: both.swap } : {}), ...(load?.length === 3 ? { loadAverage: load } : {}) };
    },
    async read(): Promise<HostStatus> {
      const sessions = { running: 0, waiting: 0, idle: 0, failed: 0 };
      // A session whose turn ended while its background work runs still works on this machine.
      for (const session of sources.sessions()) sessions[session.state === 'background' ? 'running' : session.state] += 1;
      const [cpuStatus, memoryStatus, diskStatus, processStatus] = await Promise.all([optional(cpu), optional(memory), optional(disks), optional(async () => sources.processes?.())]);
      const machineUptime = await optional(async () => Math.floor((sources.uptime ?? uptime)()));
      return { sampledAt: now(), ...(machineUptime === undefined ? {} : { uptime: machineUptime }), controllerStartedAt: startedAt, sessions,
        ...(cpuStatus ? { cpu: cpuStatus } : {}), ...(memoryStatus ? { memory: memoryStatus } : {}), ...(diskStatus?.length ? { disks: diskStatus } : {}),
        ...(processStatus?.length ? { processes: processStatus } : {}) };
    },
  };
}

/** The directories a Controller reports volumes for: its user's home directory, then its workspaces. */
export async function hostStatusPaths(workspaces: () => Promise<readonly string[]>): Promise<Array<{ path: string; kind: HostDiskKind }>> {
  let listed: readonly string[] = [];
  try { listed = await workspaces(); } catch { /* The home directory still has a volume to report. */ }
  return [{ path: homedir(), kind: 'home' }, ...listed.map(path => ({ path, kind: 'workspace' as const }))];
}
