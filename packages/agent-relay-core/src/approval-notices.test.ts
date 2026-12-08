import { describe, expect, it } from 'vitest';
import { parseTaskInputs, type Team, type WindowGroup } from '@orchardworks/agent-remote-protocol';
import { TeamBroker } from './teams.js';
import { committed, detached } from './drafts.js';
import type { SavedTeam } from './team-delivery.js';
import { APPROVAL_SETTLE_MS } from './tasks.js';

// A sub-session's pending approval, as its bot hears of it: through the broker's real records and the Host's poll. The groups and the Host are stubs.
const ids = { chief: 'b_' + '1'.repeat(32) };
const group = () => ({ window: { id: 'g', title: 'g', revision: 1, views: [{ id: 'v-chief', placement: 'primary', binding: { hostId: 'mac', providerId: 'codex', nativeSessionId: 'chief', title: 'chief' } }] },
  bots: { rank: 'm', members: { 'v-chief': { botId: ids.chief, name: 'Chief' } } } }) as unknown as WindowGroup;

function fixture() {
  let state: SavedTeam[] = [], now = 1_000_000;
  const broker = new TeamBroker({
    resolveSession: (hostId, providerId, nativeSessionId) => ({ controllerId: hostId, providerId, nativeSessionId }),
    read: () => state, now: () => now, assertHost: () => {},
    change: async update => { let result: unknown; state = committed.produce(state, draft => { result = structuredClone(detached(update(draft))); }); return result as never; },
    createSeat: async (_, seat) => ({ ...seat.member, creation: 'ready', activity: 'idle', nativeSessionId: seat.member.nativeSessionId ?? `worker-${seat.member.id}` }),
    tasks: { capable: () => true, assertHost: () => {} },
    assistants: { groups: () => [group()], capable: () => true },
  });
  const chief = { providerId: 'codex', nativeSessionId: 'chief' };
  const sub = () => state.find(team => team.task)!;
  const call = (action: string, extra: Record<string, unknown> = {}) => broker.hostCall('mac', { action, owner: chief, ...extra } as never) as Promise<Record<string, any>>;
  const presence = (interaction?: string) => broker.hostCall('mac', { action: 'presence', teamId: sub().id, memberId: sub().members[0]!.id, activity: 'busy', ...(interaction ? { interaction } : {}) } as never);
  /** What the Host is given for the bot's seat of the sub-session when it polls: the frames of the queued inputs. */
  const polled = async () => {
    const teams = await broker.hostCall('mac', { action: 'poll' } as never) as Team[];
    const team = teams.find(entry => entry.id === sub().id)!;
    return team.messages.filter(message => message.to === team.members[1]!.id && message.status === 'queued').flatMap(message => parseTaskInputs(message.text) ?? []);
  };
  /** Everything queued so far reached its seat. */
  const deliver = () => { state = committed.produce(state, draft => { for (const team of draft) for (const message of team.messages) if (message.status === 'queued') { message.status = 'accepted'; message.acceptance = 'started'; } }); };
  return { call, presence, polled, deliver, sub, advance: (ms: number) => { now += ms; }, now: () => now };
}

async function started() {
  const f = fixture();
  await f.call('create_sub_session', { operationId: 'op', name: 'Collect logs', prompt: 'Do it.' });
  f.deliver();
  return f;
}

describe('a sub-session\'s pending approval, as its bot hears of it', () => {
  it('does not tell the bot of a request that clears within the settle window, and withdraws the notice', async () => {
    const f = await started();
    await f.presence('Allow edits in /repo?');
    expect(await f.polled()).toEqual([]);
    f.advance(APPROVAL_SETTLE_MS - 1);
    expect(await f.polled()).toEqual([]);
    // The worktree folder rule approves it on its own.
    await f.presence();
    f.advance(APPROVAL_SETTLE_MS);
    expect(await f.polled()).toEqual([]);
    expect(f.sub().messages.filter(message => message.to === f.sub().members[1]!.id && message.status !== 'canceled')).toEqual([]);
    expect(f.sub().task).toMatchObject({ state: 'working' });
  });

  it('tells the bot of a request still pending after the settle window, and marks it resolved, without a turn of its own, when it clears', async () => {
    const f = await started();
    await f.presence('Run rm -rf build?');
    f.advance(APPROVAL_SETTLE_MS);
    expect(await f.polled()).toEqual([expect.objectContaining({ kind: 'needs_you', body: 'Run rm -rf build?' })]);
    f.deliver();
    await f.presence();
    // The resolution waits for the bot's next input; it starts no turn by itself.
    expect(await f.polled()).toEqual([]);
    const resolved = f.sub().messages.filter(message => message.to === f.sub().members[1]!.id && message.status === 'queued');
    expect(resolved.flatMap(message => parseTaskInputs(message.text) ?? [])).toEqual([expect.objectContaining({ kind: 'resolved', body: expect.stringContaining('Run rm -rf build?') })]);
    expect(resolved[0]!.ack).toBe(true);
  });

  it('shows a pending approval in get_sub_session_status: its summary and since when', async () => {
    const f = await started();
    const since = f.now();
    await f.presence('Run npm publish?');
    f.advance(5_000);
    const [listed] = (await f.call('get_sub_session_status')).sub_sessions;
    expect(listed).toMatchObject({ lifecycle: 'needs_you', pending_approval: { summary: 'Run npm publish?', since_ms: since, waiting_for_ms: 5_000 } });
    await f.presence();
    expect((await f.call('get_sub_session_status')).sub_sessions[0]).not.toHaveProperty('pending_approval');
  });
});
