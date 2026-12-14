import { describe, expect, it } from 'vitest';
import type { CpuInfo } from 'node:os';
import { isHostStatus } from '@orchardworks/agent-remote-protocol';
import { cpuUsage, createHostStatusReader, linuxMemory, linuxSwap, macMemory, macSwap, type HostStatusSources } from './host-status.js';

const VM_STAT = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                     5176.
Pages active:                                 323009.
Pages inactive:                               321960.
Pages wired down:                             281213.
Pages purgeable:                                1000.
File-backed pages:                            233033.
Anonymous pages:                              412083.
Pages stored in compressor:                  1088698.
Pages occupied by compressor:                 607556.
`;
const MEMINFO = `MemTotal:       16303428 kB
MemFree:          812344 kB
MemAvailable:    9876544 kB
Buffers:          123456 kB
`;
const times = (user: number, idle: number): CpuInfo => ({ model: 'cpu', speed: 1, times: { user, nice: 0, sys: 0, idle, irq: 0 } });

describe('memory', () => {
  it('counts macOS memory as Activity Monitor does: app memory, wired and compressed, not reclaimable cache', () => {
    expect(macMemory(VM_STAT, 25_769_803_776)).toEqual({ total: 25_769_803_776, used: (412083 - 1000 + 281213 + 607556) * 16384 });
  });
  it('counts Linux memory as total minus available', () => {
    expect(linuxMemory(MEMINFO)).toEqual({ total: 16303428 * 1024, used: (16303428 - 9876544) * 1024 });
  });
  it('rejects output it cannot read rather than guessing', () => {
    expect(() => macMemory('nothing useful', 1)).toThrow();
    expect(() => linuxMemory('MemTotal: 10 kB')).toThrow();
  });
});

it('measures CPU usage between two samples across every core', () => {
  expect(cpuUsage([times(100, 900), times(100, 900)], [times(150, 950), times(200, 900)])).toBeCloseTo(150 / 200);
  expect(cpuUsage([times(1, 1)], [times(1, 1)])).toBe(0);
});

function sources(overrides: Partial<HostStatusSources> = {}): HostStatusSources & { waits: number[] } {
  const waits: number[] = [];
  let sample = 0;
  return {
    waits,
    sessions: () => [{ state: 'running' }, { state: 'running' }, { state: 'waiting' }, { state: 'idle' }],
    paths: async () => [{ path: '/Users/xian', kind: 'home' as const }, { path: '/Users/xian/projects', kind: 'workspace' as const },
      { path: '/Volumes/Projects', kind: 'workspace' as const }, { path: '/missing', kind: 'workspace' as const }],
    platform: 'darwin',
    cpus: () => { sample += 1; return [times(100 * sample, 900 * sample), times(100 * sample, 900 * sample)]; },
    totalmem: () => 25_769_803_776,
    freemem: () => 0,
    run: async (command: string) => { if (command !== 'vm_stat') throw new Error('unexpected command'); return VM_STAT; },
    readFile: async () => { throw new Error('not on Linux'); },
    stat: async (path: string) => { if (path === '/missing') throw new Error('ENOENT'); return { dev: path.startsWith('/Volumes') ? 2 : 1 }; },
    statfs: async (path: string) => path.startsWith('/Volumes') ? { blocks: 1000, bsize: 4096, bavail: 600 } : { blocks: 500, bsize: 4096, bavail: 20 },
    now: () => 1_000, uptime: () => 7_200, startedAt: 400,
    wait: async (ms: number) => { waits.push(ms); },
    ...overrides,
  };
}

describe('Host status reader', () => {
  it('counts a session whose background work runs after its turn as running on this machine', async () => {
    const status = await createHostStatusReader(sources({ sessions: () => [{ state: 'background' }, { state: 'running' }, { state: 'idle' }] })).read();
    expect(status.sessions).toEqual({ running: 2, waiting: 0, idle: 1, failed: 0 });
  });

  it('reports open sessions by state, CPU, memory and each volume once', async () => {
    const input = sources();
    const status = await createHostStatusReader(input).read();
    expect(status).toEqual({
      sampledAt: 1_000, uptime: 7_200, controllerStartedAt: 400,
      sessions: { running: 2, waiting: 1, idle: 1, failed: 0 },
      cpu: { cores: 2, usage: 0.1 },
      memory: macMemory(VM_STAT, 25_769_803_776),
      disks: [{ kind: 'home', path: '/Users/xian', total: 500 * 4096, used: 480 * 4096 }, { kind: 'workspace', path: '/Volumes/Projects', total: 1000 * 4096, used: 400 * 4096 }],
    });
    expect(isHostStatus(status)).toBe(true);
    expect(input.waits).toHaveLength(1);
  });

  it('lists the processes the Controller runs with the status, and leaves them out when they cannot be read', async () => {
    const processes = [{ kind: 'controller' as const, label: 'controller', cpu: 0.1, memory: 5 }];
    const status = await createHostStatusReader(sources({ processes: async () => processes })).read();
    expect(status.processes).toEqual(processes);
    expect(isHostStatus(status)).toBe(true);
    expect((await createHostStatusReader(sources({ processes: async () => undefined })).read()).processes).toBeUndefined();
    expect((await createHostStatusReader(sources({ processes: async () => { throw new Error('ps'); } })).read()).processes).toBeUndefined();
  });

  it('reports how long the machine has been up and when the Controller started, and leaves both out when they are not known', async () => {
    const status = await createHostStatusReader(sources({ uptime: () => 93_784.6, startedAt: 900 })).read();
    expect(status).toMatchObject({ uptime: 93_784, controllerStartedAt: 900 });
    expect(isHostStatus(status)).toBe(true);
    const bare = await createHostStatusReader(sources({ uptime: () => { throw new Error('unavailable'); } })).read();
    expect(bare).not.toHaveProperty('uptime');
  });
  it('measures CPU since the previous read when it is recent, without waiting again', async () => {
    let clock = 1_000;
    const input = sources({ now: () => clock });
    const reader = createHostStatusReader(input);
    await reader.read();
    clock += 5_000;
    await reader.read();
    expect(input.waits).toHaveLength(1);
  });

  it('leaves out a figure it cannot read and keeps the rest', async () => {
    const status = await createHostStatusReader(sources({ run: async () => { throw new Error('vm_stat missing'); }, paths: async () => { throw new Error('no workspaces'); } })).read();
    expect(status.memory).toBeUndefined();
    expect(status.disks).toBeUndefined();
    expect(status.cpu?.cores).toBe(2);
    expect(status.sessions.running).toBe(2);
  });

  it('reads Linux memory from /proc/meminfo and other systems from total and free memory', async () => {
    expect((await createHostStatusReader(sources({ platform: 'linux', readFile: async () => MEMINFO })).read()).memory).toEqual(linuxMemory(MEMINFO));
    expect((await createHostStatusReader(sources({ platform: 'win32', totalmem: () => 100, freemem: () => 30 })).read()).memory).toEqual({ total: 100, used: 70 });
  });
});

describe('the background sample', () => {
  const SWAP = 'total = 2048.00M  used = 512.50M  free = 1535.50M  (encrypted)';
  it('reads swap on macOS and Linux and nothing it cannot', () => {
    expect(macSwap(SWAP)).toEqual({ total: 2048 * 1024 ** 2, used: Math.round(512.5 * 1024 ** 2) });
    expect(macSwap('total = 0.00M  used = 0.00M  free = 0.00M')).toBeUndefined();
    expect(linuxSwap(`${MEMINFO}SwapTotal:       2097152 kB\nSwapFree:        1048576 kB\n`)).toEqual({ total: 2097152 * 1024, used: 1048576 * 1024 });
    expect(linuxSwap(`${MEMINFO}SwapTotal:             0 kB\nSwapFree:              0 kB\n`)).toBeUndefined();
  });
  it('measures CPU over its own window, so page reads do not shorten it, and reports memory, swap and load', async () => {
    const commands: string[] = [];
    const input = sources({ run: async (command: string) => { commands.push(command); return command === 'vm_stat' ? VM_STAT : SWAP; }, loadavg: () => [1.234, 2, 3] });
    const reader = createHostStatusReader(input);
    await reader.read();
    commands.length = 0;
    const sample = await reader.sample();
    expect(sample).toMatchObject({ at: 1_000, memory: macMemory(VM_STAT, 25_769_803_776), swap: { total: 2048 * 1024 ** 2 }, loadAverage: [1.23, 2, 3] });
    expect(sample.cpu).toBeCloseTo(0.1);
    expect(commands.sort()).toEqual(['sysctl', 'vm_stat']);
  });
  it('reads Linux memory and swap from one file and omits load on Windows', async () => {
    let reads = 0;
    const linux = await createHostStatusReader(sources({ platform: 'linux', readFile: async () => { reads += 1; return `${MEMINFO}SwapTotal: 1024 kB\nSwapFree: 512 kB\n`; } })).sample();
    expect(reads).toBe(1);
    expect(linux.swap).toEqual({ total: 1024 * 1024, used: 512 * 1024 });
    const windows = await createHostStatusReader(sources({ platform: 'win32', freemem: () => 1_000_000_000 })).sample();
    expect(windows.loadAverage).toBeUndefined();
    expect(windows.memory?.used).toBe(25_769_803_776 - 1_000_000_000);
  });
  it('leaves out what a failing source cannot give', async () => {
    const sample = await createHostStatusReader(sources({ run: async () => { throw new Error('no tools'); }, loadavg: () => { throw new Error('no load'); } })).sample();
    expect(sample.memory).toBeUndefined();
    expect(sample.swap).toBeUndefined();
    expect(sample.loadAverage).toBeUndefined();
  });
});

describe('a machine reading given in place of the platform', () => {
  it('reports the given memory in the status and the background sample, with no swap, and reads no platform memory', async () => {
    const platformReads: string[] = [];
    const reader = createHostStatusReader(sources({ platform: 'darwin', memory: async () => ({ total: 1_000, used: 250 }),
      run: async command => { platformReads.push(command); throw new Error(`${command} is not read`); },
      readFile: async path => { platformReads.push(path); throw new Error(`${path} is not read`); } }));
    expect((await reader.read()).memory).toEqual({ total: 1_000, used: 250 });
    const sample = await reader.sample();
    expect(sample.memory).toEqual({ total: 1_000, used: 250 });
    expect(sample.swap).toBeUndefined();
    expect(platformReads.filter(read => /vm_stat|sysctl|meminfo/.test(read))).toEqual([]);
  });
});
