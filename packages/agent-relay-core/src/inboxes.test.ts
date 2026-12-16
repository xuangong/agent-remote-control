import { describe, expect, it } from 'vitest';
import { BOT_INSTRUCTIONS_VERSION, isTeam, type WindowGroup } from '@orchardworks/agent-remote-protocol';
import { inboxMessageId } from './message-receipts.js';
import { TeamBroker } from './teams.js';
import type { SavedTeam } from './team-delivery.js';

// A bot's inbox is a Team of its main session alone. The groups and the Host are stubs; the broker and its validation are real.
const botId = 'b_' + 'a'.repeat(32);
function fixture(mission?: string) {
  const details: Record<string, unknown> = { botId, name: 'Chief', ...(mission ? { mission } : {}) };
  const groups = [{ window: { id: 'g', title: 'g', revision: 1, views: [{ id: 'v1', placement: 'primary', binding: { hostId: 'mac', providerId: 'codex', nativeSessionId: 'chief', title: 'chief' } }] },
    bots: { rank: 'm', members: { v1: details } } }] as unknown as WindowGroup[];
  let state: SavedTeam[] = [];
  const broker = new TeamBroker({
    resolveSession: (hostId, providerId, nativeSessionId) => ({ controllerId: hostId, providerId, nativeSessionId }),
    read: () => state, now: () => 1, assertHost: () => {},
    change: async update => { const draft = structuredClone(state); const result = structuredClone(update(draft)); state = draft; return result; },
    createSeat: async (_, seat) => ({ ...seat.member, creation: 'ready', activity: 'idle', cwd: '/repo' }),
    tasks: { capable: () => true, assertHost: () => {} },
    assistants: { groups: () => groups, capable: () => true },
  });
  const inboxes = () => state.filter(team => team.inbox);
  const poll = () => broker.hostCall('mac', { action: 'bot_enablement' });
  const binding = groups[0]!.window.views[0]!.binding!;
  const call = (action: Record<string, unknown>) => broker.hostCall('mac', { ...action, owner: { providerId: binding.providerId, nativeSessionId: binding.nativeSessionId } } as never);
  return { broker, details, inboxes, poll, binding, call, seed: (team: SavedTeam) => state.unshift(team) };
}

describe('bot inboxes', () => {
  it('gives a bot an inbox of its main session and sends its standing instructions once, again when its mission changes', async () => {
    const f = fixture('Lead the release.');
    await f.poll();
    expect(f.inboxes()).toHaveLength(1);
    const inbox = f.inboxes()[0]!;
    expect(isTeam(inbox)).toBe(true);
    expect(inbox.members).toEqual([expect.objectContaining({ role: 'requester', hostId: 'mac', providerId: 'codex', nativeSessionId: 'chief', creation: 'ready' })]);
    expect(inbox.messages).toHaveLength(1);
    // The first text the session is given is marked so: the conversation shows no line for it (IM audit N26).
    expect(inbox.messages[0]!.text).toMatch(new RegExp(`^\\[Your standing instructions · v${BOT_INSTRUCTIONS_VERSION} · first\\]\\n`));
    expect(inbox.messages[0]!.text).toContain('Your mission:\nLead the release.');
    await f.poll();
    expect(f.inboxes()[0]!.messages).toHaveLength(1);
    f.details.mission = 'Ship on Friday.';
    await f.poll();
    expect(f.inboxes()).toHaveLength(1);
    expect(f.inboxes()[0]!.messages.map(message => message.text.split('Your mission:\n')[1])).toEqual(['Lead the release.', 'Ship on Friday.']);
    // A change is no first text: it is shown.
    expect(f.inboxes()[0]!.messages[1]!.text.split('\n')[0]).toBe(`[Your standing instructions · v${BOT_INSTRUCTIONS_VERSION}]`);
  });

  it('leaves a bot without a mission quiet until another bot messages it, which brings its instructions along', async () => {
    const f = fixture();
    await f.poll();
    expect(f.inboxes()).toEqual([]);
    f.details.mission = 'Watch the build.';
    await f.poll();
    expect(f.inboxes()[0]!.messages.map(message => message.text.split('\n')[0])).toEqual([`[Your standing instructions · v${BOT_INSTRUCTIONS_VERSION} · first]`]);
  });

  it('gives a Host inboxes only for the bots whose main session it holds', async () => {
    const f = fixture();
    await f.broker.hostCall('linux', { action: 'bot_enablement' });
    expect(f.inboxes()).toEqual([]);
  });
});

