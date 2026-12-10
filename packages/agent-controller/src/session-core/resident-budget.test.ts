import { describe, expect, it } from 'vitest';
import { GIB, linuxMemoryFacts, macMemoryFacts, memoryPressure, planResidentRelease, releaseOrder, residentBusy, residentCap, type ResidentRuntime } from './resident-budget.js';

const MIB = 1024 ** 2;
const calm = { total: 16 * GIB, available: 8 * GIB, swap: { total: 2 * GIB, used: 0 }, compressed: GIB };
const runtime = (key: string, lastUsedAt: number, extra: Partial<ResidentRuntime> = {}): ResidentRuntime => ({ key, busy: false, lastUsedAt, ...extra });

describe('the resident cap (B1)', () => {
  it.each([[8, 1], [12, 3], [16, 5], [24, 9], [32, 13], [64, 29]])('gives %i GiB of memory %i runtimes', (gib, cap) => {
    expect(residentCap(gib * GIB)).toBe(cap);
  });
  it('keeps at least one, and takes the cap the owner configured for the Host', () => {
    expect(residentCap(4 * GIB)).toBe(1);
    expect(residentCap(0)).toBe(1);
    expect(residentCap(16 * GIB, 3)).toBe(3);
    expect(residentCap(16 * GIB, 0)).toBe(5);
    expect(residentCap(16 * GIB, 2.5)).toBe(5);
  });
});

describe('memory pressure (B2)', () => {
  it('is none on a calm Host, or when the platform gives no figures', () => {
    expect(memoryPressure(calm)).toEqual([]);
    expect(memoryPressure({ total: 16 * GIB })).toEqual([]);
    expect(memoryPressure(undefined)).toEqual([]);
  });
  it('reads available memory under 15% of the installed memory', () => {
    expect(memoryPressure({ ...calm, available: 0.15 * 16 * GIB })).toEqual([]);
    expect(memoryPressure({ ...calm, available: 0.15 * 16 * GIB - 1 })).toEqual(['available']);
  });
  it('reads swap over half of the swap in use, once it is at least 512 MiB: the 2026-12-07 storm had 1.5 of 2 GB', () => {
    expect(memoryPressure({ ...calm, swap: { total: 2 * GIB, used: 1.5 * GIB } })).toEqual(['swap']);
    expect(memoryPressure({ ...calm, swap: { total: 2 * GIB, used: GIB } })).toEqual([]);
    // A small swap file that is mostly used is not yet pressure.
    expect(memoryPressure({ ...calm, swap: { total: 600 * MIB, used: 500 * MIB } })).toEqual([]);
  });
  it('reads a compressor holding over a quarter of the installed memory', () => {
    expect(memoryPressure({ ...calm, compressed: 4 * GIB })).toEqual([]);
    expect(memoryPressure({ ...calm, compressed: 4 * GIB + 1 })).toEqual(['compressor']);
    expect(memoryPressure({ total: 16 * GIB, available: GIB, swap: { total: 2 * GIB, used: 1.5 * GIB }, compressed: 5 * GIB })).toEqual(['available', 'swap', 'compressor']);
  });
});

describe('which runtimes give way (B3)', () => {
  it('takes idle runtimes that are not warm, least recently used first, then idle warm members from the lowest rank', () => {
    const order = releaseOrder([runtime('recent', 300), runtime('warm-0', 100, { warmRank: 0 }), runtime('old', 100), runtime('warm-2', 50, { warmRank: 2 }), runtime('middle', 200)]);
    expect(order.map(item => item.key)).toEqual(['old', 'middle', 'recent', 'warm-2', 'warm-0']);
  });
  it('never takes a working or waiting runtime, or one being attached or released', () => {
    const order = releaseOrder([runtime('working', 0, { busy: true }), runtime('attaching', 0, { kept: true }), runtime('warm-busy', 0, { busy: true, warmRank: 3 }), runtime('idle', 9)]);
    expect(order.map(item => item.key)).toEqual(['idle']);
  });
  it('counts an idle runtime whose CLI still runs work between turns as busy, so its background commands and subagents are never ended for room', () => {
    expect(residentBusy({ state: 'idle', quiet: false })).toBe(true);
    expect(residentBusy({ state: 'running', quiet: true })).toBe(true);
    expect(residentBusy({ state: 'waiting', quiet: undefined })).toBe(true);
    expect(residentBusy({ state: 'idle', quiet: true })).toBe(false);
    expect(residentBusy({ state: 'idle', quiet: undefined })).toBe(false);
    const plan = planResidentRelease({ runtimes: [runtime('background', 0, { busy: residentBusy({ state: 'idle', quiet: false }) }), runtime('idle', 9)], cap: 1, memory: { total: 16 * GIB, available: GIB } });
    expect(plan.release.map(item => item.key)).toEqual(['idle']);
  });
});

