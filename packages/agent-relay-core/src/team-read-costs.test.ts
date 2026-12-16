import { expect, it } from 'vitest';
import type { NativeSessionRef } from '@orchardworks/agent-remote-protocol';
import { freeze } from 'immer';
import { TeamBroker } from './teams.js';
import { committed, detached } from './drafts.js';
import type { SavedTeam } from './team-delivery.js';

/**
 * A Team in committed state as the Relay keeps it: every change is copy-on-write and frozen, and each change it is asked for is counted, changed or not. Members'
 * current sessions come from `moved`, which a handoff changes without changing the Team.
 */
function fixture() {
  const seat = (id: string, hostId: string, providerId: string) => ({ id, hostId, providerId, nativeSessionId: `native-${id}`, role: 'requester' as const, name: id, responsibility: '',
    creation: 'ready' as const, activity: 'idle' as const, summary: '', updatedAt: 1 });
  const team: SavedTeam = { id: 'team', operationId: 'create', revision: 1, source: { hostId: 'mac', providerId: 'codex', nativeSessionId: 'main', title: 'Project' }, title: 'Team', status: 'active',
    members: [seat('lead', 'mac', 'codex'), seat('work', 'win', 'claude')], messages: [], createdAt: 1, updatedAt: 1, link: { assistants: ['lead', 'work'], recent: [] } };
  let state: SavedTeam[] = freeze([team], true), now = 100, commits = 0;
  const moved = new Map<string, string>();
  const broker = new TeamBroker({
    resolveSession: (hostId, providerId, nativeSessionId): NativeSessionRef => ({ controllerId: hostId, providerId, nativeSessionId: moved.get(nativeSessionId) ?? nativeSessionId }),
    read: () => state, now: () => now, assertHost: () => {},
    change: async update => { let value!: unknown; commits++; const next = committed.produce(state, draft => { value = detached(update(draft as SavedTeam[])); }); state = next; return value as never; },
    createSeat: async () => { throw new Error('Unexpected seat creation.'); }, assistants: { groups: () => [], capable: () => true } as never });
  const presence = (activity: 'busy' | 'idle', hostId = 'win') => broker.hostCall(hostId, { action: 'presence', teamId: 'team', memberId: 'work', activity });
  return { broker, presence, moved, read: () => state, commits: () => commits, tick: () => { now += 1000; } };
}
const all = () => true;

it('answers a presence report that changes nothing without a commit, and commits one that changes the seat', async () => {
  const f = fixture();
  await expect(f.presence('busy')).resolves.toBe('active');
  expect(f.commits()).toBe(1);
  const committedTeam = f.read()[0];
  f.tick();
  await expect(f.presence('busy')).resolves.toBe('active');
  await expect(f.presence('busy')).resolves.toBe('active');
  expect(f.commits()).toBe(1);
  expect(f.read()[0]).toBe(committedTeam);
  await f.presence('idle');
  expect(f.commits()).toBe(2);
  expect(f.read()[0]!.members[1]!.activity).toBe('idle');
});

it('refuses a presence report from a Host that does not hold the seat, changed or not', async () => {
  const f = fixture();
  await expect(f.presence('idle', 'mac')).rejects.toThrow('registered');
  await expect(f.presence('busy', 'mac')).rejects.toThrow('registered');
  expect(f.read()[0]!.members[1]!.activity).toBe('idle');
});

it('gives the same Teams list again while nothing changed, and a new one after a change or a handoff', async () => {
  const f = fixture();
  const first = f.broker.clientTeamsBody(all);
  expect(JSON.parse(first)).toEqual({ teams: [f.broker.readForClient('team')] });
  expect(f.broker.clientTeamsBody(all)).toBe(first);
  await f.presence('busy');
  const changed = f.broker.clientTeamsBody(all);
  expect(JSON.parse(changed).teams[0].members[1].activity).toBe('busy');
  // A handoff moves the worker's role to another session; the Team itself is unchanged.
  f.moved.set('native-work', 'native-successor');
  const handedOff = JSON.parse(f.broker.clientTeamsBody(all));
  expect(handedOff.teams[0].members[1].nativeSessionId).toBe('native-successor');
  expect(handedOff).toEqual({ teams: [f.broker.readForClient('team')] });
  // A reader who may see no Team reads an empty list, and the owner's list is not reused for them.
  expect(JSON.parse(f.broker.clientTeamsBody(() => false))).toEqual({ teams: [] });
  expect(JSON.parse(f.broker.clientTeamsBody(all)).teams).toHaveLength(1);
});

it('a projection read from the shared cache cannot be changed by its reader', () => {
  const f = fixture();
  const team = f.broker.readForClient('team');
  expect(() => { (team.link as { assistants: string[] }).assistants.push('intruder'); }).toThrow();
  expect(f.broker.readForClient('team').link?.assistants).toEqual(['lead', 'work']);
});
