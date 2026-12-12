import { describe, expect, it } from 'vitest';

import { createHistoryBackfill, fileBackfillLedger, type BackfillCandidate, type HistoryBackfillPorts } from './history-backfill.js';
import type { BackfillStep } from './journal-publication.js';

/** A hand-driven clock and scheduler, and ports whose sessions answer scripted steps. */
function harness(options: { sessions: BackfillCandidate[]; steps: Record<string, BackfillStep[]>; busy?: () => boolean; finished?: Map<string, { capped?: number }> }) {
  let now = 1_000_000;
  const timers: Array<{ at: number; callback: () => void; id: number }> = [];
  let ids = 0;
  const log: string[] = [];
  const reaches: Array<number | null> = [];
  const finished = options.finished ?? new Map<string, { capped?: number }>();
  const published = new Set<string>();
  const ports: HistoryBackfillPorts = {
    candidates: async () => options.sessions,
    hostBusy: () => options.busy?.() ?? false,
    granted: () => true,
    publisherOf: key => (published.has(key) ? `history:${key}` : undefined),
    backfillStep: async key => {
      const step = options.steps[key]?.shift() ?? { status: 'done', bytes: 0 };
      log.push(`step ${key} ${step.status}`);
      return step;
    },
    reportBackfill: reach => { reaches.push(reach); return true; },
    openHistory: async candidate => {
      const key = `${candidate.providerId}:${candidate.nativeSessionId}`;
      published.add(key); log.push(`open ${key}`);
      return { close: async () => { published.delete(key); log.push(`close ${key}`); } };
    },
    ledger: { finished: () => finished, finish: (key, capped) => { finished.set(key, capped === undefined ? {} : { capped }); } },
    now: () => now,
    schedule: (callback, delayMs) => { const id = ++ids; timers.push({ at: now + delayMs, callback, id }); return id; },
    cancel: id => { const at = timers.findIndex(timer => timer.id === id); if (at >= 0) timers.splice(at, 1); },
  };
  /** Runs the timers due within `ms`, in time order, letting each step's promises settle. */
  const advance = async (ms: number) => {
    const end = now + ms;
    for (;;) {
      timers.sort((left, right) => left.at - right.at);
      const next = timers[0];
      if (!next || next.at > end) break;
      timers.shift();
      now = next.at;
      next.callback();
      for (let settle = 0; settle < 10; settle++) await Promise.resolve();
    }
    now = end;
  };
  return { ports, advance, log, reaches, finished, setNow: (value: number) => { now = value; }, now: () => now };
}

const session = (nativeSessionId: string, updatedAt: number): BackfillCandidate => ({ providerId: 'claude', nativeSessionId, updatedAt });

