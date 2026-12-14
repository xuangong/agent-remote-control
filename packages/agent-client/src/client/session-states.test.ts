import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSION_STATE_STALE_MS } from '@orchardworks/agent-remote-protocol';
import { SessionStateStore } from './session-states.js';

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(100_000); });
afterEach(() => vi.useRealTimers());

const thread = { hostId: 'host', providerId: 'codex', nativeSessionId: 'thread' };
const frame = (fields: object) => ({ protocolVersion: '1.8.0' as const, type: 'session_states' as const, ...fields });

it('trusts a state while its Host keeps confirming it and reports unknown once it goes unconfirmed', () => {
  const store = new SessionStateStore(), seen: string[] = [];
  store.subscribe(view => seen.push(view.state(thread).state));
  store.apply(frame({ snapshot: true, hosts: [{ hostId: 'host', online: true, confirmedAgeMs: 1_000 }], states: [{ ...thread, state: 'running', updatedAt: 7, ageMs: 5_000 }] }));
  expect(store.view().state(thread)).toEqual({ state: 'running', updatedAt: 7 });
  // The Host confirms all its states again a minute later.
  vi.advanceTimersByTime(60_000);
  store.apply(frame({ hosts: [{ hostId: 'host', online: true, confirmedAgeMs: 0 }] }));
  vi.advanceTimersByTime(SESSION_STATE_STALE_MS - 1);
  expect(store.view().state(thread).state).toBe('running');
  // Listeners learn when it turns unknown, without another frame.
  vi.advanceTimersByTime(2);
  expect(seen.at(-1)).toBe('unknown');
  expect(store.view().state(thread)).toEqual({ state: 'unknown' });
  // A change confirms the session on its own.
  store.apply(frame({ states: [{ ...thread, state: 'idle', ageMs: 0 }] }));
  expect(store.view().state(thread).state).toBe('idle');
});

it('separates offline Hosts, unknown sessions and removed states, and replaces everything on a snapshot', () => {
  const store = new SessionStateStore();
  store.apply(frame({ snapshot: true, hosts: [{ hostId: 'host', online: true, confirmedAgeMs: 0 }, { hostId: 'away', online: false }],
    states: [{ ...thread, state: 'failed', ageMs: 0 }, { ...thread, nativeSessionId: 'other', state: 'idle', ageMs: 0 }] }));
  expect(store.view().state({ ...thread, hostId: 'away' }).state).toBe('offline');
  expect(store.view().state({ ...thread, hostId: 'unseen' }).state).toBe('unknown');
  expect(store.view().state({ ...thread, nativeSessionId: 'missing' }).state).toBe('unknown');
  store.apply(frame({ removed: [thread] }));
  expect(store.view().state(thread).state).toBe('unknown');
  store.apply(frame({ snapshot: true }));
  expect(store.view().state({ ...thread, nativeSessionId: 'other' }).state).toBe('unknown');
});

it("keeps each session's latest reply, also after its state goes away or its Host goes offline", () => {
  const store = new SessionStateStore();
  expect(store.view().reply(thread)).toBeUndefined();
  store.apply(frame({ snapshot: true, hosts: [{ hostId: 'host', online: true, confirmedAgeMs: 0 }], states: [{ ...thread, state: 'idle', ageMs: 0, replyAt: 7, preview: 'Shipped.' }] }));
  expect(store.view().reply(thread)).toEqual({ replyAt: 7, preview: 'Shipped.' });
  // A state without facts keeps the known reply; a newer reply replaces it.
  store.apply(frame({ states: [{ ...thread, state: 'running', ageMs: 0 }] }));
  expect(store.view().reply(thread)).toEqual({ replyAt: 7, preview: 'Shipped.' });
  store.apply(frame({ states: [{ ...thread, state: 'idle', ageMs: 0, replyAt: 9, preview: 'All tests pass.' }] }));
  expect(store.view().reply(thread)).toEqual({ replyAt: 9, preview: 'All tests pass.' });
  store.apply(frame({ hosts: [{ hostId: 'host', online: false }], removed: [thread] }));
  expect(store.view().state(thread).state).toBe('offline');
  expect(store.view().reply(thread)).toEqual({ replyAt: 9, preview: 'All tests pass.' });
  store.apply(frame({ snapshot: true }));
  expect(store.view().reply(thread)?.replyAt).toBe(9);
});

