import { expect, it } from 'vitest';
import { parseTaskInputs, taskView, type TeamSeat, type WindowGroup } from '@orchardworks/agent-remote-protocol';
import { SUB_SESSION_START_DEADLINE_MS, TeamBroker } from './teams.js';
import { committed, detached } from './drafts.js';
import type { SavedTeam } from './team-delivery.js';

// A bot starts a sub-session while its Host cannot take seats (an overloaded Relay, a dropped uplink). The broker and its records are real;
// the Host is a stub whose seat calls fail until it answers again, and that never creates a seat's session twice.
const chief = 'b_' + '1'.repeat(32);
const group = { window: { id: 'g', title: 'g', revision: 1, views: [{ id: 'v-chief', placement: 'primary', binding: { hostId: 'mac', providerId: 'codex', nativeSessionId: 'chief', title: 'chief' } }] },
  bots: { rank: 'm', members: { 'v-chief': { botId: chief, name: 'Chief' } } } } as unknown as WindowGroup;

function fixture() {
  let state: SavedTeam[] = [], now = 1_000;
  const host = { holdAfterOwner: false, held: false, refusing: true as boolean, reason: 'Team request timed out; query its operation before retrying.', calls: [] as TeamSeat['member']['role'][], created: new Set<string>() };
  const broker = new TeamBroker({
    resolveSession: (hostId, providerId, nativeSessionId) => ({ controllerId: hostId, providerId, nativeSessionId }),
    held: () => host.held, read: () => state, now: () => now, assertHost: () => {},
    change: async update => { let result: unknown; state = committed.produce(state, draft => { result = structuredClone(detached(update(draft))); }); return result as never; },
    async createSeat(_, seat) {
      host.calls.push(seat.member.role);
      if (host.refusing) throw new Error(host.reason);
      // The Host answers a seat it made before with the same session.
      host.created.add(seat.member.id);
      if (host.holdAfterOwner && seat.member.role === 'requester') host.held = true;
      return { ...seat.member, creation: 'ready', activity: 'idle', nativeSessionId: seat.member.nativeSessionId ?? `worker-${seat.member.id}` };
    },
    tasks: { capable: () => true, assertHost: () => {} },
    assistants: { groups: () => [group], capable: () => true },
  });
  const sub = () => state.find(team => team.task)!;
  const restoreWaiting = () => {
    state = committed.produce(state, draft => {
      const task = draft.find(team => team.task)!.task!;
      task.state = 'needs_input';
      task.waiting = { since: now, reason: 'input_unknown', text: 'Whether the sub-session started is unknown.' };
    });
  };
  const poll = async () => { await broker.hostCall('mac', { action: 'poll' }); for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve)); };
  const start = () => broker.hostCall('mac', { action: 'create_sub_session', owner: { providerId: 'codex', nativeSessionId: 'chief' }, operationId: 'op', name: 'Collect logs', prompt: 'Do it.' } as never) as Promise<{ message: string; status: string }>;
  return { broker, host, sub, poll, start, restoreWaiting, advance(ms: number) { now += ms; }, state: () => state };
}

it('starts a sub-session whose owner seat the Host could not take once the Host answers, and names the real reason meanwhile (item 128)', async () => {
  const f = fixture();
  const created = await f.start();
  expect(created.message).toContain('your own session\'s seat is not ready (Team request timed out');
  expect(created.message).toContain('starts by itself');
  expect(taskView(f.sub()).state).toBe('queued');
  await f.poll(); // the first poll after the start reads which seats wait
  f.host.refusing = false;
  await f.poll(); // before the backoff passed nothing is asked again
  expect(f.sub().members.map(member => member.creation)).not.toContain('ready');
  f.advance(5_000);
  await f.poll();
  expect(f.sub().members.map(member => member.creation)).toEqual(['ready', 'ready']);
  expect(taskView(f.sub()).state).toBe('working');
  // Each seat was created once; the owner's binds before the worker's.
  expect([...f.host.created]).toHaveLength(2);
  expect(f.host.calls.slice(-2)).toEqual(['requester', 'leader']);
});

it('does not provision a pending seat while its Host is held for maintenance', async () => {
  const f = fixture();
  await f.start();
  const calls = f.host.calls.length;
  f.host.held = true;
  f.host.refusing = false;
  await f.poll();
  f.advance(10_000);
  await f.poll();
  expect(f.host.calls).toHaveLength(calls);
  f.host.held = false;
  await f.poll();
  expect(f.sub().members.map(member => member.creation)).toEqual(['ready', 'ready']);
});

it('rechecks the fence between binding the owner and creating the worker', async () => {
  const f = fixture();
  f.host.holdAfterOwner = true;
  f.host.refusing = false;
  await f.start();
  await f.poll();
  expect(f.host.calls).toEqual(['requester']);
  f.host.held = false;
  await f.poll();
  expect(f.host.calls).toEqual(['requester', 'leader']);
});

it('leaves a legacy seat waiting for inspection when its creation outcome was already uncertain', async () => {
  const f = fixture();
  await f.start();
  f.restoreWaiting();
  const calls = f.host.calls.length;
  f.host.refusing = false;
  await f.poll();
  f.advance(10_000);
  await f.poll();
  expect(f.host.calls).toHaveLength(calls);
  expect(f.sub().task?.waiting?.reason).toBe('input_unknown');
});

it('backs off between tries, three times longer each time (item 128)', async () => {
  const f = fixture();
  await f.start();
  await f.poll();
  const tries = () => f.host.calls.length;
  const at = [tries()];
  for (const ms of [5_000, 15_000, 45_000]) { f.advance(ms - 1); await f.poll(); at.push(tries()); f.advance(1); await f.poll(); at.push(tries()); }
  // Each wait shorter than the backoff asks nothing; reaching it asks once.
  expect(at.slice(1).map((value, index) => value - at[index]!)).toEqual([0, 1, 0, 1, 0, 1]);
});

it('a sub-session that has not started by its deadline waits for its bot or the person with the Host\'s reason, never "starting" for ever (item 128)', async () => {
  const f = fixture();
  f.host.reason = 'Provider is unavailable on this Host.';
  await f.start();
  await f.poll();
  f.advance(SUB_SESSION_START_DEADLINE_MS);
  await f.poll();
  expect(f.sub().task).toMatchObject({ state: 'needs_input', waiting: { reason: 'input_unknown', text: 'The sub-session did not start: Provider is unavailable on this Host.' } });
  const tries = f.host.calls.length;
  f.advance(600_000); await f.poll();
  expect(f.host.calls.length).toBe(tries);
});

it('an unknown delivery to a running sub-session is not a question for the person: the bot is told and the sub-session keeps its state (item 128)', async () => {
  const f = fixture();
  f.host.refusing = false;
  await f.start();
  const team = f.sub(), worker = team.members[0]!, brief = team.messages[0]!;
  await f.broker.hostCall('mac', { action: 'claim', teamId: team.id, memberId: worker.id, messageId: brief.id });
  await f.broker.hostCall('mac', { action: 'settle', teamId: team.id, memberId: worker.id, messageId: brief.id, outcome: 'unknown', error: 'Controller restarted after dispatch began.' });
  expect(f.sub().task!.state).not.toBe('needs_input');
  expect(f.sub().task!.waiting).toBeUndefined();
  const toBot = f.sub().messages.filter(message => message.to === f.sub().members[1]!.id).flatMap(message => parseTaskInputs(message.text) ?? []);
  expect(toBot).toEqual([expect.objectContaining({ kind: 'message', body: expect.stringContaining('read_sub_session') })]);
  expect(toBot.some(input => input.kind === 'needs_you')).toBe(false);
});
