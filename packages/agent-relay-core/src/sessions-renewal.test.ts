import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { gatewayCookieName } from './auth.js';
import type { HostedAuthenticationProvider } from './auth-provider.js';
import { createHostedSessions } from './sessions.js';
import { createRelayState, emptyRelayState, type HostedRelayState } from './state.js';

const auth = { origin: 'https://relay.example', issuer: 'https://gateway.example', secret: 'portable-relay-secret-01234567890123456789' };
const namespace = (subject: string) => createHash('sha256').update(JSON.stringify([auth.issuer, subject])).digest('hex');
/** The stored hash of the browser token `token-<index>`. */
const hashOf = (index: number) => createHash('sha256').update(`token-${index}`).digest('hex');

type Answer = Awaited<ReturnType<HostedAuthenticationProvider['renew']>>;
const active = (): Answer => ({ status: 'active', subject: 'alice', validUntil: Date.now() + 120_000, expiresAt: Date.now() + 3_600_000 });
/** A request of the browser holding `token-<index>`. */
const browser = (index: number) => new Request(auth.origin + '/v1/windows', { headers: { cookie: `${gatewayCookieName(auth.origin, 'session')}=token-${index}` } });

/** A Relay over `initial` with a store that keeps every commit, and an authority that answers per continuation. */
function relayOver(initial: HostedRelayState, answer: (continuation: string) => Answer | Promise<Answer>) {
  const commits: HostedRelayState[] = [];
  const state = createRelayState(auth, { initial, async commit(value) { commits.push(value); } }, () => {}, () => {});
  const asked: string[] = [];
  const provider: HostedAuthenticationProvider = {
    persistent: () => true, legacy: () => undefined, userStatus: async () => ({ status: 'denied' }),
    renew: async grant => { asked.push(grant.continuation!); return answer(grant.continuation!); },
  };
  return { state, commits, asked, sessions: createHostedSessions(auth, state, true, provider) };
}
/** A Relay with `count` signed-in browser sessions of alice (`session-<index>`), a store that counts commits, and an authority that answers per continuation. */
function relayWithSessions(count: number, answer: (continuation: string) => Answer | Promise<Answer>) {
  const now = Date.now(), sessionExpiresAt = now + 3_600_000;
  const initial = emptyRelayState(auth);
  initial.sessions = Array.from({ length: count }, (_, index) => ({ hash: hashOf(index), id: `session-${index}`, sessionExpiresAt, authorityConfirmedAt: now - 1000,
    grant: { subject: 'alice', namespace: namespace('alice'), ticket: 'ticket', nonce: 'n'.repeat(43), continuation: `continuation-${index}`, expiresAt: now + 60_000, sessionExpiresAt } }));
  return { ...relayOver(initial, answer), initial, now };
}
/** An authority whose answers wait until `answer()`; `asked` resolves once it has been asked `count` times. */
function heldAuthority(count: number) {
  let release!: () => void, reached!: () => void;
  const released = new Promise<void>(resolve => { release = resolve; });
  const asked = new Promise<void>(resolve => { reached = resolve; });
  let calls = 0;
  return { asked, answer: release, renew: async (): Promise<Answer> => { if (++calls === count) reached(); await released; return active(); } };
}

it('renews every signed-in session with one commit for the group, not one commit per session', async () => {
  const validUntil = Date.now() + 120_000;
  const { state, commits, asked, sessions, now } = relayWithSessions(40, continuation => continuation === 'continuation-7' ? { status: 'denied' }
    : { status: 'active', subject: 'alice', validUntil, expiresAt: Date.now() + 3_600_000, profile: { name: 'Alice' } });
  await sessions.refreshAll();
  expect(asked).toHaveLength(40);
  expect(commits).toHaveLength(1);
  // The answers all reach the state: leases extended and confirmed, the denied session signed out.
  const saved = state.read().sessions;
  expect(saved).toHaveLength(39);
  expect(saved.some(record => record.hash === hashOf(7))).toBe(false);
  for (const record of saved) {
    expect(record.grant.expiresAt).toBe(validUntil);
    expect(record.grant.profile).toEqual({ name: 'Alice' });
    expect(record.authorityConfirmedAt).toBeGreaterThanOrEqual(now);
  }
});

