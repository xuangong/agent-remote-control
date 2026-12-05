import { describe, expect, it } from 'vitest';
import type { ProcessRow } from '../host-processes.js';
import { createMachineSampler, deriveSample, type MachineSamplerPorts } from './machine-sampler.js';
import type { TrackedProcess } from './types.js';

const GB = 1024 ** 3;
const row = (pid: number, ppid: number, command: string, memory: number, seconds?: number, cpu = 0): ProcessRow => ({ pid, ppid, cpu, memory, command, ...(seconds === undefined ? {} : { seconds }) });
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const HELPER = '/Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Helper (Renderer).app/Contents/MacOS/Google Chrome Helper (Renderer)';
const session: TrackedProcess = { pid: 200, providerId: 'claude', nativeSessionId: 'abc', address: 'local/claude/abc', title: 'Fix the build', ageMs: 60_000, alive: true };
const context = { platform: 'darwin' as const, cpuCount: 10, controllerPid: 100, controllerRss: 1, tracked: [session] };
const memory = { total: 16 * GB, used: 12 * GB };

/** Two readings of a 10-core Mac two seconds apart: Chrome used 6 core-seconds, the session 1, the Controller 0.2, and the machine was 40% busy. */
const FIRST = { at: 10_000, cpu: { busy: 1000, all: 5000 }, memory, rows: [
  row(100, 1, '/usr/local/bin/node', 300e6, 10), row(200, 100, '/Users/x/.local/bin/claude', 800e6, 20), row(201, 200, '/usr/bin/node', 100e6, 5),
  row(300, 1, CHROME, 2 * GB, 100), row(301, 300, HELPER, 1 * GB, 50), row(302, 300, HELPER, 1 * GB, 50), row(400, 1, '/usr/libexec/WindowServer', 300e6, 9),
  row(150, 100, '/usr/local/bin/node', 200e6, 3), row(500, 1, '/usr/bin/python3', 100e6, 1),
] };
const SECOND = { at: 12_000, cpu: { busy: 1000 + 800, all: 5000 + 2000 }, memory, rows: [
  row(100, 1, '/usr/local/bin/node', 300e6, 10.2), row(200, 100, '/Users/x/.local/bin/claude', 800e6, 20.8), row(201, 200, '/usr/bin/node', 100e6, 5.2),
  row(300, 1, CHROME, 2 * GB, 103), row(301, 300, HELPER, 1 * GB, 52), row(302, 300, HELPER, 1 * GB, 51), row(400, 1, '/usr/libexec/WindowServer', 300e6, 9.4),
  row(150, 100, '/usr/local/bin/node', 200e6, 3.1), row(500, 1, '/usr/bin/python3', 100e6, 1),
  row(901, 100, '/bin/ps', 1e6, 0), row(902, 100, '/usr/bin/vm_stat', 1e6, 0),
] };

const sumRss = (derived: ReturnType<typeof deriveSample>) => [...derived.rows, ...derived.programs].reduce((total, item) => total + item.rss, 0) + derived.others.rss;
const sumCpu = (derived: ReturnType<typeof deriveSample>) => [...derived.rows, ...derived.programs].reduce((total, item) => total + item.cpu, 0) + derived.others.cpu;

