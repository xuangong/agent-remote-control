import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HOST_SUMMARY_SESSION_LIMIT, isHostSummary } from '@orchardworks/agent-remote-protocol';
import { CPU_MOVE, createHostSummary, directionOf, stabilityCounts } from './host-summary.js';
import type { SessionFigure } from './host-processes.js';

const GIB = 1024 ** 3;
interface Reading { cpu: number; memory: number }
function ring(overrides: { readings?: Reading[]; sessions?: SessionFigure[]; drops?: Array<{ at: number; reason: string }> } = {}) {
  let index = 0;
  const readings = overrides.readings ?? [{ cpu: 0.1, memory: 0.4 }];
  const machine = vi.fn(async () => { const reading = readings[Math.min(index++, readings.length - 1)]!; return { at: Date.now(), cpu: reading.cpu, memory: { used: Math.round(reading.memory * 16 * GIB), total: 16 * GIB }, loadAverage: [1, 2, 3] }; });
  const sessions = vi.fn(async () => overrides.sessions ?? []);
  const summary = createHostSummary({ machine, sessions, drops: () => overrides.drops ?? [] });
  return { summary, machine, sessions };
}

describe('the 30 second sample ring', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(10_000_000); });
  afterEach(() => vi.useRealTimers());

  it('samples at once, then every 30 seconds, without any page watching', async () => {
    const { summary, machine } = ring();
    summary.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(machine).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(30_000 * 4);
    expect(machine).toHaveBeenCalledTimes(5);
    summary.stop();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(machine).toHaveBeenCalledTimes(5);
  });
  it('keeps 15 minutes: 31 samples at most, the oldest dropping out', async () => {
    const { summary } = ring({ readings: Array.from({ length: 80 }, (_, index) => ({ cpu: index < 40 ? 0.9 : 0.1, memory: 0.5 })) });
    summary.start();
    await vi.advanceTimersByTimeAsync(30_000 * 79);
    const read = summary.read()!;
    expect(read.trend!.samples).toBeLessThanOrEqual(30);
    expect(read.trend!.spanMs).toBeLessThanOrEqual(15 * 60_000);
    summary.stop();
  });
  it('never overlaps samples: a slow one makes the next tick a no-op', async () => {
    let release!: () => void;
    const machine = vi.fn(() => new Promise<{ at: number }>(resolve => { release = () => resolve({ at: Date.now() }); }));
    const summary = createHostSummary({ machine, sessions: async () => [], drops: () => [] });
    summary.start();
    await vi.advanceTimersByTimeAsync(90_000);
    expect(machine).toHaveBeenCalledTimes(1);
    release();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(machine).toHaveBeenCalledTimes(2);
    summary.stop();
  });
  it('skips a failed sample and carries on', async () => {
    const machine = vi.fn().mockRejectedValueOnce(new Error('ps')).mockResolvedValue({ at: 1, cpu: 0.2 });
    const summary = createHostSummary({ machine, sessions: async () => [], drops: () => [] });
    summary.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(summary.read()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(summary.read()?.now?.cpu).toBe(0.2);
    summary.stop();
  });
  it('gives no trend before six samples, and a valid summary after', async () => {
    const { summary } = ring();
    summary.start();
    await vi.advanceTimersByTimeAsync(30_000 * 4);
    expect(summary.read()!.trend).toBeUndefined();
    await vi.advanceTimersByTimeAsync(30_000 * 2);
    const read = summary.read()!;
    expect(read.trend).toMatchObject({ samples: 7, cpu: { min: 0.1, avg: 0.1, max: 0.1 }, memory: { avg: 0.4 }, direction: 'steady' });
    expect(isHostSummary(read)).toBe(true);
    summary.stop();
  });
});

