import { describe, expect, it } from 'vitest';
import { WORK_USAGE_DAYS, addWorkUsage as addUsage, workInterval, workUsageTotals as usageTotals } from '@orchardworks/agent-remote-protocol';
import { boardWatch, signalText, triagePrompt, workFloor, workSignals } from './work-signals.js';

// The heartbeat's decisions are pure: what the board, the sub-sessions and the messages say, the interval, and the cost tally.
const MIN = 60_000, now = 10_000 * MIN;
const item = (key: number, status: 'open' | 'working' | 'waiting' | 'done', minutesAgo: number, title = `Item ${key}`) => ({ key, title, status, updatedAt: now - minutesAgo * MIN });
const base = { now, intervalMs: 5 * MIN, checkedAt: 0, wokeAt: 0, items: [], subSessions: [], messages: [] };

describe('the stale-item signal', () => {
  it('names an open item that is not waiting and has had no update for the interval', () => {
    const signals = workSignals({ ...base, items: [item(1, 'working', 5), item(2, 'open', 6)] });
    expect(signals.map(signal => signal.kind)).toEqual(['item', 'item']);
    expect(signalText(signals)).toContain('item 1 "Item 1" working');
    expect(signalText(signals)).toContain('item 2 "Item 2" open');
  });
  it('is silent for an item updated within the interval, a waiting item and a finished one', () => {
    expect(workSignals({ ...base, items: [item(1, 'working', 4), item(2, 'waiting', 500), item(3, 'done', 500)] })).toEqual([]);
  });
  it('is not a signal again once a run woke the bot after the item last changed, until the item changes', () => {
    expect(workSignals({ ...base, wokeAt: now - 3 * MIN, items: [item(1, 'working', 20)] })).toEqual([]);
    expect(workSignals({ ...base, wokeAt: now - 30 * MIN, items: [item(1, 'working', 20)] })).toHaveLength(1);
  });
  // 2026-12-10: item 27 "working, no update for N min" was triaged seven times in three hours (runs 306-313) while nothing about it changed.
  it('is not a signal again once a check named it, until the item changes; its assignee\'s other work is no change of it', () => {
    const stale = item(1, 'working', 60), judged = [{ key: 1, at: stale.updatedAt }];
    expect(workSignals({ ...base, judged, items: [stale] })).toEqual([]);
    expect(workSignals({ ...base, judged, items: [{ ...stale, activity: { working: false, at: now - 20 * MIN } }] })).toEqual([]);
    expect(workSignals({ ...base, judged, items: [{ ...stale, updatedAt: now - 30 * MIN }] })).toHaveLength(1);
    expect(workSignals({ ...base, judged, items: [item(2, 'working', 60)] })).toHaveLength(1);
  });
  it('carries the item and when it last changed, so the run can mark it', () => {
    const [signal] = workSignals({ ...base, items: [item(1, 'working', 60)] });
    expect(signal).toMatchObject({ kind: 'item', item: { key: 1, at: now - 60 * MIN } });
  });
  it('widens with the interval: an item idle for 8 minutes is stale at 5 and not at 10', () => {
    expect(workSignals({ ...base, items: [item(1, 'working', 8)] })).toHaveLength(1);
    expect(workSignals({ ...base, intervalMs: 10 * MIN, items: [item(1, 'working', 8)] })).toEqual([]);
  });
});

describe('the sub-session signal', () => {
  const sub = (overrides: Partial<{ name: string; resultAt: number; seen: boolean }> = {}) => ({ name: 'Collect logs', resultAt: now - 6 * MIN, seen: false, ...overrides });
  it('names a sub-session whose result is an interval old and was never seen by the main session', () => {
    expect(workSignals({ ...base, subSessions: [sub()] })).toEqual([expect.objectContaining({ kind: 'sub_session', line: expect.stringContaining('Collect logs') })]);
  });
  it('is silent for a result the main session saw, a result newer than the interval, and one an earlier run already signalled', () => {
    expect(workSignals({ ...base, subSessions: [sub({ seen: true }), sub({ resultAt: now - 2 * MIN }), sub({ resultAt: now - 20 * MIN })], checkedAt: now - 10 * MIN })).toEqual([]);
  });
});

describe('an item whose assignee is at work (2026-12-08: two wakes for item 29 while its sub-session pushed commits)', () => {
  it('is not stale while its assignee has a turn in flight, or did something (a step, a commit, a report) within the interval', () => {
    expect(workSignals({ ...base, items: [{ ...item(29, 'working', 20), activity: { working: true } }] })).toEqual([]);
    expect(workSignals({ ...base, items: [{ ...item(29, 'working', 20), activity: { working: false, at: now - 2 * MIN } }] })).toEqual([]);
    expect(workSignals({ ...base, items: [{ ...item(29, 'working', 20), activity: { working: false, at: now - 8 * MIN } }] })).toHaveLength(1);
    expect(workSignals({ ...base, items: [item(29, 'working', 20)] })).toHaveLength(1);
  });
  it('shows an interrupt report that a resumed turn followed as superseded in the triage\'s board', () => {
    const report = 'Interrupted by the user';
    const resumed = triagePrompt({ bot: 'Iter', signal: 's', now, items: [{ ...item(29, 'working', 20), report, activity: { working: true } }] });
    expect(resumed).toContain('superseded: its assignee is working again');
    const after = triagePrompt({ bot: 'Iter', signal: 's', now, items: [{ ...item(29, 'working', 20), report, activity: { working: false, at: now - MIN } }] });
    expect(after).toContain('superseded');
    const stalled = triagePrompt({ bot: 'Iter', signal: 's', now, items: [{ ...item(29, 'working', 20), report, activity: { working: false, at: now - 30 * MIN } }] });
    expect(stalled).toContain(`latest report: ${report}`);
    expect(stalled).not.toContain('superseded');
  });
});