describe('what a sample means against the one before it (macOS)', () => {
  const derived = deriveSample(FIRST, SECOND, context);
  it('measures the machine from its own counters and each row from the processor seconds it used in the interval', () => {
    expect(derived.cpu).toBeCloseTo(0.4);
    expect(derived.basis).toBe('current');
    const byKey = Object.fromEntries([...derived.rows, ...derived.programs].map(item => [item.key, item]));
    expect(byKey.p200!.cpu).toBeCloseTo(1.0 / 2 / 10);        // 0.8 + 0.2 seconds of the session tree, over 2 s and 10 cores
    expect(byKey.controller!.cpu).toBeCloseTo(0.2 / 2 / 10);
    const chrome = derived.programs.find(program => program.name === 'Google Chrome')!;
    expect(chrome).toMatchObject({ count: 3, relation: 'other', rss: 4 * GB });
    expect(chrome.cpu).toBeCloseTo(6 / 2 / 10);
  });
  it('lists the Controller, then its session with its title and provider, as rows', () => {
    expect(derived.rows.map(item => [item.kind, item.pid, item.rss])).toEqual([['native', 200, 900e6], ['controller', 100, 300e6]]);
    expect(derived.rows[0]).toMatchObject({ providerId: 'claude', title: 'Fix the build', address: 'local/claude/abc', endable: true });
  });
  it('names the Controller\'s own helpers apart from the other programs, and groups an app\'s processes into one program', () => {
    expect(derived.programs.filter(program => program.relation === 'helper').map(program => [program.name, program.count])).toEqual([['node', 1]]);
    expect(derived.programs.filter(program => program.relation === 'other').map(program => program.name).sort()).toEqual(['Google Chrome', 'WindowServer', 'python3']);
  });
  it('never lists the commands that measure the machine, which are the Controller\'s children while they run', () => {
    expect(JSON.stringify(derived)).not.toMatch(/"name":"(ps|vm_stat)"/);
  });
  it('adds up: the rows, the programs and the remainder are the memory in use and the machine\'s processing', () => {
    expect(sumRss(derived)).toBe(memory.used);
    expect(sumCpu(derived)).toBeCloseTo(derived.cpu, 6);
    expect(derived.others.rss).toBe(memory.used - 900e6 - 300e6 - 200e6 - 4 * GB - 300e6 - 100e6);
  });
  it('carries no argument, user or path: only names, counts and figures', () => {
    expect(JSON.stringify(derived.programs)).not.toMatch(/\/|--|Users/);
  });
});

describe('which programs can be ended', () => {
  const owned = (sample: typeof SECOND) => ({ ...sample, rows: [...sample.rows.map(item => ({ ...item, owner: '501', started: 1000 + item.pid })), row(600, 1, '/Applications/GlobalProtect.app/Contents/MacOS/GlobalProtect', 50e6, 1)].map(item => item.pid === 600 ? { ...item, owner: '501', started: 1600 } : item) });
  const derived = deriveSample(owned(FIRST), owned(SECOND), context);
  const program = (name: string) => derived.programs.find(item => item.name === name)!;
  it('allows a program of the Controller\'s user, and refuses a system one the way end-program does', () => {
    expect(program('Google Chrome').endable).toBe(true);
    expect(program('python3').endable).toBe(true);
    expect(program('WindowServer').endable).toBe(false);
  });
  it('warns for a program that may carry the owner\'s connection', () => {
    expect(program('GlobalProtect')).toMatchObject({ endable: true, warns: 'connection' });
    expect(program('Google Chrome').warns).toBeUndefined();
  });
  it('gives the Controller\'s own helpers no action', () => {
    expect(derived.programs.filter(item => item.relation === 'helper').every(item => item.endable === undefined)).toBe(true);
  });
  it('offers no action for a program whose user it cannot tell', () => {
    expect(deriveSample(FIRST, SECOND, context).programs.filter(item => item.relation === 'other').every(item => item.endable === false)).toBe(true);
  });
  it('keeps the rows of its latest sample for the action to name a group of', async () => {
    const ports: MachineSamplerPorts = { platform: 'darwin', now: () => 20_000, cpuCount: () => 10, cpuTotals: () => FIRST.cpu, memory: async () => memory, processRows: async () => FIRST.rows, tracked: async () => [session],
      controllerPid: 100, controllerRss: () => 1, later: () => () => undefined, sleep: async () => undefined };
    const sampler = createMachineSampler(ports);
    expect(sampler.rows()).toBeUndefined();
    await sampler.read({ watch: false });
    expect(sampler.rows()).toHaveLength(FIRST.rows.length);
    sampler.stop();
  });
});