describe('trend math and direction', () => {
  it('is rising when the later half of CPU or memory moved up, falling when down, else steady', () => {
    expect(directionOf([0.1, 0.1, 0.1, 0.5, 0.5, 0.5], [0.4, 0.4, 0.4, 0.4, 0.4, 0.4])).toBe('rising');
    expect(directionOf([0.1, 0.1, 0.1, 0.1], [0.4, 0.4, 0.5, 0.5])).toBe('rising');
    expect(directionOf([0.6, 0.6, 0.6, 0.2, 0.2, 0.2], [0.4, 0.4, 0.4, 0.4, 0.4, 0.4])).toBe('falling');
    expect(directionOf([0.2, 0.25, 0.2, 0.25], [0.4, 0.41, 0.4, 0.41])).toBe('steady');
  });
  it('lets a rise in one measure outweigh a fall in the other', () => {
    expect(directionOf([0.6, 0.6, 0.1, 0.1], [0.3, 0.3, 0.4, 0.4])).toBe('rising');
  });
  it('treats a move of exactly the threshold as a move', () => {
    expect(directionOf([0, 0, CPU_MOVE, CPU_MOVE], [0.5, 0.5, 0.5, 0.5])).toBe('rising');
  });
  it('computes min, average and max over the window', async () => {
    vi.useFakeTimers(); vi.setSystemTime(1_000_000);
    const { summary } = ring({ readings: [0.1, 0.2, 0.3, 0.2, 0.2, 0.2].map(cpu => ({ cpu, memory: 0.5 })) });
    summary.start();
    await vi.advanceTimersByTimeAsync(30_000 * 5);
    expect(summary.read()!.trend!.cpu).toEqual({ min: 0.1, avg: 0.2, max: 0.3 });
    summary.stop(); vi.useRealTimers();
  });
});

describe('stability counts', () => {
  const now = 100 * 3_600_000;
  const minutes = (count: number) => now - count * 60_000;
  const drops = [{ at: minutes(5), reason: 'heartbeat_timeout' }, { at: minutes(20), reason: 'heartbeat_timeout' }, { at: minutes(40), reason: 'socket_closed' },
    { at: minutes(90), reason: 'socket_closed' }, { at: minutes(600), reason: 'socket_closed' }, { at: minutes(1500), reason: 'old' }];
  it('counts the last hour and the last 24 hours by reason, most frequent first', () => {
    expect(stabilityCounts(drops, now, 3_600_000)).toEqual({ total: 3, byReason: [{ reason: 'heartbeat_timeout', count: 2 }, { reason: 'socket_closed', count: 1 }] });
    expect(stabilityCounts(drops, now, 24 * 3_600_000)).toEqual({ total: 5, byReason: [{ reason: 'socket_closed', count: 3 }, { reason: 'heartbeat_timeout', count: 2 }] });
    expect(stabilityCounts([], now, 3_600_000)).toEqual({ total: 0, byReason: [] });
  });
  it('reports the last drop time and both windows in the summary', async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const { summary } = ring({ drops });
    await summary.sample();
    expect(summary.read()!.stability).toMatchObject({ drops1h: { total: 3 }, drops24h: { total: 5 }, lastDropAt: minutes(5) });
    vi.useRealTimers();
  });
});

describe('the Controller sessions', () => {
  it('lists the largest sessions, totals all of them, and stays within the limit', async () => {
    vi.useFakeTimers(); vi.setSystemTime(1_000_000);
    const many = Array.from({ length: 40 }, (_, index): SessionFigure => ({ providerId: 'codex', nativeSessionId: `s${index}`, title: `Task ${index}`, cpu: 0.5, memory: (index + 1) * 1_000_000 }));
    const { summary } = ring({ sessions: many });
    await summary.sample();
    const read = summary.read()!;
    expect(read.sessions.count).toBe(40);
    expect(read.sessions.cpu).toBe(20);
    expect(read.sessions.memory).toBe(many.reduce((sum, item) => sum + item.memory, 0));
    expect(read.sessions.top).toHaveLength(HOST_SUMMARY_SESSION_LIMIT);
    expect(read.sessions.top[0]!.nativeSessionId).toBe('s39');
    expect(isHostSummary(read)).toBe(true);
    vi.useRealTimers();
  });
  it('survives a session reading that fails', async () => {
    vi.useFakeTimers(); vi.setSystemTime(1_000_000);
    const summary = createHostSummary({ machine: async () => ({ at: 1, cpu: 0.1 }), sessions: async () => { throw new Error('facts'); }, drops: () => [] });
    await summary.sample();
    expect(summary.read()!.sessions).toEqual({ count: 0, cpu: 0, memory: 0, top: [] });
    vi.useRealTimers();
  });
});
