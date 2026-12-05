import { describe, expect, it, vi } from 'vitest';
import { createUplinkDropWatch, eventLoopLagMeter, FLAPPING_WINDOW_MS } from './uplink-drops.js';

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
    const blocked = Date.now() + 100; while (Date.now() < blocked) { /* stall the loop */ }
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(meter.read()).toBeGreaterThanOrEqual(20);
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
