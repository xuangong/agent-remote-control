import { describe, expect, it } from 'vitest';
import { createSyncMeter } from './sync-meter.js';

describe('createSyncMeter', () => {
  it('measures one "Syncing…" at a time and reports it once, when it passed 5 seconds, with the stage it waited longest on', () => {
    const meter = createSyncMeter();
    expect(meter.observe({ syncing: true, stage: 'connection' }, 1_000)).toBeUndefined();
    expect(meter.observe({ syncing: true, stage: 'attach' }, 2_000)).toBeUndefined();
    expect(meter.observe({ syncing: true, stage: 'first_page' }, 5_000)).toBeUndefined();
    expect(meter.observe({ syncing: true, stage: 'first_page' }, 6_000)).toEqual({ ms: 5_000, stage: 'attach' });
    expect(meter.observe({ syncing: true, stage: 'first_page' }, 9_000)).toBeUndefined();
  });
  it('reports nothing for a sync that ended inside 5 seconds, and measures the next one afresh', () => {
    const meter = createSyncMeter();
    meter.observe({ syncing: true, stage: 'first_page' }, 0);
    expect(meter.observe({ syncing: false, stage: 'first_page' }, 4_999)).toBeUndefined();
    meter.observe({ syncing: true, stage: 'first_page' }, 10_000);
    expect(meter.observe({ syncing: true, stage: 'first_page' }, 15_000)).toEqual({ ms: 5_000, stage: 'first_page' });
  });
  it('reports a sync that ended late if the page was not looking while it passed the limit', () => {
    const meter = createSyncMeter();
    meter.observe({ syncing: true, stage: 'connection' }, 0);
    expect(meter.observe({ syncing: false, stage: 'connection' }, 8_000)).toEqual({ ms: 8_000, stage: 'connection' });
  });
  it('keeps a configurable limit and reports a long wait once per episode', () => {
    const meter = createSyncMeter({ slowMs: 100 });
    meter.observe({ syncing: true, stage: 'attach' }, 0);
    expect(meter.observe({ syncing: true, stage: 'attach' }, 150)).toEqual({ ms: 150, stage: 'attach' });
    expect(meter.observe({ syncing: false, stage: 'attach' }, 400)).toBeUndefined();
  });
});