it('tells whether each Host is online as soon as a frame says so', () => {
  const store = new SessionStateStore();
  expect(store.view().host('host')).toBeUndefined();
  store.apply(frame({ snapshot: true, hosts: [{ hostId: 'host', online: true }] }));
  expect(store.view().host('host')).toEqual({ online: true });
  store.apply(frame({ hosts: [{ hostId: 'host', online: false }] }));
  expect(store.view().host('host')).toEqual({ online: false });
  expect(store.view().host('other')).toBeUndefined();
});

it('shows a Host that just dropped as reconnecting until the grace the Relay named is over, and tells listeners when it ends', () => {
  const store = new SessionStateStore(), seen: Array<boolean | undefined> = [];
  store.subscribe(view => seen.push(view.host('host')?.reconnecting));
  store.apply(frame({ snapshot: true, hosts: [{ hostId: 'host', online: false, reconnectingMs: 30_000 }] }));
  expect(store.view().host('host')).toEqual({ online: false, reconnecting: true });
  vi.advanceTimersByTime(29_999);
  expect(store.view().host('host')).toEqual({ online: false, reconnecting: true });
  vi.advanceTimersByTime(2);
  expect(store.view().host('host')).toEqual({ online: false });
  expect(seen.at(-1)).toBeUndefined();
  store.apply(frame({ hosts: [{ hostId: 'host', online: true }] }));
  expect(store.view().host('host')).toEqual({ online: true });
});

it("tells which sessions are resident from the Host's reports, and says nothing while the Host is away or has not confirmed", () => {
  const store = new SessionStateStore();
  const other = { ...thread, nativeSessionId: 'other' }, broken = { ...thread, nativeSessionId: 'broken' };
  expect(store.view().residency(thread)).toBeUndefined();
  store.apply(frame({ snapshot: true, hosts: [{ hostId: 'host', online: true, confirmedAgeMs: 0 }],
    states: [{ ...thread, state: 'idle', ageMs: 0, resident: true }, { ...other, state: 'idle', ageMs: 0 }, { ...broken, state: 'idle', ageMs: 0, openFailure: 'native_unresponsive' }] }));
  expect(store.view().residency(thread)).toEqual({ resident: true });
  expect(store.view().residency(other)).toEqual({ resident: false });
  expect(store.view().residency(broken)).toEqual({ resident: false, openFailure: 'native_unresponsive' });
  // A session the confirmed Host does not list is not open.
  expect(store.view().residency({ ...thread, nativeSessionId: 'unlisted' })).toEqual({ resident: false });
  // A change closes it and another clears the failure; both are heard at once.
  store.apply(frame({ states: [{ ...thread, state: 'idle', ageMs: 0 }, { ...broken, state: 'idle', ageMs: 0, resident: true }] }));
  expect(store.view().residency(thread)).toEqual({ resident: false });
  expect(store.view().residency(broken)).toEqual({ resident: true });
  // Unconfirmed for too long, or away, there is nothing to say.
  vi.advanceTimersByTime(SESSION_STATE_STALE_MS + 1);
  expect(store.view().residency(thread)).toBeUndefined();
  store.apply(frame({ hosts: [{ hostId: 'host', online: false }] }));
  expect(store.view().residency(broken)).toBeUndefined();
});

