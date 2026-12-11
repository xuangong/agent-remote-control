import { describe, expect, it } from 'vitest';
import { createSyncMeter } from './sync-meter.js';

describe('createSyncMeter', () => {
  it('reports a "Syncing…" of 3 seconds or more when it ends, with its duration, the stage it waited longest on and the time in each stage', () => {
    const meter = createSyncMeter();
    expect(meter.observe({ syncing: true, stage: 'connection' }, 1_000)).toBeUndefined();
    expect(meter.observe({ syncing: true, stage: 'host' }, 2_000)).toBeUndefined();
    expect(meter.observe({ syncing: true, stage: 'first_page' }, 4_500)).toBeUndefined();
    expect(meter.observe({ syncing: true, stage: 'first_page' }, 5_000)).toBeUndefined();
    expect(meter.observe({ syncing: false, stage: 'first_page' }, 5_200)).toEqual({ ms: 4_200, stage: 'host', spent: { connection: 1_000, host: 2_500, first_page: 700 } });
  });
  it('reports nothing for a sync that ended inside 3 seconds, and measures the next one afresh', () => {
    const meter = createSyncMeter();
    meter.observe({ syncing: true, stage: 'first_page' }, 0);
    expect(meter.observe({ syncing: false, stage: 'first_page' }, 2_999)).toBeUndefined();
    meter.observe({ syncing: true, stage: 'attach' }, 10_000);
    expect(meter.observe({ syncing: false, stage: 'attach' }, 13_000)).toEqual({ ms: 3_000, stage: 'attach', spent: { attach: 3_000 } });
  });
  it('reports a sync still going after 15 seconds at once, marked open, and not again when it ends', () => {
    const meter = createSyncMeter();
    meter.observe({ syncing: true, stage: 'connection' }, 0);
    expect(meter.observe({ syncing: true, stage: 'connection' }, 14_999)).toBeUndefined();
    expect(meter.observe({ syncing: true, stage: 'connection' }, 15_000)).toEqual({ ms: 15_000, stage: 'connection', spent: { connection: 15_000 }, open: true });
    expect(meter.observe({ syncing: true, stage: 'connection' }, 20_000)).toBeUndefined();
    expect(meter.observe({ syncing: false, stage: 'connection' }, 25_000)).toBeUndefined();
  });
  it('keeps configurable limits', () => {
    const meter = createSyncMeter({ slowMs: 100, openMs: 1_000 });
    meter.observe({ syncing: true, stage: 'attach' }, 0);
    expect(meter.observe({ syncing: false, stage: 'attach' }, 150)).toEqual({ ms: 150, stage: 'attach', spent: { attach: 150 } });
  });
});
