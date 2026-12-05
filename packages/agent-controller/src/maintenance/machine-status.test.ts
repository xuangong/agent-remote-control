import { describe, expect, it } from 'vitest';
import { isMachineStatus } from '@orchardworks/agent-remote-protocol';
import { readMachineMemory, readMachineStatus, type MachineStatusPorts } from './machine-status.js';
import type { DerivedSample } from './machine-sampler.js';

const VM_STAT = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages wired down:                             100000.
Pages purgeable:                                1000.
Anonymous pages:                              400000.
Pages occupied by compressor:                 100000.
`;
const MEMINFO = 'MemTotal:       16000000 kB\nMemAvailable:    1000000 kB\nSwapTotal:       4000000 kB\nSwapFree:        1000000 kB\n';
const GB = 1024 ** 3;

/** A sample whose rows, programs and remainder add up to 12 GB in use and 40% of the machine. */
const derived: DerivedSample = {
  at: 5_000, cpu: 0.4, basis: 'current', memory: { total: 16 * GB, used: 12 * GB },
  rows: [{ key: 'p200', kind: 'native', pid: 200, providerId: 'claude', title: 'Fix the build', address: 'local/claude/abc', ageMs: 60_000, endable: true, rss: 900e6, cpu: 0.05 },
    { key: 'controller', kind: 'controller', pid: 100, endable: false, rss: 300e6, cpu: 0.01 }],
  more: 0, programs: [{ key: 'a3f9c2d10', name: 'Google Chrome', count: 38, relation: 'other', rss: 4 * GB, cpu: 0.2 }], morePrograms: 12,
  others: { rss: 12 * GB - 900e6 - 300e6 - 4 * GB, cpu: 0.14 },
};

function ports(overrides: Partial<MachineStatusPorts> = {}): MachineStatusPorts {
  return {
    platform: 'darwin', cpuCount: () => 10, loadavg: () => [18.2, 12, 7], uptime: () => 864_000,
    run: async () => 'total = 4096.00M  used = 3000.50M  free = 1095.50M  (encrypted)',
    readFile: async () => MEMINFO,
    statfs: async path => ({ blocks: 1000, bsize: 1024 * 1024, bavail: path === '/home' ? 400 : 250 }),
    sample: async request => ({ derived, ...(request.watch ? { history: { intervalMs: 2000, at: [1, 2], cpu: [0.3, null], memory: [1, null], rows: { controller: [0.01, null] } } } : {}) }),
    controller: { pid: 100, rss: () => 310_000_000, version: '0.3.30', startedAt: 1_000, supervisor: 'launchd' },
    homeDir: '/home', stateDir: '/state',
    ...overrides,
  };
}

describe('machine status keep-warm figures', () => {
  it('reports how many sessions the Controller keeps ready of its limit, and leaves them out for a Controller that keeps none', async () => {
    const warm = { enabled: true, limit: 8, warm: 5, starting: 1, capped: 0, members: 7 };
    const status = await readMachineStatus(ports({ warm: () => warm }));
    expect(isMachineStatus(status)).toBe(true);
    expect(status.warm).toEqual({ enabled: true, limit: 8, warm: 5, starting: 1, capped: 0 });
    expect(await readMachineStatus(ports())).not.toHaveProperty('warm');
  });
});

describe('machine status', () => {
  it('reports the machine now, load, cpus, swap, disks, uptime, the Controller and the rows, in the public shape that adds up', async () => {
    const status = await readMachineStatus(ports());
    expect(isMachineStatus(status)).toBe(true);
    expect(status).toMatchObject({ platform: 'darwin', cpus: 10, load: [18.2, 12, 7], uptime: 864_000, cpu: { usage: 0.4, basis: 'current' }, controller: { version: '0.3.30', pid: 100, supervisor: 'launchd' } });
    expect(status.memory).toEqual({ total: 16 * GB, used: 12 * GB, free: 4 * GB });
    expect(status.swap).toEqual({ total: 4096 * 1024 * 1024, used: Math.round(3000.5 * 1024 * 1024) });
    expect(status.disks).toEqual([{ kind: 'home', total: 1000 * 1024 ** 2, free: 400 * 1024 ** 2 }, { kind: 'state', total: 1000 * 1024 ** 2, free: 250 * 1024 ** 2 }]);
    expect(status.processes.map(process => [process.kind, process.pid])).toEqual([['native', 200], ['controller', 100]]);
    expect(status.programs.map(program => program.name)).toEqual(['Google Chrome']);
    expect(status.morePrograms).toBe(12);
  });
  it('carries the history only when the read asked to watch', async () => {
    expect((await readMachineStatus(ports())).history).toBeUndefined();
    const watched = await readMachineStatus(ports(), { watch: true });
    expect(watched.history).toMatchObject({ at: [1, 2], cpu: [0.3, null] });
    expect(isMachineStatus(watched)).toBe(true);
  });
  it('reads Linux swap from /proc/meminfo, and has no load or swap on Windows', async () => {
    const linux = await readMachineStatus(ports({ platform: 'linux' }));
    expect(linux.swap).toEqual({ total: 4_000_000 * 1024, used: 3_000_000 * 1024 });
    const windows = await readMachineStatus(ports({ platform: 'win32', loadavg: () => [0, 0, 0] }));
    expect(windows.load).toBeUndefined();
    expect(windows.swap).toBeUndefined();
  });
  it('leaves out what the machine cannot read instead of failing the whole status', async () => {
    const status = await readMachineStatus(ports({ run: async () => { throw new Error('no sysctl'); }, statfs: async () => { throw new Error('gone'); } }));
    expect(isMachineStatus(status)).toBe(true);
    expect(status.swap).toBeUndefined();
    expect(status.disks).toEqual([]);
  });
});

describe('memory in use', () => {
  const base = { totalmem: () => 16 * GB, freemem: () => 1 * GB, run: async () => VM_STAT, readFile: async () => MEMINFO };
  it('is what each platform\'s own tool counts: Activity Monitor\'s figure on macOS, what is not available on Linux, total less free elsewhere', async () => {
    expect((await readMachineMemory({ ...base, platform: 'darwin' })).used).toBe((400000 - 1000 + 100000 + 100000) * 16384);
    expect((await readMachineMemory({ ...base, platform: 'linux' })).used).toBe((16_000_000 - 1_000_000) * 1024);
    expect((await readMachineMemory({ ...base, platform: 'win32' })).used).toBe(15 * GB);
  });
  it('falls back to total less free when the tool cannot be read', async () => {
    expect((await readMachineMemory({ ...base, platform: 'darwin', run: async () => { throw new Error('no vm_stat'); } })).used).toBe(15 * GB);
  });
});
