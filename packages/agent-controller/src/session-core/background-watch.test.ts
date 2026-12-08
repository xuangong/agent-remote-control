import { describe, expect, it } from 'vitest';
import { SUB_BACKGROUND_MAX_MS } from '@orchardworks/agent-remote-protocol';
import { BACKGROUND_POLL_MS, watchBackground } from './background-watch.js';

// The backstop after a turn that ended with background work running: a fake clock and a count the test sets.
function harness(counts: Array<number | undefined>) {
  let now = 0, next = 0; const timers = new Map<number, { at: number; run: () => void }>(); const ended: string[] = [];
  let count = counts[0];
  const watch = watchBackground({ pending: async () => count, ended: kind => ended.push(kind), now: () => now,
    setTimeout: (run, ms) => { timers.set(++next, { at: now + ms, run }); return next; }, clearTimeout: id => { timers.delete(id as number); } });
  const advance = async (ms: number) => {
    const until = now + ms;
    for (;;) {
      const due = [...timers].filter(([, timer]) => timer.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]); now = due[1].at; due[1].run(); for (let i = 0; i < 4; i++) await Promise.resolve();
    }
    now = until;
  };
  return { watch, ended, advance, set: (value: number | undefined) => { count = value; }, timers };
}

describe('the background backstop', () => {
  it('says nothing while the work runs, and quiet a minute after it ended without a turn', async () => {
    const h = harness([2]);
    await h.advance(10 * 60_000);
    expect(h.ended).toEqual([]);
    h.set(0);
    await h.advance(BACKGROUND_POLL_MS);
    expect(h.ended).toEqual([]);
    await h.advance(60_000);
    expect(h.ended).toEqual(['quiet']);
    await h.advance(10 * 60_000);
    expect(h.ended).toEqual(['quiet']);
  });
  it('starts the minute over when work starts again, and takes a count it cannot read as work running', async () => {
    const h = harness([0]);
    await h.advance(BACKGROUND_POLL_MS * 2);
    h.set(undefined);
    await h.advance(BACKGROUND_POLL_MS * 4);
    h.set(1);
    await h.advance(BACKGROUND_POLL_MS * 4);
    expect(h.ended).toEqual([]);
  });
  it('says expired after two hours of work', async () => {
    const h = harness([1]);
    await h.advance(SUB_BACKGROUND_MAX_MS - BACKGROUND_POLL_MS);
    expect(h.ended).toEqual([]);
    await h.advance(BACKGROUND_POLL_MS);
    expect(h.ended).toEqual(['expired']);
  });
  it('stops when a turn starts: nothing is said after', async () => {
    const h = harness([0]);
    h.watch.stop();
    await h.advance(10 * 60_000);
    expect(h.ended).toEqual([]);
    expect(h.timers.size).toBe(0);
  });
});
