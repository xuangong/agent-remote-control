import { describe, expect, it } from 'vitest';
import { isMachineStatus } from '@orchardworks/agent-remote-protocol';
import { readMachineStatus, type MachineStatusPorts } from './machine-status.js';

const VM_STAT = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages wired down:                             100000.
Pages purgeable:                                1000.
Anonymous pages:                              400000.
Pages occupied by compressor:                 100000.
`;
const MEMINFO = 'MemTotal:       16000000 kB\nMemAvailable:    1000000 kB\nSwapTotal:       4000000 kB\nSwapFree:        1000000 kB\n';
const GB = 1024 ** 3;

function ports(overrides: Partial<MachineStatusPorts> = {}): MachineStatusPorts {
  return {
    platform: 'darwin', now: () => 5_000, cpuCount: () => 10, loadavg: () => [18.2, 12, 7], totalmem: () => 16 * GB, freemem: () => 1 * GB, uptime: () => 864_000,
    run: async command => command === 'vm_stat' ? VM_STAT : 'total = 4096.00M  used = 3000.50M  free = 1095.50M  (encrypted)',
    readFile: async () => MEMINFO,
    statfs: async path => ({ blocks: 1000, bsize: 1024 * 1024, bavail: path === '/home' ? 400 : 250 }),
    processRows: async () => [
      { pid: 100, ppid: 1, cpu: 0.1, memory: 300_000_000, command: 'node cli.js' },
      { pid: 200, ppid: 100, cpu: 1.2, memory: 800_000_000, command: 'claude --secret-flag' },
      { pid: 201, ppid: 200, cpu: 0.3, memory: 100_000_000, command: 'mcp-server --token abc' },
      { pid: 300, ppid: 1, cpu: 0.5, memory: 2_000_000_000, command: 'Slack --private' },
      { pid: 301, ppid: 1, cpu: 0.0, memory: 500_000_000, command: 'ssh me@secret-host' },
    ],
    tracked: async () => [{ pid: 200, providerId: 'claude', nativeSessionId: 'abc', address: 'local/claude/abc', title: 'Fix the build', ageMs: 60_000, alive: true }],
    controller: { pid: 100, rss: () => 310_000_000, version: '0.3.30', startedAt: 1_000, supervisor: 'launchd' },
    homeDir: '/home', stateDir: '/state',
    ...overrides,
  };
}

describe('machine status', () => {
  it('reports load, cpus, memory, swap, disks, uptime, the Controller and the processes it started, in the public shape', async () => {
    const status = await readMachineStatus(ports());
    expect(isMachineStatus(status)).toBe(true);
    expect(status).toMatchObject({ platform: 'darwin', cpus: 10, load: [18.2, 12, 7], uptime: 864_000, controller: { version: '0.3.30', pid: 100, rss: 310_000_000, supervisor: 'launchd' } });
    expect(status.memory.total).toBe(16 * GB);
    expect(status.memory.free).toBe(status.memory.total - status.memory.used);
    expect(status.swap).toEqual({ total: 4096 * 1024 * 1024, used: Math.round(3000.5 * 1024 * 1024) });
    expect(status.disks).toEqual([{ kind: 'home', total: 1000 * 1024 ** 2, free: 400 * 1024 ** 2 }, { kind: 'state', total: 1000 * 1024 ** 2, free: 250 * 1024 ** 2 }]);
  });
  it('lists the Controller and each native process it tracks, by memory, a native one summed with what runs under it', async () => {
    const { processes } = await readMachineStatus(ports());
    expect(processes.map(process => [process.kind, process.pid, process.rss, process.endable])).toEqual([['native', 200, 900_000_000, true], ['controller', 100, 300_000_000, false]]);
    expect(processes[0]).toMatchObject({ providerId: 'claude', title: 'Fix the build', address: 'local/claude/abc', cpu: 1.5, ageMs: 60_000 });
  });
  it('says of every other process a count and their memory together, and nothing that names them', async () => {
    const status = await readMachineStatus(ports());
    expect(status.others).toEqual({ count: 2, rss: 2_500_000_000 });
    const text = JSON.stringify(status);
    for (const secret of ['Slack', 'ssh', 'secret-host', '--token', '--secret-flag', 'mcp-server', 'claude --']) expect(text).not.toContain(secret);
  });
  it('reads Linux memory and swap from /proc/meminfo, and has no load on Windows', async () => {
    const linux = await readMachineStatus(ports({ platform: 'linux' }));
    expect(linux.memory).toMatchObject({ total: 16_000_000 * 1024, free: 1_000_000 * 1024 });
    expect(linux.swap).toEqual({ total: 4_000_000 * 1024, used: 3_000_000 * 1024 });
    const windows = await readMachineStatus(ports({ platform: 'win32', loadavg: () => [0, 0, 0] }));
    expect(windows.load).toBeUndefined();
    expect(windows.memory).toMatchObject({ total: 16 * GB, free: 1 * GB });
    expect(windows.swap).toBeUndefined();
  });
  it('leaves out what the machine cannot read instead of failing the whole status', async () => {
    const status = await readMachineStatus(ports({ run: async () => { throw new Error('no vm_stat'); }, statfs: async () => { throw new Error('gone'); }, processRows: async () => { throw new Error('no ps'); }, tracked: async () => { throw new Error('x'); } }));
    expect(isMachineStatus(status)).toBe(true);
    expect(status.swap).toBeUndefined();
    expect(status.disks).toEqual([]);
    expect(status.processes.map(process => process.kind)).toEqual(['controller']);
    expect(status.others).toEqual({ count: 0, rss: 0 });
  });
  it('lists a tracked process without a table row at zero use, so it can still be ended', async () => {
    const status = await readMachineStatus(ports({ processRows: async () => [] }));
    expect(status.processes.find(process => process.pid === 200)).toMatchObject({ rss: 0, cpu: 0, endable: true });
  });
});
