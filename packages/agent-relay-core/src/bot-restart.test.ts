import { describe, expect, it } from 'vitest';
import { parseTaskInputs, type WindowGroup } from '@orchardworks/agent-remote-protocol';
import { TeamBroker } from './teams.js';
import { committed, detached } from './drafts.js';
import type { SavedTeam } from './team-delivery.js';

// A Controller restart ended a standing bot's turn or background work (sub-session results R9), through the broker's real Teams. Chief leads Tracker;
// Scribe stands apart. The Hosts are stubs.
const ids = { chief: 'b_' + '1'.repeat(32), tracker: 'b_' + '2'.repeat(32), scribe: 'b_' + '3'.repeat(32) };
const group = () => ({ window: { id: 'g', title: 'g', revision: 1, views: ['chief', 'tracker', 'scribe'].map(id => ({ id, placement: 'primary', binding: { hostId: 'mac', providerId: 'claude', nativeSessionId: id, title: id } })) },
  bots: { rank: 'm', members: { chief: { botId: ids.chief, name: 'Chief' }, tracker: { botId: ids.tracker, name: 'Tracker', chief: ids.chief }, scribe: { botId: ids.scribe, name: 'Scribe' } } } }) as unknown as WindowGroup;
const AT = Date.UTC(2026, 11, 10, 11, 0);

async function fixture() {
  let state: SavedTeam[] = [], now = AT + 5_000, workers = 0;
  const broker = new TeamBroker({
    resolveSession: (hostId, providerId, nativeSessionId) => ({ controllerId: hostId, providerId, nativeSessionId }),
    read: () => state, now: () => ++now, assertHost: () => {},
    change: async update => { let result: unknown; state = committed.produce(state, draft => { result = structuredClone(detached(update(draft))); }); return result as never; },
    createSeat: async (_, seat) => ({ ...seat.member, creation: 'ready', activity: 'idle', cwd: '/repo', ...(seat.member.nativeSessionId ? {} : { nativeSessionId: `worker-${++workers}` }) }),
    tasks: { capable: () => true, assertHost: () => {} },
    assistants: { groups: () => [group()], capable: () => true },
  });
  const as = (id: string) => ({ providerId: 'claude', nativeSessionId: id });
  const call = (action: Record<string, unknown>) => broker.hostCall('mac', action as never) as Promise<any>;
  /** What each bot's session is given next, parsed. */
  const queued = (id: string) => state.find(team => team.inbox?.botId === id)?.messages.filter(message => message.status === 'queued').flatMap(message => parseTaskInputs(message.text) ?? []).filter(input => input.kind !== 'standing') ?? [];
  return { as, call, queued, subs: () => state.filter(team => team.task) };
}

describe('a standing bot whose Controller restarted', () => {
  it('is woken with what ended and since when, and its chief is told by a message from it', async () => {
    const f = await fixture();
    expect(await f.call({ action: 'bot_restarted', owner: f.as('tracker'), at: AT, turn: true, background: 2 })).toEqual({ told: true });
    const [notice] = f.queued(ids.tracker);
    expect(notice).toEqual({ kind: 'restarted', since: '2026-12-10T11:00Z', body: expect.stringContaining('your running turn and 2 background tasks (background commands, monitors, subagents) ended with its earlier run') });
    const queuedFor = (await f.call({ action: 'bot_restarted', owner: f.as('tracker'), at: AT, turn: true, background: 2 }), f.queued(ids.tracker));
    // It is woken: the notice is no acknowledgement that waits for another input.
    expect(queuedFor.filter(input => input.kind === 'restarted')).toHaveLength(1);
    expect(f.queued(ids.chief)).toEqual([expect.objectContaining({ kind: 'assistant', from: 'Tracker', body: expect.stringContaining('my running turn and 2 background tasks of mine ended with its earlier run. I was told to resume.') })]);
  });

  it('tells no chief when it has none, and nothing when nothing ran', async () => {
    const f = await fixture();
    await f.call({ action: 'bot_restarted', owner: f.as('scribe'), at: AT, turn: false, background: 1 });
    expect(f.queued(ids.scribe)).toEqual([expect.objectContaining({ kind: 'restarted', body: expect.stringContaining('your 1 background task') })]);
    expect(f.queued(ids.chief)).toEqual([]);
    expect(await f.call({ action: 'bot_restarted', owner: f.as('chief'), at: AT, turn: false, background: 0 })).toEqual({ told: false });
    expect(f.queued(ids.chief)).toEqual([]);
  });

  it('is refused for a sub-session, which reports with sub_restarted', async () => {
    const f = await fixture();
    await f.call({ action: 'create_sub_session', owner: f.as('chief'), operationId: 's1', name: 'Build', prompt: 'Build it.' });
    await expect(f.call({ action: 'bot_restarted', owner: f.as('worker-1'), at: AT, turn: true, background: 0 })).rejects.toThrow(/sub-session/);
  });
});
