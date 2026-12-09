import { describe, expect, it } from 'vitest';
import { FIRST_REPLY_KEPT, FIRST_REPLY_MAX_MS, firstReplySummary, keepFirstReply } from './first-reply.js';

describe('first reply summary', () => {
  it('has no summary without a sample', () => {
    expect(firstReplySummary(undefined)).toBeUndefined();
    expect(firstReplySummary([])).toBeUndefined();
  });

  it('gives the median, the 90th percentile and the last wait', () => {
    expect(firstReplySummary([3000])).toEqual({ medianMs: 3000, p90Ms: 3000, lastMs: 3000, turns: 1 });
    const samples = [9000, 1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000, 10_000];
    expect(firstReplySummary(samples)).toEqual({ medianMs: 5000, p90Ms: 9000, lastMs: 10_000, turns: 10 });
  });

  it('keeps the latest fifty waits, oldest first', () => {
    let samples: number[] = [];
    for (let index = 1; index <= FIRST_REPLY_KEPT + 5; index++) samples = keepFirstReply(samples, index * 1000);
    expect(samples).toHaveLength(FIRST_REPLY_KEPT);
    expect(samples[0]).toBe(6000);
    expect(firstReplySummary(samples)).toMatchObject({ lastMs: 55_000, turns: FIRST_REPLY_KEPT, medianMs: 30_000, p90Ms: 50_000 });
  });

  it('rounds a wait and bounds it to a day', () => {
    expect(keepFirstReply(undefined, 1234.6)).toEqual([1235]);
    expect(keepFirstReply([], -5)).toEqual([0]);
    expect(keepFirstReply([], FIRST_REPLY_MAX_MS * 3)).toEqual([FIRST_REPLY_MAX_MS]);
  });
});