describe('bot inbox handoff', () => {
  const item = (key: number) => ({ key, title: `Item ${key}`, status: 'open' as const, assignee: 'self', links: [], version: 4, changedAt: {}, updatedBy: botId, updatedAt: 1 });
  const board = () => ({ next: 130, items: [6, 72, 105, 124, 126, 128, 129].map(item),
    archive: [{ key: 1, title: 'Finished', status: 'done' as const, closedAt: 1 }], plan: { version: 43, text: 'Previous plan', changes: [] } });

  it('moves queued input once, waits for claimed input on its original seat and records its late receipt on the new thread', async () => {
    const f = fixture('Watch the release.');
    await f.poll();
    const old = f.inboxes()[0]!, memberId = old.members[0]!.id;
    const recent = ['m111111111111', 'm222222222222'].map(id => ({ id, operationId: id, from: 'b_' + '3'.repeat(32), hop: 1 }));
    old.inbox!.recent = recent;
    old.inbox!.board = board();
    old.messages = recent.map(({ id }) => ({ from: memberId, to: memberId, text: id, createdAt: 1, id: inboxMessageId(old.id, id), status: 'queued' }));
    const address = { teamId: old.id, memberId, messageId: old.messages[0]!.id };
    await f.broker.hostCall('mac', { action: 'claim', ...address });
    Object.assign(f.binding, { providerId: 'fixture', nativeSessionId: 'next' });
    await f.poll();
    await f.poll();
    const active = f.inboxes().filter(team => team.status === 'active');
    expect(active).toHaveLength(1);
    const current = active[0]!;
    expect(current.inbox!.board).toEqual(board());
    expect(current.messages.filter(message => message.text.startsWith('m'))).toEqual([expect.objectContaining({
      text: recent[1]!.id, id: inboxMessageId(current.id, recent[1]!.id), to: current.members[0]!.id, from: current.members[0]!.id })]);
    expect(f.inboxes()[0]).toMatchObject({ status: 'archived', messages: [{ status: 'dispatching' }] });
    await f.broker.hostCall('mac', { action: 'settle', ...address, outcome: 'accepted', acceptance: 'handled' });
    expect(f.inboxes()[1]!.inbox!.recent![0]).toMatchObject({ seen: 1, steered: true });
    expect(await f.broker.hostCall('mac', { action: 'poll' })).toMatchObject([{ id: current.id }]);
  });

  it.each(['archiving', 'active'] as const)('repairs a legacy %s predecessor even if the current seat already has instructions', async status => {
    const f = fixture('Watch the release.');
    await f.poll();
    const current = f.inboxes()[0]!, old = structuredClone(current);
    old.id = 'previous';
    old.status = status;
    old.members[0]!.nativeSessionId = 'previous';
    old.inbox!.board = board();
    const review = { id: 'review', name: 'review', review: true as const, by: 'system' as const, schedule: { kind: 'quiet' as const, minutes: 15 }, anchor: 1, runs: [], runCount: 0 };
    old.inbox!.routines = [{ ...review, runCount: 3 }];
    current.inbox!.routines = [{ ...review, anchor: 2 }];
    const plan = { version: 2, text: 'Current plan', changes: [{ at: 2, by: botId, why: 'Updated' }] };
    current.inbox!.board = { next: 1, items: [], plan };
    f.seed(old);
    await f.poll();
    await f.poll();
    expect(f.inboxes()[0]).toMatchObject({ status: 'archived', inbox: { board: { plan: board().plan } } });
    expect(f.inboxes()[1]!.inbox!.routines).toEqual([{ ...review, runCount: 3 }]);
    expect(await f.call({ action: 'board' })).toMatchObject({ plan, items: board().items.map(({ key }) => ({ key })), archived: 1 });
    expect(await f.call({ action: 'update_board', items: [{ title: 'Next' }] })).toMatchObject({ items: [{ key: 130 }] });
  });

  it('refuses to merge conflicting boards and keeps the current one writable through both clients', async () => {
    const f = fixture('Watch the release.');
    await f.poll();
    const current = f.inboxes()[0]!, old = structuredClone(current);
    old.id = 'previous';
    old.status = 'archiving';
    old.inbox!.board = board();
    old.inbox!.routines = [{ id: 'review', name: 'review', review: true, by: 'system', schedule: { kind: 'quiet', minutes: 15 }, anchor: 1, runs: [], runCount: 3 }];
    current.inbox!.routines = [{ ...old.inbox!.routines[0]!, runCount: 1 }];
    current.inbox!.board = { next: 7, items: [{ ...item(6), title: 'Other' }] };
    f.seed(old);
    const saved = structuredClone(f.inboxes());
    await f.poll();
    await f.poll();
    expect(f.inboxes().map(team => team.status)).toEqual(['archived', 'active']);
    expect(f.inboxes()[0]!.inbox!.board).toEqual(saved[0]!.inbox!.board);
    expect(f.inboxes()[1]!.inbox!.board!.items).toEqual(saved[1]!.inbox!.board!.items);
    expect(await f.broker.chainAction({ action: 'update_board', botId, items: [{ key: 6, version: 4, title: 'Current' }] })).toMatchObject({ items: [{ key: 6 }] });
    expect(await f.call({ action: 'board' })).toMatchObject({ items: [{ key: 6, title: 'Current' }] });
    expect(await f.call({ action: 'update_board', items: [{ title: 'Next' }] })).toMatchObject({ items: [{ key: 130 }] });
    expect(f.inboxes()[0]!.inbox!.board).toEqual(saved[0]!.inbox!.board);
  });
});
