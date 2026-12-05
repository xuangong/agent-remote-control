import { afterEach, beforeEach, expect, it, vi } from 'vitest';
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