describe('the same sums on Linux and Windows', () => {
  it('Linux: groups by executable name from /proc time, and the remainder closes the sum', () => {
    const linux = (at: number, shift: number) => ({ at, cpu: { busy: 100 + shift * 3, all: 1000 + shift * 4 }, memory: { total: 8 * GB, used: 5 * GB }, rows: [
      row(10, 1, 'node', 100e6, 4 + shift * 0.1), row(20, 10, 'claude', 500e6, 8 + shift * 0.4), row(30, 1, 'chrome', 1 * GB, 50 + shift * 1.2), row(31, 30, 'chrome', 1 * GB, 20 + shift * 1.2), row(40, 1, 'code', 400e6, 9)] });
    const derived = deriveSample(linux(0, 0), linux(2000, 1), { ...context, platform: 'linux', cpuCount: 4, controllerPid: 10, tracked: [{ ...session, pid: 20 }] });
    expect(derived.cpu).toBeCloseTo(0.75);
    expect(derived.programs.find(program => program.name === 'chrome')).toMatchObject({ count: 2 });
    expect(derived.programs.find(program => program.name === 'chrome')!.cpu).toBeCloseTo(2.4 / 2 / 4);
    expect(sumRss(derived)).toBe(5 * GB);
    expect(sumCpu(derived)).toBeCloseTo(derived.cpu, 6);
  });
  it('Windows: takes the performance counter as the current figure, per core, divided by the core count', () => {
    const at = (time: number) => ({ at: time, cpu: { busy: 0, all: 0 }, memory: { total: 8 * GB, used: 6 * GB }, rows: [
      row(10, 4, 'node.exe', 100e6, undefined, 0.2), row(20, 10, 'claude.exe', 500e6, undefined, 1.2), row(30, 4, 'chrome.exe', 2 * GB, undefined, 2.0), row(31, 30, 'chrome.exe', 1 * GB, undefined, 0.8)] });
    const derived = deriveSample(at(0), at(2000), { ...context, platform: 'win32', cpuCount: 8, controllerPid: 10, tracked: [{ ...session, pid: 20 }] });
    expect(derived.basis).toBe('current');
    expect(derived.rows.find(item => item.pid === 20)!.cpu).toBeCloseTo(1.2 / 8);
    expect(derived.programs.find(program => program.name === 'chrome')!.cpu).toBeCloseTo(2.8 / 8);
    expect(sumRss(derived)).toBe(6 * GB);
  });
  it('says the figures are an average when the platform gave nothing to subtract', () => {
    const derived = deriveSample(undefined, { ...FIRST, rows: FIRST.rows.map(({ seconds: _seconds, ...rest }) => ({ ...rest, cpu: 0.5 })) }, context);
    expect(derived.basis).toBe('average');
    expect(derived.rows.find(item => item.key === 'p200')!.cpu).toBeCloseTo(1.0 / 10);
  });
  it('shows more than the cap as a count, and keeps them in the remainder', () => {
    const many = { ...FIRST, rows: [row(100, 1, 'node', 1e6, 0), ...Array.from({ length: 40 }, (_, index) => row(1000 + index, 1, `tool${index}`, 10e6 + index, index))] };
    const derived = deriveSample(undefined, many, { ...context, tracked: [] });
    expect(derived.programs.length).toBeLessThanOrEqual(16);
    expect(derived.morePrograms).toBe(40 - derived.programs.filter(program => program.relation === 'other').length);
    expect(sumRss(derived)).toBe(memory.used);
  });
});

/** A sampler over a scripted machine and a hand-driven clock and timers. */
function harness(options: { failEvery?: () => boolean } = {}) {
  let now = 100_000, calls = 0, sleeps: number[] = [];
  const timers: Array<{ at: number; work: () => void; live: boolean }> = [];
  let time = 0;
  const ports: MachineSamplerPorts = {
    platform: 'darwin', now: () => now, cpuCount: () => 10, controllerPid: 100, controllerRss: () => 1,
    cpuTotals: () => ({ busy: time * 4, all: time * 10 }),
    memory: async () => memory,
    processRows: async () => { calls += 1; if (options.failEvery?.()) throw new Error('ps failed'); time += 1; return [row(100, 1, '/usr/local/bin/node', 300e6, time * 0.2), row(300, 1, CHROME, 2 * GB, time * 3)]; },
    tracked: async () => [],
    later: (ms, work) => { const timer = { at: now + ms, work, live: true }; timers.push(timer); return () => { timer.live = false; }; },
    sleep: async ms => { sleeps.push(ms); now += ms; },
  };
  const advance = async (ms: number) => {
    const target = now + ms;
    for (;;) {
      const next = timers.filter(timer => timer.live && timer.at <= target).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      next.live = false; now = Math.max(now, next.at); next.work();
      for (let turn = 0; turn < 20; turn++) await Promise.resolve();
    }
    now = target;
  };
  return { ports, advance, get calls() { return calls; }, sleeps, setNow: (value: number) => { now = value; } };
}