it('commits a large Relay once per group of 64 sessions', async () => {
  const { commits, sessions } = relayWithSessions(150, () => ({ status: 'active', subject: 'alice', validUntil: Date.now() + 120_000, expiresAt: Date.now() + 3_600_000 }));
  await sessions.refreshAll();
  expect(commits).toHaveLength(3);
});

it('keeps sessions within the outage grace when the authority is unreachable, and commits nothing when no session changes', async () => {
  const reachable = relayWithSessions(6, () => ({ status: 'unavailable' }));
  await reachable.sessions.refreshAll();
  // Confirmed a second ago: the grace keeps every lease, in one commit.
  expect(reachable.commits).toHaveLength(1);
  expect(reachable.state.read().sessions).toHaveLength(6);

  const lapsed = relayWithSessions(6, () => ({ status: 'unavailable' }));
  await lapsed.state.mutate(draft => { for (const record of draft.sessions) record.authorityConfirmedAt = 1; });
  lapsed.commits.splice(0);
  await lapsed.sessions.refreshAll();
  expect(lapsed.commits).toHaveLength(0);
});

it('a request whose session is being renewed waits for its group and gets the answer, without asking the authority again', async () => {
  let release!: () => void;
  const answered = new Promise<void>(resolve => { release = resolve; });
  const validUntil = Date.now() + 120_000;
  const { asked, sessions, commits } = relayWithSessions(4, () => ({ status: 'active', subject: 'alice', validUntil, expiresAt: Date.now() + 3_600_000 }));
  // The group asks its first batch only after this gate opens, so the request arrives while the group is in progress.
  const round = sessions.refreshAll(() => answered);
  const request = new Request(auth.origin + '/v1/windows', { headers: { cookie: `${gatewayCookieName(auth.origin, 'session')}=token-2` } });
  const authenticated = sessions.authenticate(request, true);
  release();
  const [result] = await Promise.all([authenticated, round]);
  expect(result.grant?.expiresAt).toBe(validUntil);
  expect(asked).toHaveLength(4);
  // The group's commit, and the request's own record of when the browser was last seen.
  expect(commits.length).toBeLessThanOrEqual(2);
});

it('a Relay that stops after the authority answered but before the group was committed asks again after its restart, and the browser stays signed in', async () => {
  const held = heldAuthority(3);
  const first = relayWithSessions(3, held.renew);
  const round = first.sessions.refreshAll();
  await held.asked;
  // The Relay stops while the answers are on their way: nothing of the group is committed.
  first.sessions.close(); await first.state.close();
  held.answer();
  await round;
  expect(first.commits).toHaveLength(0);
  // It starts again from what it saved, which still holds every session, and the lease is confirmed again before it is trusted.
  const restarted = relayOver(first.initial, active);
  const result = await restarted.sessions.authenticate(browser(1));
  expect(restarted.asked).toEqual(['continuation-1']);
  expect(result.grant?.subject).toBe('alice');
  expect(restarted.state.read().sessions).toHaveLength(3);
});

it('a session revoked while its group waits for the authority stays revoked: the renewal does not bring it back', async () => {
  const held = heldAuthority(3);
  const { sessions, state } = relayWithSessions(3, held.renew);
  const round = sessions.refreshAll();
  await held.asked;
  expect(await sessions.revoke('alice', 'session-1', browser(0))).toMatchObject({ found: true, current: false });
  held.answer();
  await round;
  expect(state.read().sessions.map(record => record.id)).toEqual(['session-0', 'session-2']);
  expect(await sessions.authenticate(browser(1))).toEqual({});
  // The others were renewed by the group.
  expect(state.read().sessions.every(record => record.authorityConfirmedAt! >= Date.now() - 1000)).toBe(true);
});