describe('the message signal', () => {
  type Message = { id: string; from: string; at: number | undefined; hop: number; root?: string; item?: number; answered?: boolean; signalled?: boolean };
  let serial = 0;
  const message = (overrides: Partial<Message> = {}): Message => { const id = overrides.id ?? `m${++serial}`; return { id, from: 'Tracker', at: now - 7 * MIN, hop: 1, root: id, ...overrides }; };
  it('names an exchange another assistant opened that the bot has not answered for an interval, with the message it stands for', () => {
    const opened = message();
    expect(workSignals({ ...base, messages: [opened] })).toEqual([expect.objectContaining({ kind: 'message', line: expect.stringContaining('Tracker'), messageId: opened.id })]);
  });
  it('is silent for an answered message, a reply, an ack or a message of an earlier Relay without a time, a new one, and one a run signalled already', () => {
    expect(workSignals({ ...base, messages: [message({ answered: true }), message({ hop: 2 }), message({ at: undefined }), message({ at: now - MIN }), message({ signalled: true })] })).toEqual([]);
  });
  it('is silent for a message saved before threads were kept: it was looked at by the checks of its time', () => {
    const { root: _root, ...old } = message();
    expect(workSignals({ ...base, messages: [old] })).toEqual([]);
  });
  it('is silent once a later message of the same sender in the same thread was answered', () => {
    const first = message({ at: now - 70 * MIN }), later = message({ at: now - 60 * MIN, hop: 3, root: first.id, answered: true });
    expect(workSignals({ ...base, messages: [first, later] })).toEqual([]);
  });
  it('is silent once a later message of the same sender about the same item was answered (2026-12-08: a 67 min wake for a settled question)', () => {
    const first = message({ at: now - 67 * MIN, item: 29 }), later = message({ at: now - 50 * MIN, item: 29, answered: true });
    expect(workSignals({ ...base, messages: [first, later] })).toEqual([]);
    // Another sender's answered message, another item, or an earlier answered one settles nothing.
    expect(workSignals({ ...base, messages: [first, message({ at: now - 50 * MIN, item: 29, answered: true, from: 'Scribe' })] })).toHaveLength(1);
    expect(workSignals({ ...base, messages: [first, message({ at: now - 50 * MIN, item: 30, answered: true })] })).toHaveLength(1);
    expect(workSignals({ ...base, messages: [first, message({ at: now - 80 * MIN, item: 29, answered: true })] })).toHaveLength(1);
  });
});

describe('the signal line sent on', () => {
  it('stays short however many signals stand', () => {
    const items = Array.from({ length: 40 }, (_, index) => item(index + 1, 'working', 30, 'A long title that goes on and on and on'));
    expect(signalText(workSignals({ ...base, items })).length).toBeLessThanOrEqual(240);
  });
});

describe('the interval', () => {
  it('doubles from 5 minutes and stops at 120', () => {
    expect([0, 1, 2, 3, 4, 5, 6].map(step => workInterval(step, 5))).toEqual([5, 10, 20, 40, 80, 120, 120]);
  });
  it('keeps the 30-minute floor while every open item waits, under the same backoff', () => {
    expect(workFloor([{ status: 'waiting' }, { status: 'waiting' }, { status: 'done' }])).toBe(30);
    expect(workFloor([{ status: 'waiting' }, { status: 'open' }])).toBe(5);
    expect([0, 1, 2, 3].map(step => workInterval(step, 30))).toEqual([30, 60, 120, 120]);
  });
});

describe('what counts as a board change', () => {
  const board = (version: number, plan?: number) => ({ next: 2, items: [{ key: 1, status: 'working' as const, version }], ...(plan ? { plan: { version: plan } } : {}) });
  it('moves with an item write or a plan change and not with the passing of time', () => {
    expect(boardWatch(board(1))).toBe(boardWatch(board(1)));
    expect(boardWatch(board(1))).not.toBe(boardWatch(board(2)));
    expect(boardWatch(board(1))).not.toBe(boardWatch(board(1, 1)));
    expect(boardWatch(board(1))).toMatch(/^[0-9a-f]{16}$/);
  });
});

describe('the cost tally', () => {
  it('adds a run to its day, and sums today and the month from recorded usage', () => {
    let usage = addUsage(undefined, '2026-12-01', { usd: 0.02, tokens: 1_000, runs: 1 });
    usage = addUsage(usage, '2026-12-02', { usd: 0.01, tokens: 500 });
    usage = addUsage(usage, '2026-12-02', { usd: 0.005, tokens: 100, runs: 1 });
    usage = addUsage(usage, '2026-11-30', { usd: 1, tokens: 9, runs: 1 });
    expect(usageTotals(usage, '2026-12-02')).toEqual({ today: { usd: 0.015, tokens: 600, runs: 1 }, month: { usd: 0.035, tokens: 1_600, runs: 2 } });
  });
  it('keeps the latest 35 days', () => {
    const day = (offset: number) => new Date(Date.UTC(2026, 0, 1 + offset)).toISOString().slice(0, 10);
    let usage = addUsage(undefined, day(0), { usd: 1, tokens: 1, runs: 1 });
    for (let offset = 1; offset < 40; offset++) usage = addUsage(usage, day(offset), { usd: 1, tokens: 1, runs: 1 });
    expect(usage).toHaveLength(WORK_USAGE_DAYS);
    expect(usage[0]!.day).toBe(day(5));
  });
  it('is zero for a routine that has no tally', () => {
    expect(usageTotals(undefined, '2026-12-02')).toEqual({ today: { usd: 0, tokens: 0, runs: 0 }, month: { usd: 0, tokens: 0, runs: 0 } });
  });
});