describe('the sampler and its watch lease', () => {
  it('takes a baseline, waits a moment and reports the second sample, so the first read already has a current figure', async () => {
    const h = harness(); const sampler = createMachineSampler(h.ports, { bootstrapMs: 300 });
    const { derived } = await sampler.read({ watch: false });
    expect(h.calls).toBe(2);
    expect(h.sleeps).toEqual([300]);
    expect(derived.basis).toBe('current');
    expect(derived.programs.find(program => program.name === 'Google Chrome')!.cpu).toBe(1);
  });
  it('starts no sampling on a plain read and answers the next read from the sample it has', async () => {
    const h = harness(); const sampler = createMachineSampler(h.ports);
    await sampler.read({ watch: false });
    const before = h.calls;
    await h.advance(60_000);
    expect(h.calls).toBe(before);
    expect(sampler.watching).toBe(false);
    expect((await sampler.read({ watch: false })).history).toBeUndefined();
  });
  it('samples every interval while a lease is held, returns the history, and stops by itself when the lease runs out', async () => {
    const h = harness(); const sampler = createMachineSampler(h.ports, { intervalMs: 2000, leaseMs: 10_000 });
    await sampler.read({ watch: true });
    expect(sampler.watching).toBe(true);
    const start = h.calls;
    await h.advance(6000);
    expect(h.calls - start).toBe(3);
    const { history } = await sampler.read({ watch: true });
    expect(history!.at.length).toBeGreaterThanOrEqual(4);
    expect(history!.cpu.every(value => typeof value === 'number')).toBe(true);
    await h.advance(30_000);
    expect(sampler.watching).toBe(false);
    const settled = h.calls;
    await h.advance(60_000);
    expect(h.calls).toBe(settled);
  });
  it('renews the lease with each watched read, so a page that keeps asking keeps the samples coming', async () => {
    const h = harness(); const sampler = createMachineSampler(h.ports, { intervalMs: 2000, leaseMs: 5000 });
    await sampler.read({ watch: true });
    for (let round = 0; round < 5; round++) { await h.advance(2000); await sampler.read({ watch: true }); }
    expect(sampler.watching).toBe(true);
    const calls = h.calls;
    await h.advance(2000);
    expect(h.calls).toBeGreaterThan(calls);
  });
  it('leaves a gap, never a zero, for a sample that failed, and goes on from the last good one', async () => {
    let failing = false; const h = harness({ failEvery: () => failing }); const sampler = createMachineSampler(h.ports, { intervalMs: 2000, leaseMs: 60_000 });
    await sampler.read({ watch: true });
    await h.advance(2000);
    failing = true; await h.advance(2000);
    failing = false; await h.advance(2000);
    const { history } = await sampler.read({ watch: true });
    const gap = history!.cpu.indexOf(null);
    expect(gap).toBeGreaterThan(0);
    expect(history!.memory[gap]).toBeNull();
    expect(history!.cpu.slice(gap + 1).every(value => typeof value === 'number')).toBe(true);
  });
  it('keeps at most the capacity of points and ends the loop on stop', async () => {
    const h = harness(); const sampler = createMachineSampler(h.ports, { intervalMs: 2000, leaseMs: 1_000_000, capacity: 5 });
    await sampler.read({ watch: true });
    await h.advance(40_000);
    expect((await sampler.read({ watch: true })).history!.at).toHaveLength(5);
    sampler.stop();
    const calls = h.calls;
    await h.advance(20_000);
    expect(h.calls).toBe(calls);
  });
});
