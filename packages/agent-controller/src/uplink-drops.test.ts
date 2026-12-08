import { describe, expect, it, vi } from 'vitest';
import { createUplinkDropWatch, DROP_HISTORY_LIMIT, DROP_HISTORY_MS, dropReasonLabel, eventLoopLagMeter, FLAPPING_WINDOW_MS } from './uplink-drops.js';

function watch(overrides: Partial<Parameters<typeof createUplinkDropWatch>[0]> = {}) {
  let time = 1_000_000;
  const flapping = vi.fn();
  const instance = createUplinkDropWatch({ now: () => time, eventLoopLag: () => 8400, machine: () => ({ loadAverage: [182.4, 163.9, 120.2], freeMemoryRatio: 0.05 }), flapping, ...overrides });
  return { instance, flapping, advance(ms: number) { time += ms; } };
}

describe('the facts of one uplink drop', () => {
  it('reports the event-loop stall, the load, the free memory and how long the previous connection lasted', () => {
    const { instance } = watch();
    expect(instance.dropped({ reason: 'heartbeat_timeout', connectionMs: 61_000 })).toEqual({
      eventLoopLagMs: 8400, loadAverage: [182.4, 163.9, 120.2], freeMemoryRatio: 0.05, previousConnectionMs: 61_000 });
  });
  it('leaves out what it could not measure and never throws into the uplink', () => {
    const { instance } = watch({ eventLoopLag: () => { throw new Error('meter'); }, machine: () => { throw new Error('os'); } });
    expect(instance.dropped({ reason: 'socket_closed' })).toEqual({});
  });
  it('measures this process\'s own event loop with the real meter, cheaply and without a result when nothing stalled', async () => {
    const meter = eventLoopLagMeter();
    // The histogram takes its first sample one 20 ms period after it is enabled; a stall before that sample is not seen in full.
    await new Promise(resolve => setTimeout(resolve, 50));
    const blocked = Date.now() + 100; while (Date.now() < blocked) { /* stall the loop */ }
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(meter.read()).toBeGreaterThanOrEqual(50);
    expect(meter.read()).toBeUndefined();
    meter.stop();
  });
});

describe('repeated drops', () => {
  it('record one flapping incident at the fifth drop within ten minutes, with the counts by reason', () => {
    const { instance, flapping, advance } = watch();
    for (const reason of ['registration_timeout', 'heartbeat_timeout', 'registration_timeout', 'socket_closed']) { instance.dropped({ reason }); advance(60_000); }
    expect(flapping).not.toHaveBeenCalled();
    instance.dropped({ reason: 'heartbeat_timeout', connectionMs: 61_000 });
    expect(flapping).toHaveBeenCalledTimes(1);
    expect(flapping).toHaveBeenCalledWith({ windowMs: FLAPPING_WINDOW_MS, drops: 5, byReason: [
      { reason: 'registration_timeout', count: 2 }, { reason: 'heartbeat_timeout', count: 2 }, { reason: 'socket_closed', count: 1 }], eventLoopLagMs: 8400, previousConnectionMs: 61_000 });
  });
  it('do not count drops that left the window', () => {
    const { instance, flapping, advance } = watch();
    for (let drop = 0; drop < 4; drop++) { instance.dropped({ reason: 'socket_closed' }); advance(3 * 60_000); }
    instance.dropped({ reason: 'socket_closed' });
    expect(flapping).not.toHaveBeenCalled();
  });
  it('leave one record per window during a long storm, and another once a window has passed', () => {
    const { instance, flapping, advance } = watch();
    for (let drop = 0; drop < 30; drop++) { instance.dropped({ reason: 'socket_closed' }); advance(30_000); }
    expect(flapping).toHaveBeenCalledTimes(2);
  });
  it('are not lost when the incident sink throws', () => {
    const { instance } = watch({ flapping: () => { throw new Error('disk'); }, threshold: 1 });
    expect(() => instance.dropped({ reason: 'socket_closed' })).not.toThrow();
  });
});

describe('the 24 hour drop history', () => {
  it('keeps each drop with a short reason label for 24 hours, then forgets it', () => {
    const { instance, advance } = watch();
    instance.dropped({ reason: 'heartbeat_timeout' });
    advance(DROP_HISTORY_MS - 1);
    instance.dropped({ reason: 'socket_closed' });
    expect(instance.history().map(drop => drop.reason)).toEqual(['heartbeat_timeout', 'socket_closed']);
    advance(2);
    expect(instance.history().map(drop => drop.reason)).toEqual(['socket_closed']);
  });
  it('is bounded', () => {
    const { instance } = watch();
    for (let index = 0; index < DROP_HISTORY_LIMIT + 50; index += 1) instance.dropped({ reason: 'x' });
    expect(instance.history()).toHaveLength(DROP_HISTORY_LIMIT);
  });
  it('labels a reason by its leading plain words and never carries a whole message', () => {
    expect(dropReasonLabel('Heartbeat_Timeout')).toBe('heartbeat_timeout');
    expect(dropReasonLabel('connect ECONNRESET 10.0.0.7:443 user=alice path=/Users/alice/secret')).toBe('connect');
    expect(dropReasonLabel('')).toBe('other');
    expect(dropReasonLabel('\u00e9\u00e9')).toBe('other');
    expect(dropReasonLabel('a'.repeat(200)).length).toBeLessThanOrEqual(40);
  });
});
