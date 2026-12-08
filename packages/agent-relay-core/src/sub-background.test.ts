import { describe, expect, it } from 'vitest';
import { SUB_BACKGROUND_MAX_MS, parseTaskInputs, taskView, type WindowGroup } from '@orchardworks/agent-remote-protocol';
import { TeamBroker } from './teams.js';
import { committed, detached } from './drafts.js';
import type { SavedTeam } from './team-delivery.js';

// A sub-session whose turn ends while background work it started still runs (coordination gaps design 5). The groups and the Hosts are stubs.
const ids = { chief: 'b_' + '1'.repeat(32) };
const group = () => ({ window: { id: 'g', title: 'g', revision: 1, views: [{ id: 'v1', placement: 'primary', binding: { hostId: 'mac', providerId: 'claude', nativeSessionId: 'chief', title: 'chief' } }] },
  bots: { rank: 'm', members: { v1: { botId: ids.chief, name: 'Chief' } } } }) as unknown as WindowGroup;

async function fixture() {
  let state: SavedTeam[] = [], now = 1_000_000, workers = 0;
  const broker = new TeamBroker({
    resolveSession: (hostId, providerId, nativeSessionId) => ({ controllerId: hostId, providerId, nativeSessionId }),
    read: () => state, now: () => now, assertHost: () => {},
    change: async update => { let result: unknown; state = committed.produce(state, draft => { result = structuredClone(detached(update(draft))); }); return result as never; },
    createSeat: async (_, seat) => ({ ...seat.member, creation: 'ready', activity: 'idle', cwd: '/repo', ...(seat.member.nativeSessionId ? {} : { nativeSessionId: `worker-${++workers}` }) }),
    tasks: { capable: () => true, assertHost: () => {} },
    assistants: { groups: () => [group()], capable: () => true },
  });
  await broker.hostCall('mac', { action: 'create_sub_session', owner: { providerId: 'claude', nativeSessionId: 'chief' }, operationId: 'op', name: 'Checker', prompt: 'Run the checks.' } as never);
  const sub = () => state.find(team => team.task)!;
  /** The worker took what was sent to it, as its Host does. */
  const took = () => { state = committed.produce(state, draft => { for (const team of draft) for (const message of team.messages) if (message.status === 'queued' && message.to === team.members[0]!.id) { message.status = 'accepted'; message.acceptance = 'started'; } }); };
  const ended = (extra: Record<string, unknown>) => { took(); return broker.hostCall('mac', { action: 'sub_turn_end', teamId: sub().id, memberId: sub().members[0]!.id, outcome: 'finished', ...extra } as never); };
  const background = (ended: 'quiet' | 'expired') => broker.hostCall('mac', { action: 'sub_background', teamId: sub().id, memberId: sub().members[0]!.id, ended } as never);
  /** What the bot's main session is sent about the sub-session, newest last. */
  const toOwner = () => sub().messages.filter(message => message.to === sub().members[1]!.id).flatMap(message => parseTaskInputs(message.text) ?? []);
  const toWorker = () => sub().messages.filter(message => message.to === sub().members[0]!.id).map(message => message.text);
  return { sub, ended, background, toOwner, toWorker, advance: (ms: number) => { now += ms; } };
}

describe('a sub-session with background work at the end of its turn', () => {
  it('is shown working, and its bot is told the result follows', async () => {
    const f = await fixture();
    await f.ended({ text: 'Started the full test run in the background.', background: 2 });
    expect(f.sub().task!.background).toEqual({ since: expect.any(Number), tasks: 2 });
    expect(taskView(f.sub()).state).toBe('working');
    expect(JSON.stringify(f.toOwner().at(-1))).toContain('2 background tasks still running; the result follows when they end');
  });

  it('is idle again with its next turn\'s result when that turn ends with nothing in the background', async () => {
    const f = await fixture();
    await f.ended({ text: 'Started.', background: 1 });
    f.advance(60_000);
    await f.ended({ text: 'All 2,054 tests passed.' });
    expect(f.sub().task!.background).toBeUndefined();
    expect(taskView(f.sub()).state).toBe('idle');
    expect(JSON.stringify(f.toOwner().at(-1))).toContain('All 2,054 tests passed.');
  });

  it('is told to deliver its result when its background work ended and it started no turn of its own', async () => {
    const f = await fixture();
    await f.ended({ text: 'Started.', background: 1 });
    await f.background('quiet');
    expect(f.toWorker().at(-1)).toContain('Your background work has ended');
    expect(f.sub().task!.background).toBeUndefined();
    expect(taskView(f.sub()).state).toBe('working');
  });

  it('is idle after two hours of background work, and its bot is told the work still runs', async () => {
    const f = await fixture();
    await f.ended({ text: 'Started.', background: 1 });
    f.advance(SUB_BACKGROUND_MAX_MS);
    await f.background('expired');
    expect(f.sub().task!.background).toBeUndefined();
    expect(taskView(f.sub()).state).toBe('idle');
    expect(JSON.stringify(f.toOwner().at(-1))).toContain('still running after 2 h');
  });

  it('ignores a report for a sub-session with no background work', async () => {
    const f = await fixture();
    await f.ended({ text: 'Done.' });
    const before = f.toWorker().length;
    await f.background('quiet');
    expect(f.toWorker()).toHaveLength(before);
  });
});
