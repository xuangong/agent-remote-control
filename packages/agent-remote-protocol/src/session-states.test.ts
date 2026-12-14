import { expect, it } from 'vitest';
import { decodeRemoteHostUplinkMessage } from './remote-host-uplink.js';
import { SESSION_PREVIEW_LENGTH, SESSION_PREVIEW_MAX_LENGTH, SESSION_STATE_LIMIT, sessionStateWithBackground } from './session-states.js';

const report = (fields: Record<string, unknown>) => JSON.stringify({ uplinkVersion: 2, type: 'session_states', full: false, states: [], ...fields });

it('accepts bounded Host session state reports carrying only identities, states and update times', () => {
  const state = { providerId: 'codex', nativeSessionId: 'thread', state: 'running', updatedAt: 1 };
  expect(decodeRemoteHostUplinkMessage(report({ full: true, states: [state] })).status).toBe('ok');
  expect(decodeRemoteHostUplinkMessage(report({ removed: [{ providerId: 'claude', nativeSessionId: 'gone' }] })).status).toBe('ok');
  // A state a later Controller adds reads as idle at the Relay.
  expect(decodeRemoteHostUplinkMessage(report({ states: [{ ...state, state: 'hibernating' }] }))).toMatchObject({ status: 'ok', value: { states: [{ ...state, state: 'idle' }] } });
  for (const invalid of [{ states: [{ ...state, title: 'Secret plan' }] },
    { states: Array.from({ length: SESSION_STATE_LIMIT + 1 }, (_, index) => ({ ...state, nativeSessionId: `thread-${index}` })) }]) {
    expect(decodeRemoteHostUplinkMessage(report(invalid)).status).toBe('rejected');
  }
});

it('lets the Relay acknowledge session states, reply facts with them, and the background state, when it registers a Host', () => {
  const registered = { uplinkVersion: 2, type: 'registered', sessionStates: 1, hostId: 'host', heartbeat: { intervalMs: 20_000, timeoutMs: 10_000 } };
  expect(decodeRemoteHostUplinkMessage(JSON.stringify(registered)).status).toBe('ok');
  expect(decodeRemoteHostUplinkMessage(JSON.stringify({ ...registered, sessionStates: 2 })).status).toBe('ok');
  expect(decodeRemoteHostUplinkMessage(JSON.stringify({ ...registered, sessionStates: 3 })).status).toBe('ok');
  expect(decodeRemoteHostUplinkMessage(JSON.stringify({ ...registered, sessionStates: 4 })).status).toBe('rejected');
});

it("carries a session's latest reply time and a bounded plain preview of it", () => {
  const state = { providerId: 'codex', nativeSessionId: 'thread', state: 'idle', updatedAt: 1, replyAt: 2, preview: 'Done: the release notes are ready.' };
  expect(decodeRemoteHostUplinkMessage(report({ states: [state] })).status).toBe('ok');
  expect(decodeRemoteHostUplinkMessage(report({ states: [{ ...state, preview: 'x'.repeat(SESSION_PREVIEW_MAX_LENGTH) }] })).status).toBe('ok');
  expect(SESSION_PREVIEW_LENGTH).toBeLessThan(SESSION_PREVIEW_MAX_LENGTH);
  for (const invalid of [{ ...state, preview: '' }, { ...state, preview: 'x'.repeat(SESSION_PREVIEW_MAX_LENGTH + 1) }, { ...state, replyAt: -1 }, { ...state, replyAt: 1.5 }]) {
    expect(decodeRemoteHostUplinkMessage(report({ states: [invalid] })).status).toBe('rejected');
  }
});

it('carries a session whose turn ended while its background work runs as background (conversation-column V28)', () => {
  expect(decodeRemoteHostUplinkMessage(report({ states: [{ providerId: 'claude', nativeSessionId: 'thread', state: 'background' }] })).status).toBe('ok');
});

it('reads a quiet session with a running background task as background, and nothing else differently', () => {
  const running = [{ status: 'completed' as const }, { status: 'running' as const }], ended = [{ status: 'failed' as const }, { status: 'stopped' as const }];
  expect(sessionStateWithBackground('idle', running)).toBe('background');
  expect(sessionStateWithBackground('idle', ended)).toBe('idle');
  expect(sessionStateWithBackground('idle', undefined)).toBe('idle');
  for (const state of ['running', 'starting', 'waiting', 'failed', 'closed'] as const) expect(sessionStateWithBackground(state, running)).toBe(state);
});
