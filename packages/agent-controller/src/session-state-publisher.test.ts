import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { HostSessionState, HostSessionStates } from '@orchardworks/agent-remote-protocol';
import { createSessionStatePublisher, reportedSessionState, staleWaiting } from './session-state-publisher.js';

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(1_000_000); });
afterEach(() => vi.useRealTimers());

const state = (nativeSessionId: string, value: HostSessionState['state'], providerId = 'codex', updatedAt?: number): HostSessionState =>
  ({ providerId, nativeSessionId, state: value, ...(updatedAt === undefined ? {} : { updatedAt }) });
/** What an open session reports: its state and that its runtime is resident. */
const open = (...args: Parameters<typeof state>): HostSessionState => ({ ...state(...args), resident: true });

it('confirms every known state once a minute and sends open session changes within seconds', async () => {
  let live = [state('open', 'running', 'claude')];
  let codex = [state('thread', 'idle', 'codex', 5), state('open', 'idle', 'claude', 7)];
  const reads: string[] = [];
  const publisher = createSessionStatePublisher({ live: () => live, catalogs: () => [
    { providerId: 'codex', read: async () => { reads.push('codex'); return codex; } },
  ] });
  const reports: HostSessionStates[] = [];
  const stop = publisher.subscribe(report => reports.push(report));
  await vi.advanceTimersByTimeAsync(0);
  // The open session overrides its catalog state and keeps the catalog's update time.
  expect(reports).toEqual([{ full: true, states: [state('thread', 'idle', 'codex', 5), open('open', 'running', 'claude', 7)] }]);
  live = [state('open', 'waiting', 'claude')];
  await vi.advanceTimersByTimeAsync(2_000);
  expect(reports[1]).toEqual({ full: false, states: [open('open', 'waiting', 'claude', 7)] });
  live = [];
  codex = [state('thread', 'running', 'codex', 9)];
  await vi.advanceTimersByTimeAsync(2_000);
  // A closed session falls back to what its catalog last said.
  expect(reports[2]).toEqual({ full: false, states: [state('open', 'idle', 'claude', 7)] });
  await vi.advanceTimersByTimeAsync(56_000);
  expect(reports.at(-1)).toEqual({ full: true, states: [state('thread', 'running', 'codex', 9)] });
  expect(reads).toEqual(['codex', 'codex']);
  stop();
  await vi.advanceTimersByTimeAsync(120_000);
  expect(reads).toEqual(['codex', 'codex']);
});

it('drops catalog states it could not read again in time and rarely rereads catalogs that add nothing', async () => {
  let failing = false, quietReads = 0;
  const publisher = createSessionStatePublisher({ live: () => [state('open', 'idle', 'claude')], catalogs: () => [
    { providerId: 'codex', read: async () => { if (failing) throw new Error('offline'); return [state('thread', 'running')]; } },
    { providerId: 'claude', read: async () => { quietReads++; return [state('open', 'idle', 'claude')]; } },
  ] });
  const reports: HostSessionStates[] = [];
  publisher.subscribe(report => reports.push(report));
  await vi.advanceTimersByTimeAsync(0);
  expect(reports[0]!.states.map(value => value.nativeSessionId)).toEqual(['thread', 'open']);
  failing = true;
  await vi.advanceTimersByTimeAsync(120_000);
  // Still trusted within three minutes of the last reading.
  expect(reports.filter(report => report.full).at(-1)!.states.map(value => value.nativeSessionId)).toEqual(['thread', 'open']);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(reports.filter(report => report.full).at(-1)!.states.map(value => value.nativeSessionId)).toEqual(['open']);
  expect(quietReads).toBe(1);
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  expect(quietReads).toBe(2);
});

