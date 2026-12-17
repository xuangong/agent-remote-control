import { expect, it } from 'vitest';
import { readTeamPollDelta, type NativeSessionRef, type TeamPollDelta } from '@orchardworks/agent-remote-protocol';
import { freeze } from 'immer';
import { TeamBroker } from './teams.js';
import { committed, detached } from './drafts.js';
import type { SavedTeam } from './team-delivery.js';

// A Host's Team polls with a cursor. The broker and its committed, frozen state are real; members' current sessions come from `moved`.
function fixture(teams = ['a', 'b']) {
  const seat = (id: string, hostId: string, providerId: string) => ({ id, hostId, providerId, nativeSessionId: `native-${id}`, role: 'requester' as const, name: id, responsibility: '',
    creation: 'ready' as const, activity: 'idle' as const, summary: '', updatedAt: 1 });
  const team = (id: string): SavedTeam => ({ id, operationId: `create-${id}`, revision: 1, source: { hostId: 'mac', providerId: 'codex', nativeSessionId: 'main', title: 'Project' }, title: id, status: 'active',
    members: [seat(`lead-${id}`, 'mac', 'codex'), seat(`work-${id}`, 'win', 'claude')], messages: [], createdAt: 1, updatedAt: 1, link: { assistants: ['lead', 'work'], recent: [] } });
  let state: SavedTeam[] = freeze(teams.map(team), true);
  const moved = new Map<string, string>();
  const make = () => new TeamBroker({
    resolveSession: (hostId, providerId, nativeSessionId): NativeSessionRef => ({ controllerId: hostId, providerId, nativeSessionId: moved.get(nativeSessionId) ?? nativeSessionId }),
    read: () => state, now: () => 100, assertHost: () => {},
    change: async update => { let value!: unknown; state = committed.produce(state, draft => { value = detached(update(draft as SavedTeam[])); }); return value as never; },
    createSeat: async () => { throw new Error('Unexpected seat creation.'); }, assistants: { groups: () => [], capable: () => true } as never });
  let broker = make();
  const poll = async (cursor?: string) => broker.hostCall('win', { action: 'poll', ...(cursor !== undefined ? { cursor } : {}) });
  const delta = async (cursor: string) => readTeamPollDelta(await poll(cursor))!;
  /** What a Host holds after merging the answers it was given, as the Controller does. */
  const held = new Map<string, unknown>();
  const merge = (answer: TeamPollDelta) => { if (answer.full) held.clear(); for (const id of answer.left) held.delete(id); for (const item of answer.teams) held.set((item as { id: string }).id, item); return [...held.values()]; };
  return { poll, delta, merge, moved, presence: (id: string, activity: 'busy' | 'idle') => broker.hostCall('win', { action: 'presence', teamId: id, memberId: `work-${id}`, activity }),
    remove: (id: string) => { state = freeze(state.filter(item => item.id !== id), true); }, restart: () => { broker = make(); } };
}

it('answers a poll without a cursor in full as before, and the first poll with one with every Team', async () => {
  const f = fixture();
  const plain = await f.poll() as Array<{ id: string }>;
  expect(plain.map(team => team.id)).toEqual(['a', 'b']);
  const first = await f.delta('');
  expect(first).toMatchObject({ full: true, left: [] });
  expect(first.teams).toEqual(plain);
});

it('answers a poll with the cursor it gave with only what changed since: nothing, a Team whose seat changed, a Team whose member was handed off', async () => {
  const f = fixture();
  let answer = await f.delta('');
  answer = await f.delta(answer.cursor);
  expect(answer).toEqual({ cursor: expect.any(String), teams: [], left: [] });
  await f.presence('b', 'busy');
  answer = await f.delta(answer.cursor);
  expect(answer.teams.map(team => (team as { id: string }).id)).toEqual(['b']);
  expect(answer.full).toBeUndefined();
  f.moved.set('native-work-a', 'native-successor');
  answer = await f.delta(answer.cursor);
  expect(answer.teams).toEqual([expect.objectContaining({ id: 'a', members: [expect.anything(), expect.objectContaining({ nativeSessionId: 'native-successor' })] })]);
});

it('names a Team that left, and answers a cursor it does not hold (an older one, one from before a restart) in full', async () => {
  const f = fixture();
  const first = await f.delta('');
  const second = await f.delta(first.cursor);
  f.remove('a');
  const third = await f.delta(second.cursor);
  expect(third).toMatchObject({ teams: [], left: ['a'] });
  // An answer that was lost: the Host asks with the cursor before it.
  expect(await f.delta(second.cursor)).toMatchObject({ full: true, left: [], teams: [expect.objectContaining({ id: 'b' })] });
  f.restart();
  expect(await f.delta(third.cursor)).toMatchObject({ full: true, teams: [expect.objectContaining({ id: 'b' })] });
});

it('leaves a Host holding what a full poll would give after every change (item 128)', async () => {
  const f = fixture(['a', 'b', 'c']);
  let cursor = '';
  const step = async () => { const answer = await f.delta(cursor); cursor = answer.cursor; expect(f.merge(answer)).toEqual(await f.poll()); };
  await step();
  await f.presence('a', 'busy'); await step();
  await step();
  f.moved.set('native-work-c', 'native-next'); await step();
  f.remove('b'); await step();
  await f.presence('a', 'idle'); await f.presence('c', 'busy'); await step();
});
