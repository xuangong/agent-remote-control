import { describe, expect, it } from 'vitest';
import { parseTaskInputs, subSessionActivity, taskView, type WindowGroup } from '@orchardworks/agent-remote-protocol';
import { TeamBroker } from './teams.js';
import { committed, detached } from './drafts.js';
import type { SavedTeam } from './team-delivery.js';

// A sub-session whose Controller restarted while the Relay held a turn or background work of it as running (sub-session results R8). Groups and Hosts are stubs.
const ids = { chief: 'b_' + '1'.repeat(32) };
const group = () => ({ window: { id: 'g', title: 'g', revision: 1, views: [{ id: 'v1', placement: 'primary', binding: { hostId: 'mac', providerId: 'claude', nativeSessionId: 'chief', title: 'chief' } }] },
  bots: { rank: 'm', members: { v1: { botId: ids.chief, name: 'Chief' } } } }) as unknown as WindowGroup;
const RESTART_AT = Date.UTC(2026, 11, 10, 12, 35);

async function fixture(create: Record<string, unknown> = {}) {
  let state: SavedTeam[] = [], now = RESTART_AT - 60_000, workers = 0;
  const broker = new TeamBroker({
    resolveSession: (hostId, providerId, nativeSessionId) => ({ controllerId: hostId, providerId, nativeSessionId }),
    read: () => state, now: () => now, assertHost: () => {},
    change: async update => { let result: unknown; state = committed.produce(state, draft => { result = structuredClone(detached(update(draft))); }); return result as never; },
    createSeat: async (_, seat) => ({ ...seat.member, creation: 'ready', activity: 'idle', cwd: '/repo', ...(seat.member.nativeSessionId ? {} : { nativeSessionId: `worker-${++workers}` }) }),
    tasks: { capable: () => true, assertHost: () => {} },
    assistants: { groups: () => [group()], capable: () => true },
  });
  await broker.hostCall('mac', { action: 'create_sub_session', owner: { providerId: 'claude', nativeSessionId: 'chief' }, operationId: 'op', name: 'Scroll fixes', prompt: 'Run the scroll acceptance.', ...create } as never);
  const sub = () => state.find(team => team.task)!;
  const worker = () => sub().members[0]!.id;
  /** The worker took what was sent to it, as its Host does. */
  const took = () => { state = committed.produce(state, draft => { for (const team of draft) for (const message of team.messages) if (message.status === 'queued' && message.to === team.members[0]!.id) { message.status = 'accepted'; message.acceptance = 'started'; } }); };
  const call = (value: Record<string, unknown>) => broker.hostCall('mac', { teamId: sub().id, memberId: worker(), ...value } as never);
  const restarted = () => { now = RESTART_AT + 5_000; return call({ action: 'sub_restarted', at: RESTART_AT }); };
  const toOwner = () => sub().messages.filter(message => message.to === sub().members[1]!.id).flatMap(message => parseTaskInputs(message.text) ?? []);
  const toWorker = () => sub().messages.filter(message => message.to === worker() && message.status === 'queued').map(message => message.text);
  return { sub, took, call, restarted, toOwner, toWorker };
}

describe('a sub-session whose Controller restarted', () => {
  it('whose turn ended with the earlier run is told to resume, its bot gets the notice as a result, and no turn is held as running', async () => {
    const f = await fixture();
    f.took();
    expect(subSessionActivity(taskView(f.sub()))).toBe('working');
    await f.restarted();
    expect(f.toWorker()).toEqual([expect.stringContaining('The Controller on this computer restarted (running again since 2026-12-10T12:35Z). Your running turn ended with its earlier run')]);
    expect(f.sub().task!.result).toMatchObject({ outcome: 'interrupted', text: expect.stringContaining('[Its running turn ended when the Controller on its computer restarted (running again since 2026-12-10T12:35Z); it was told to resume]') });
    expect(JSON.stringify(f.toOwner().at(-1))).toContain('running turn ended when the Controller on its computer restarted');
    // It works again only because the resume input waits for it; once it took that input and its turn ends, it is idle.
    expect(taskView(f.sub()).state).toBe('working');
    f.took();
    await f.call({ action: 'sub_turn_end', outcome: 'finished', text: 'Ran the acceptance again: green.' });
    expect(subSessionActivity(taskView(f.sub()))).toBe('idle');
  });

  it('whose background work ended with the earlier run is told which work, and is no longer held as working by it', async () => {
    const f = await fixture();
    f.took();
    await f.call({ action: 'sub_turn_end', outcome: 'finished', text: 'Started the acceptance run and a load logger in the background.', background: 2 });
    expect(taskView(f.sub()).state).toBe('working');
    await f.restarted();
    expect(f.sub().task!.background).toBeUndefined();
    expect(f.toWorker()).toEqual([expect.stringContaining('Your 2 background tasks (background commands, monitors, subagents) ended with its earlier run')]);
    const result = f.sub().task!.result!.text;
    expect(result).toContain('[Its 2 background tasks (background commands, monitors, subagents) ended when the Controller on its computer restarted');
    expect(result).toContain('Started the acceptance run and a load logger in the background.');
    expect(result).not.toContain('the result follows when they end');
    expect(JSON.stringify(f.toOwner().at(-1))).toContain('2 background tasks');
  });

  it.each([false, true])('separates a late delivery receipt from a new foreground turn (new turn: %s)', async foreground => {
    const f = await fixture(), messageId = f.sub().messages[0]!.id;
    await f.call({ action: 'claim', messageId });
    await f.call({ action: 'presence', activity: 'busy' });
    await f.call({ action: 'sub_turn_end', outcome: 'finished', text: 'Two jobs left.', background: 2 });
    await f.call({ action: 'settle', messageId, outcome: 'accepted', acceptance: 'started' });
    await f.call({ action: 'presence', activity: 'idle' });
    expect(taskView(f.sub()).state).toBe('working');
    if (foreground) await f.call({ action: 'presence', activity: 'busy' });
    await f.restarted();
    const lost = foreground ? 'running turn and 2 background tasks' : '2 background tasks';
    expect(f.toWorker()).toEqual([expect.stringContaining(`Your ${lost}`)]);
    expect(f.sub().task!.result).toMatchObject({ outcome: 'interrupted', text: expect.stringContaining(`Its ${lost}`) });
  });

  it('that waited on an approval in its lost turn no longer waits on it', async () => {
    const f = await fixture();
    f.took();
    await f.call({ action: 'presence', activity: 'busy', interaction: 'Allow npm test?' });
    expect(f.sub().task!.state).toBe('needs_input');
    await f.restarted();
    expect(f.sub().task!.waiting).toBeUndefined();
    expect(f.toWorker()).toEqual([expect.stringContaining('Your running turn ended')]);
  });

  it('changes nothing when nothing of it was running: idle, or working only because its next input waits', async () => {
    const f = await fixture();
    f.took();
    await f.call({ action: 'sub_turn_end', outcome: 'finished', text: 'Done.' });
    const idle = structuredClone(f.sub().task);
    await f.restarted();
    expect(f.sub().task).toEqual(idle);
    const g = await fixture();
    expect(g.sub().task!.state).toBe('working');
    const before = g.toWorker();
    await g.restarted();
    expect(g.toWorker()).toEqual(before);
    expect(g.sub().task!.result).toBeUndefined();
  });

  it('tells the same restart once', async () => {
    const f = await fixture();
    f.took();
    await f.restarted();
    await f.restarted();
    expect(f.toWorker()).toHaveLength(1);
  });
});