it("adds each session's latest reply to its state and sends a new reply as a change", async () => {
  const replies = new Map<string, { replyAt: number; preview: string }>([['thread', { replyAt: 3, preview: 'Shipped.' }]]);
  const publisher = createSessionStatePublisher({ live: () => [state('open', 'running', 'claude')],
    catalogs: () => [{ providerId: 'codex', read: async () => [state('thread', 'idle', 'codex', 5)] }],
    replies: session => replies.get(session.nativeSessionId) });
  const reports: HostSessionStates[] = [];
  publisher.subscribe(report => reports.push(report));
  await vi.advanceTimersByTimeAsync(0);
  // A released session keeps its reply; one without a reply has none.
  expect(reports[0]).toEqual({ full: true, states: [{ ...state('thread', 'idle', 'codex', 5), replyAt: 3, preview: 'Shipped.' }, open('open', 'running', 'claude')] });
  replies.set('open', { replyAt: 4, preview: 'Working on it.' });
  await vi.advanceTimersByTimeAsync(2_000);
  expect(reports[1]).toEqual({ full: false, states: [{ ...open('open', 'running', 'claude'), replyAt: 4, preview: 'Working on it.' }] });
  expect(publisher.snapshot()).toContainEqual({ ...open('open', 'running', 'claude'), replyAt: 4, preview: 'Working on it.' });
});

it('reports a session as resident while its runtime is open and sends the change when it opens or closes, and nothing in between', async () => {
  let live: HostSessionState[] = [];
  const publisher = createSessionStatePublisher({ live: () => live, catalogs: () => [{ providerId: 'codex', read: async () => [state('thread', 'idle', 'codex', 5)] }] });
  const reports: HostSessionStates[] = [];
  publisher.subscribe(report => reports.push(report));
  await vi.advanceTimersByTimeAsync(0);
  expect(reports[0]!.states).toEqual([state('thread', 'idle', 'codex', 5)]);
  live = [state('thread', 'idle', 'codex')];
  await vi.advanceTimersByTimeAsync(2_000);
  expect(reports[1]).toEqual({ full: false, states: [open('thread', 'idle', 'codex', 5)] });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(reports).toHaveLength(2);
  live = [];
  await vi.advanceTimersByTimeAsync(2_000);
  expect(reports[2]).toEqual({ full: false, states: [state('thread', 'idle', 'codex', 5)] });
});

it('says why a session that is not open cannot be opened, until the failure clears, and never on an open session', async () => {
  let failure: string | undefined = 'process_spawn_failed', live: HostSessionState[] = [];
  const publisher = createSessionStatePublisher({ live: () => live, catalogs: () => [{ providerId: 'codex', read: async () => [state('thread', 'idle', 'codex', 5)] }],
    openFailures: session => session.nativeSessionId === 'thread' ? failure : undefined });
  const reports: HostSessionStates[] = [];
  publisher.subscribe(report => reports.push(report));
  await vi.advanceTimersByTimeAsync(0);
  expect(reports[0]!.states).toEqual([{ ...state('thread', 'idle', 'codex', 5), openFailure: 'process_spawn_failed' }]);
  live = [state('thread', 'idle', 'codex')];
  await vi.advanceTimersByTimeAsync(2_000);
  expect(reports[1]!.states).toEqual([open('thread', 'idle', 'codex', 5)]);
  live = []; failure = undefined;
  await vi.advanceTimersByTimeAsync(2_000);
  expect(reports[2]!.states).toEqual([state('thread', 'idle', 'codex', 5)]);
});

it('says a session shows a request nobody can answer: waiting with nothing pending at the CLI', async () => {
  const facts = { closed: false, connected: true, status: 'waiting', activeTurn: false };
  expect(staleWaiting({ ...facts, pendingInteractions: 0 })).toBe(true);
  expect(staleWaiting({ ...facts, pendingInteractions: 1 })).toBe(false);
  expect(staleWaiting({ ...facts, pendingInteractions: 0, status: 'running' })).toBe(false);
  expect(staleWaiting({ ...facts, pendingInteractions: 0, connected: false })).toBe(false);
  let live: HostSessionState[] = [{ ...state('open', 'waiting', 'claude'), staleWaiting: true }];
  const publisher = createSessionStatePublisher({ live: () => live, catalogs: () => [] });
  const reports: HostSessionStates[] = [];
  publisher.subscribe(report => reports.push(report));
  await vi.advanceTimersByTimeAsync(0);
  expect(reports[0]!.states[0]).toMatchObject({ staleWaiting: true });
  live = [state('open', 'waiting', 'claude')];
  await vi.advanceTimersByTimeAsync(2_000);
  expect(reports[1]!.states[0]).not.toHaveProperty('staleWaiting');
});