describe('the history backfill', () => {
  it('waits for the Host to be idle 30 s, then backfills the most recently active session first and the oldest last', async () => {
    const h = harness({ sessions: [session('old', 100), session('new', 300), session('mid', 200)], steps: {} });
    const backfill = createHistoryBackfill(h.ports);
    backfill.start();
    await h.advance(29_000);
    expect(h.log).toEqual([]);
    await h.advance(60_000);
    expect(h.log.filter(line => line.startsWith('open'))).toEqual(['open claude:new', 'open claude:mid', 'open claude:old']);
    expect(h.log).toContain('close claude:new');
    expect([...h.finished.keys()]).toEqual(['claude:new', 'claude:mid', 'claude:old']);
    expect(h.reaches.at(-1)).toBeNull();
    await backfill.stop();
  });

  it('pauses while a turn runs and starts again only after 30 s of quiet', async () => {
    let busy = false;
    const h = harness({ sessions: [session('a', 100)], steps: { 'claude:a': [{ status: 'more', bytes: 10 }, { status: 'more', bytes: 10 }, { status: 'done', bytes: 10 }] }, busy: () => busy });
    const backfill = createHistoryBackfill(h.ports);
    backfill.start();
    await h.advance(30_000);
    expect(h.log.filter(line => line.startsWith('step'))).toHaveLength(1);
    busy = true; backfill.activity();
    await h.advance(60_000);
    expect(h.log.filter(line => line.startsWith('step'))).toHaveLength(1);
    busy = false; backfill.activity();
    await h.advance(29_000);
    expect(h.log.filter(line => line.startsWith('step'))).toHaveLength(1);
    await h.advance(15_000);
    expect(h.log.filter(line => line.startsWith('step')).length).toBeGreaterThan(1);
    await backfill.stop();
  });

  it('takes a step every 2 s at most, and no more than 4 MiB a minute', async () => {
    const big = 2 * 1024 * 1024;
    const h = harness({ sessions: [session('a', 100)], steps: { 'claude:a': Array.from({ length: 10 }, () => ({ status: 'more' as const, bytes: big })) } });
    const backfill = createHistoryBackfill(h.ports, { idleMs: 0 });
    backfill.start();
    await h.advance(1_000);
    expect(h.log.filter(line => line.startsWith('step'))).toHaveLength(1);
    await h.advance(2_000);
    expect(h.log.filter(line => line.startsWith('step'))).toHaveLength(2);
    // Two steps of 2 MiB fill the minute: the third waits until the first is a minute old.
    await h.advance(50_000);
    expect(h.log.filter(line => line.startsWith('step'))).toHaveLength(2);
    await h.advance(7_500);
    expect(h.log.filter(line => line.startsWith('step'))).toHaveLength(3);
    await backfill.stop();
  });

  it('goes on from the ledger after a restart: a finished session is not read again', async () => {
    const finished = new Map([['claude:new', {}]]);
    const h = harness({ sessions: [session('old', 100), session('new', 300)], steps: {}, finished });
    const backfill = createHistoryBackfill(h.ports, { idleMs: 0 });
    backfill.start();
    await h.advance(10_000);
    expect(h.log.filter(line => line.startsWith('open'))).toEqual(['open claude:old']);
    await backfill.stop();
  });

  it('steps a session a runtime already publishes through that publication, and opens none', async () => {
    const h = harness({ sessions: [session('live', 100)], steps: { 'claude:live': [{ status: 'done', bytes: 0 }] } });
    h.ports.publisherOf = () => 'agent-live';
    const backfill = createHistoryBackfill(h.ports, { idleMs: 0 });
    backfill.start();
    await h.advance(5_000);
    expect(h.log).toEqual(['step claude:live done']);
    await backfill.stop();
  });

  it('reports how far it reached: the newest of the session in progress and the next one, and a capped session\'s oldest item', async () => {
    const h = harness({ sessions: [session('a', 5_000), session('b', 3_000)], steps: {
      'claude:a': [{ status: 'more', bytes: 1, oldestAt: 4_000 }, { status: 'capped', bytes: 1, oldestAt: 3_500 }],
      'claude:b': [{ status: 'more', bytes: 1, oldestAt: 2_000 }, { status: 'done', bytes: 1, oldestAt: 1_000 }],
    } });
    const backfill = createHistoryBackfill(h.ports, { idleMs: 0 });
    backfill.start();
    await h.advance(20_000);
    // a reached 4000 with b next (3000): 4000; a capped at 3500: 3500 stays the floor while b goes on, and when all is done.
    expect(h.reaches).toEqual([4_000, 3_500, 3_500, 3_500, 3_500]);
    expect(h.finished.get('claude:a')).toEqual({ capped: 3_500 });
    await backfill.stop();
  });

  it('moves on from a session whose journal does not go live', async () => {
    const h = harness({ sessions: [session('stuck', 200), session('next', 100)], steps: { 'claude:stuck': Array.from({ length: 100 }, () => ({ status: 'not_live' as const })) } });
    const backfill = createHistoryBackfill(h.ports, { idleMs: 0 });
    backfill.start();
    await h.advance(40_000);
    expect(h.log).toContain('close claude:stuck');
    expect(h.log).toContain('open claude:next');
    expect(h.finished.has('claude:stuck')).toBe(false);
    await backfill.stop();
  });
});

describe('the backfill ledger in a file', () => {
  it('keeps finished and capped sessions across a restart, and starts empty from a file it cannot read', () => {
    const files = new Map<string, string>();
    const io = { read: (path: string) => files.get(path), write: (path: string, text: string) => { files.set(path, text); } };
    const ledger = fileBackfillLedger('/state/backfill.json', io);
    ledger.finish('claude:a');
    ledger.finish('claude:b', 1234);
    expect([...fileBackfillLedger('/state/backfill.json', io).finished()]).toEqual([['claude:a', {}], ['claude:b', { capped: 1234 }]]);
    files.set('/state/backfill.json', 'not json');
    expect(fileBackfillLedger('/state/backfill.json', io).finished().size).toBe(0);
  });
});