describe('a runtime in use (B3a, 2026-12-07 regression)', () => {
  it('never takes a runtime a page shows or something holds, even under pressure: the person was using it', () => {
    const shown = runtime('shown', 1, { inUse: true }), idle = runtime('idle', 2);
    const pressed = { ...calm, compressed: 6 * GIB };
    expect(releaseOrder([shown, idle]).map(item => item.key)).toEqual(['idle']);
    expect(planResidentRelease({ runtimes: [shown], cap: 1, memory: pressed }).release).toEqual([]);
    expect(planResidentRelease({ runtimes: [shown, idle], cap: 1, memory: pressed }).release.map(item => item.key)).toEqual(['idle']);
  });
});

describe('a pass of the budget (B4, B5)', () => {
  it('releases what exceeds the cap, least recently used first, and keeps a working runtime', () => {
    const runtimes = Array.from({ length: 8 }, (_, index) => runtime(`s${index}`, index * 10, index === 0 ? { busy: true } : {}));
    const plan = planResidentRelease({ runtimes, cap: 3, memory: calm });
    expect(plan.release).toEqual(['s1', 's2', 's3', 's4', 's5'].map(key => ({ key, reason: 'budget' })));
    expect(plan).toMatchObject({ cap: 3, resident: 8, pressure: [], hold: false });
  });
  it('releases nothing within the cap on a calm Host', () => {
    expect(planResidentRelease({ runtimes: [runtime('a', 1), runtime('b', 2)], cap: 5, memory: calm }).release).toEqual([]);
  });
  it('under pressure releases one more each pass and holds new starts', () => {
    const plan = planResidentRelease({ runtimes: [runtime('a', 1), runtime('b', 2), runtime('w', 0, { warmRank: 0 })], cap: 5, memory: { ...calm, swap: { total: 2 * GIB, used: 1.5 * GIB } } });
    expect(plan).toMatchObject({ pressure: ['swap'], release: [{ key: 'a', reason: 'pressure' }], hold: true });
  });
  it('releases warm members last, and only when nothing else can give way', () => {
    const runtimes = [runtime('w0', 0, { warmRank: 0 }), runtime('w1', 0, { warmRank: 1 }), runtime('cold', 0), runtime('busy', 0, { busy: true })];
    expect(planResidentRelease({ runtimes, cap: 2, memory: calm }).release).toEqual([{ key: 'cold', reason: 'budget' }, { key: 'w1', reason: 'budget' }]);
  });
  it('never releases a busy runtime even far over the cap', () => {
    const plan = planResidentRelease({ runtimes: [runtime('a', 0, { busy: true }), runtime('b', 0, { busy: true }), runtime('c', 0, { busy: true })], cap: 1, memory: { ...calm, available: 0 } });
    expect(plan.release).toEqual([]);
    expect(plan.hold).toBe(true);
  });
  it('holds new warm starts at the cap only when no cold runtime is left to give way', () => {
    expect(planResidentRelease({ runtimes: [runtime('w0', 0, { warmRank: 0 }), runtime('w1', 0, { warmRank: 1 })], cap: 2, memory: calm }).hold).toBe(true);
    expect(planResidentRelease({ runtimes: [runtime('w0', 0, { warmRank: 0 }), runtime('cold', 0)], cap: 2, memory: calm }).hold).toBe(false);
    expect(planResidentRelease({ runtimes: [runtime('w0', 0, { warmRank: 0 })], cap: 2, memory: calm }).hold).toBe(false);
  });
});

describe('reading memory figures', () => {
  it('reads available and compressed memory from vm_stat', () => {
    const vmStat = 'Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free:                               1000.\nPages active:                             5000.\nPages inactive:                           2000.\nPages speculative:                         100.\nPages purgeable:                           500.\nPages occupied by compressor:             3000.\n';
    expect(macMemoryFacts(vmStat, 16 * GIB)).toEqual({ available: 3500 * 16384, compressed: 3000 * 16384 });
    expect(macMemoryFacts('garbage', 16 * GIB)).toEqual({});
  });
  it('reads MemAvailable from /proc/meminfo', () => {
    expect(linuxMemoryFacts('MemTotal:       16000000 kB\nMemAvailable:    4000000 kB\n')).toEqual({ available: 4000000 * 1024 });
    expect(linuxMemoryFacts('')).toEqual({});
  });
});