it('reports a turn that ended while its background work runs as background, idle once the last of it ends, and its turn above it (conversation-column V28)', async () => {
  const quiet = { closed: false, connected: true, status: 'idle', activeTurn: false, pendingInteractions: 0 };
  expect(reportedSessionState({ ...quiet, backgroundTasks: [{ status: 'running' }, { status: 'completed' }] })).toBe('background');
  expect(reportedSessionState({ ...quiet, backgroundTasks: [{ status: 'completed' }, { status: 'stopped' }] })).toBe('idle');
  expect(reportedSessionState(quiet)).toBe('idle');
  // Its own turn and a request for the person say more than the work beside them.
  expect(reportedSessionState({ ...quiet, status: 'running', activeTurn: true, backgroundTasks: [{ status: 'running' }] })).toBe('running');
  expect(reportedSessionState({ ...quiet, pendingInteractions: 1, backgroundTasks: [{ status: 'running' }] })).toBe('waiting');
  expect(reportedSessionState({ ...quiet, connected: false, backgroundTasks: [{ status: 'running' }] })).toBeUndefined();
  // The change to and from it travels within half a second, like any other change of an open session.
  let live: HostSessionState[] = [state('open', 'background', 'claude')];
  const publisher = createSessionStatePublisher({ live: () => live, catalogs: () => [] });
  const reports: HostSessionStates[] = [];
  publisher.subscribe(report => reports.push(report));
  await vi.advanceTimersByTimeAsync(0);
  expect(reports[0]!.states[0]).toMatchObject({ state: 'background' });
  live = [state('open', 'idle', 'claude')];
  await vi.advanceTimersByTimeAsync(500);
  expect(reports.at(-1)!.states[0]).toMatchObject({ state: 'idle' });
});

it('reports a session it remembers a reply of as idle with that reply while neither it nor a catalog holds it, as a dormant chat keeps its last message', async () => {
  let live: HostSessionState[] = [];
  const replies = new Map([['berry', { replyAt: 40, preview: 'PONG164' }], ['open', { replyAt: 50, preview: 'Working.' }], ['thread', { replyAt: 30, preview: 'Shipped.' }]]);
  const publisher = createSessionStatePublisher({ live: () => live, catalogs: () => [{ providerId: 'codex', read: async () => [state('thread', 'running', 'codex', 5)] }],
    replies: session => replies.get(session.nativeSessionId),
    remembered: () => [{ providerId: 'claude', nativeSessionId: 'berry', replyAt: 40 }, { providerId: 'claude', nativeSessionId: 'open', replyAt: 50 }, { providerId: 'codex', nativeSessionId: 'thread', replyAt: 30 }] });
  const reports: HostSessionStates[] = [];
  publisher.subscribe(report => reports.push(report));
  await vi.advanceTimersByTimeAsync(0);
  // What a catalog says wins; a session nothing holds is idle, dated by its reply and not resident.
  expect(reports[0]!.states).toEqual([{ ...state('thread', 'running', 'codex', 5), replyAt: 30, preview: 'Shipped.' },
    { ...state('berry', 'idle', 'claude', 40), replyAt: 40, preview: 'PONG164' }, { ...state('open', 'idle', 'claude', 50), replyAt: 50, preview: 'Working.' }]);
  // Opened, its live state wins and it is resident; let go again, it is the idle chat with its reply it was.
  live = [state('berry', 'running', 'claude')];
  await vi.advanceTimersByTimeAsync(2_000);
  expect(reports[1]).toEqual({ full: false, states: [{ ...open('berry', 'running', 'claude'), replyAt: 40, preview: 'PONG164' }] });
  live = [];
  await vi.advanceTimersByTimeAsync(2_000);
  expect(reports[2]).toEqual({ full: false, states: [{ ...state('berry', 'idle', 'claude', 40), replyAt: 40, preview: 'PONG164' }] });
});

it('sends a change of an open session within half a second', async () => {
  let live = [state('open', 'idle', 'claude')];
  const publisher = createSessionStatePublisher({ live: () => live, catalogs: () => [] });
  const reports: HostSessionStates[] = [];
  publisher.subscribe(report => reports.push(report));
  await vi.advanceTimersByTimeAsync(0);
  live = [state('open', 'running', 'claude')];
  await vi.advanceTimersByTimeAsync(499);
  expect(reports).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(reports.at(-1)).toEqual({ full: false, states: [open('open', 'running', 'claude')] });
});
