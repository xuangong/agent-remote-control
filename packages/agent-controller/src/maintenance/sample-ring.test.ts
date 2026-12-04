import { describe, expect, it } from 'vitest';
import { createSampleRing } from './sample-ring.js';

const point = (at: number, cpu: number | null, rows: Record<string, number> = {}) => ({ at, cpu, memory: cpu === null ? null : 1000 + at, rows });

describe('sample ring', () => {
  it('keeps the newest points and drops the oldest', () => {
    const ring = createSampleRing(3);
    for (let at = 1; at <= 5; at++) ring.push(point(at, at / 10));
    expect(ring.history(2000).at).toEqual([3, 4, 5]);
    expect(ring.latestAt()).toBe(5);
  });
  it('aligns every series with the times, with null where a row was not there and for a failed sample', () => {
    const ring = createSampleRing(10);
    ring.push(point(1, 0.1, { controller: 0.01 }));
    ring.push(point(2, null));
    ring.push(point(3, 0.3, { controller: 0.02, p7: 0.2 }));
    const history = ring.history(2000);
    expect(history).toEqual({ intervalMs: 2000, at: [1, 2, 3], cpu: [0.1, null, 0.3], memory: [1001, null, 1003], rows: { controller: [0.01, null, 0.02], p7: [null, null, 0.2] } });
  });
  it('is empty before the first point', () => {
    const ring = createSampleRing(3);
    expect(ring.latestAt()).toBeUndefined();
    expect(ring.history(2000)).toMatchObject({ at: [], cpu: [], rows: {} });
  });
});