describe('a conversation this page shows (conversation-column V24, bot-presence P16)', () => {
  const online = (states: object[] = []) => frame({ hosts: [{ hostId: 'host', online: true, confirmedAgeMs: 0 }], states });
  it('is the session\'s state while it is live, and the Relay\'s report speaks again once it is not', () => {
    const store = new SessionStateStore(), heard: string[] = [];
    store.apply(online([{ ...thread, state: 'running', ageMs: 0, resident: true }]));
    store.subscribe(view => heard.push(view.state(thread).state));
    const shown = store.view().open!(thread);
    // A Controller restarted: the live conversation is not live, and the Host says the turn it ran is over.
    shown.live(undefined);
    store.apply(online([{ ...thread, state: 'idle', ageMs: 0 }]));
    expect(store.view().state(thread)).toEqual({ state: 'idle' });
    // Live again, the conversation's own turn speaks at once, before the Host's report of it; a starting turn is a running one.
    shown.live('starting');
    expect(store.view().state(thread)).toEqual({ state: 'running', shown: true });
    shown.live('idle');
    expect(heard.slice(-3)).toEqual(['idle', 'running', 'idle']);
    // The Host's report of an offline Host outranks a conversation that has not noticed yet.
    store.apply(frame({ hosts: [{ hostId: 'host', online: false }] }));
    expect(store.view().state(thread)).toEqual({ state: 'offline' });
    shown.end();
    store.apply(online([{ ...thread, state: 'running', ageMs: 0 }]));
    expect(store.view().state(thread)).toEqual({ state: 'running' });
  });

  it('wakes a dormant session: waking from the show until the Host reports it resident, never dormant meanwhile', () => {
    const store = new SessionStateStore();
    store.apply(online([{ ...thread, state: 'idle', ageMs: 0 }]));
    const shown = store.view().open!(thread);
    expect(store.view().residency(thread)).toEqual({ resident: false, waking: true });
    // Its Host has not confirmed its states for a while: the show still wakes it.
    vi.advanceTimersByTime(SESSION_STATE_STALE_MS + 1);
    expect(store.view().residency(thread)).toEqual({ resident: false, waking: true });
    store.apply(online([{ ...thread, state: 'idle', ageMs: 0, resident: true }]));
    expect(store.view().residency(thread)).toEqual({ resident: true });
    // The owner lets it sleep while it is shown: it is dormant, not waking again.
    store.apply(online([{ ...thread, state: 'idle', ageMs: 0 }]));
    expect(store.view().residency(thread)).toEqual({ resident: false });
    // Its Host goes away and comes back: the show opens it again.
    store.apply(frame({ hosts: [{ hostId: 'host', online: false }] }));
    store.apply(online([{ ...thread, state: 'idle', ageMs: 0 }]));
    expect(store.view().residency(thread)).toEqual({ resident: false, waking: true });
    shown.end();
    expect(store.view().residency(thread)).toEqual({ resident: false });
  });

  it('does not wake a session resident when shown, nor one whose open failed, and counts two conversations of one session', () => {
    const store = new SessionStateStore(), broken = { ...thread, nativeSessionId: 'broken' };
    store.apply(online([{ ...thread, state: 'idle', ageMs: 0, resident: true }, { ...broken, state: 'idle', ageMs: 0, openFailure: 'native_unresponsive' }]));
    const first = store.view().open!(thread), second = store.view().open!(thread), failing = store.view().open!(broken);
    store.apply(online([{ ...thread, state: 'idle', ageMs: 0 }]));
    expect(store.view().residency(thread)).toEqual({ resident: false });
    expect(store.view().residency(broken)).toEqual({ resident: false, openFailure: 'native_unresponsive' });
    first.end(); first.end();
    first.live('running');
    expect(store.view().state(thread).shown).toBeUndefined();
    second.live('running');
    expect(store.view().state(thread)).toEqual({ state: 'running', shown: true });
    second.end(); failing.end();
    expect(store.view().state(thread)).toEqual({ state: 'idle' });
  });
});
