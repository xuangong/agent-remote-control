import { describe, expect, it } from 'vitest';
import { BOT_INSTRUCTIONS_VERSION, busyNoteText, isTeam, type WindowGroup } from '@orchardworks/agent-remote-protocol';
import { inboxMessageId } from './message-receipts.js';
import { TeamBroker } from './teams.js';
import { savedTeamProblem, type SavedTeam } from './team-delivery.js';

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

  it('delivers once when both seats have run self-review and preserves the review journal and daily bill', async () => {
    const f = fixture('Watch the release.');
    await f.poll();
    const current = f.inboxes()[0]!, old = structuredClone(current);
    old.id = 'previous';
    old.status = 'archiving';
    old.members[0]!.nativeSessionId = 'previous';
    const seat = old.members[0]!.id;
    old.messages = [{ id: 'waiting', from: seat, to: seat, createdAt: 1, status: 'queued', text: 'Please check' }];
    for (const [i, team] of [old, current].entries()) {
      team.inbox!.review = { turns: 3, at: 10 - i };
      team.inbox!.routines = [{ id: 'review', name: 'review', by: 'system', review: true, anchor: i, schedule: { kind: 'quiet', minutes: 15 },
        model: 'model-' + i, dueAt: 30 - i, runCount: 1, runs: [{ n: 1, trigger: 'schedule', dueAt: i, state: i ? 'running' : 'done', chain: 'c_' + String(i).repeat(16) }],
        usage: [{ day: '2026-12-16', usd: 1, tokens: 10, runs: 1 }] }];
      team.inbox!.reviewLog = [{ run: 1, at: i, kind: 'memory', op: 'add', after: 'note-' + i }];
    }
    f.seed(old);
    await f.poll();
    await f.poll();
    const [retired, active] = f.inboxes();
    expect(retired!.status).toBe('archived');
    expect(active!.messages.filter(message => message.id === 'waiting')).toHaveLength(1);
    expect(active!.inbox).toMatchObject({ review: { turns: 6, at: 10 }, routines: [{ model: 'model-1', dueAt: 29, runCount: 2,
      runs: [{ n: 1, state: 'done' }, { n: 2, state: 'running' }], usage: [{ tokens: 20, runs: 2, usd: 2 }] }],
      reviewLog: [{ run: 1, after: 'note-0' }, { run: 2, after: 'note-1' }] });
    expect(f.inboxes().map(savedTeamProblem)).toEqual([undefined, undefined]);
  });

  it('merges work and review independently, preserving both active chains, charges and signal references', async () => {
    const f = fixture('Check messages.');
    await f.poll();
    const current = f.inboxes()[0]!, old = structuredClone(current);
    old.id = 'previous';
    old.status = 'archiving';
    old.members[0]!.nativeSessionId = 'previous';
    for (const [i, team] of [old, current].entries()) {
      const key = i + 1;
      team.inbox!.board = { next: key + 1, items: [item(key)] };
      const base = { by: 'system' as const, schedule: { kind: 'quiet' as const, minutes: 15 }, anchor: i };
      team.inbox!.routines = [
        { ...base, id: 'work', name: 'work', work: true, dueAt: 30 + i, runCount: 20, maxUsdPerDay: 1 + i,
          beat: { watch: String(i).repeat(16), step: 1, checkedAt: 10 + i, wokeAt: 5 + i, judged: [{ key, at: 1, run: 20 }] },
          usage: [{ day: '2026-12-16', usd: 0.5, tokens: 10, runs: 1 }],
          runs: Array.from({ length: 20 }, (_, n) => ({ n: n + 1, trigger: 'schedule', dueAt: n,
            ...(n < 19 ? { state: 'done' as const } : { chain: 'c_' + String(i).repeat(16), outcome: 'triage' as const,
              ...(i ? { state: 'running' as const } : { state: 'waiting' as const, tried: 1 }) }) })) },
        { ...base, id: 'review', name: 'review', review: true, runCount: 3, runs: [] },
        { ...base, id: 'delegations', name: 'Delegation check', schedule: { kind: 'every', minutes: 30 }, runCount: 2, runs: [], dueAt: 50 + i },
        { ...base, id: 'daily-' + i, name: 'daily-' + i, by: 'person', prompt: 'Note ' + i, runCount: 0, runs: [] },
      ];
      team.inbox!.reviewLog = [{ run: 3, at: i, kind: 'memory', op: 'add', after: 'note-' + i }];
    }
    f.seed(old);
    await f.poll();
    await f.poll();
    const [retired, active] = f.inboxes().map(team => team.inbox!);
    expect(active!.reviewLog!.map(row => row.run)).toEqual([3, 6]);
    expect(active!.routines!.map(row => row.id)).toEqual(['work', 'review', 'delegations', 'daily-0', 'daily-1']);
    expect(retired!.routines!.map(row => row.id)).toEqual(['work', 'review', 'delegations']);
    expect(active!.routines![2]).toMatchObject({ dueAt: 50, runCount: 4 });
    const work = active!.routines![0]!, archive = retired!.routines![0]!;
    expect(work).toMatchObject({ runCount: 40, maxUsdPerDay: 2, dueAt: 30, usage: [{ usd: 1, tokens: 20, runs: 2 }],
      beat: { step: 0, wokeAt: 6, judged: [{ key: 1, run: 20 }, { key: 2, run: 40 }] } });
    expect(archive.usage).toBeUndefined();
    expect(work.runs[0]).toEqual(old.inbox!.routines![0]!.runs[19]);
    expect(work.runs.at(-1)).toEqual({ ...current.inbox!.routines![0]!.runs[19], n: 40 });
    expect([...archive.runs, ...work.runs].map(row => row.n).sort((a, b) => a - b)).toEqual(Array.from({ length: 40 }, (_, i) => i + 1));
    expect(f.inboxes().map(savedTeamProblem)).toEqual([undefined, undefined]);
  });

  it.each(['communication', 'future-system'])('joins %s beside work, review and renamed delegation checks once across restarts', async id => {
    const f = fixture('Check messages.');
    await f.poll();
    const current = f.inboxes()[0]!, old = structuredClone(current);
    old.id = 'previous';
    old.members[0]!.nativeSessionId = 'previous';
    old.messages = [{ ...old.messages[0]!, id: 'obsolete', steer: true, text: busyNoteText({ turnMs: 60_000, stepMs: 0 }) }];
    const name = id === 'communication' ? 'Communication report' : 'Another system routine';
    for (const [i, team] of [old, current].entries()) {
      const base = { by: 'system' as const, anchor: i, schedule: { kind: 'quiet' as const, minutes: 15 }, runCount: 1, runs: [] };
      team.inbox!.routines = [
        { ...base, id: 'work', name: 'work', work: true },
        { ...base, id: 'review', name: 'review', review: true },
        { ...base, id, name, schedule: { kind: 'every', minutes: 1440 }, model: i ? 'gpt-6' : 'gpt-6-luna', dueAt: i ? 0 : 50,
          usage: [{ day: '2026-12-16', runs: 1, usd: 1, tokens: 10 }],
          runs: [{ n: 1, chain: 'c_' + String(i).repeat(16), trigger: 'schedule', dueAt: i,
            ...(i ? { state: 'running' as const, startedAt: 1 } : { state: 'waiting' as const, tried: 1, reportFacts: '{"delegatedLastDay":1}' }) }] },
        { ...base, id: 'delegations', name: i ? 'Delegation check' : 'Delegation check*', schedule: { kind: 'every', minutes: 30 },
          model: 'gpt-6-luna', dueAt: 80 + i },
        ...(!i ? [{ ...base, by: 'person' as const, id: 'mine', name: 'Delegation check', prompt: 'Keep this schedule.' }] : []),
      ];
      team.inbox!.firstReplies = [i + 10];
      team.inbox!.busyViolations = Array.from({ length: 30 }, (_, n) => i * 30 + n);
    }
    f.seed(old);
    await f.poll();
    const restored = fixture('Check messages.');
    for (const team of structuredClone(f.inboxes()).reverse()) restored.seed(team);
    await restored.poll();
    await restored.poll();
    const [retired, active] = restored.inboxes();
    expect(active!.inbox!.routines!.map(row => [row.id, row.runCount])).toEqual([['work', 2], ['review', 2], [id, 2], ['delegations', 2], ['mine', 1]]);
    expect(active!.inbox!.routines![3]).toMatchObject({ name: 'Delegation check*', dueAt: 80, model: 'gpt-6-luna' });
    expect(active!.inbox!.routines![4]).toMatchObject({ name: 'Delegation check', by: 'person' });
    expect(active!.inbox!.routines![2]).toMatchObject({ model: 'gpt-6', dueAt: 50, usage: [{ runs: 2, usd: 2, tokens: 20 }],
      runs: [old.inbox!.routines![2]!.runs[0], { ...current.inbox!.routines![2]!.runs[0], n: 2 }] });
    expect(active!.inbox!.firstReplies).toEqual([10, 11]);
    expect(active!.inbox!.busyViolations).toHaveLength(50);
    expect([...retired!.inbox!.busyViolations!, ...active!.inbox!.busyViolations!]).toEqual(Array.from({ length: 60 }, (_, n) => n));
    expect(active!.messages.some(message => message.id === 'obsolete')).toBe(false);
    expect(restored.inboxes().map(savedTeamProblem)).toEqual([undefined, undefined]);
  });

  it.each(['person', 'bot'] as const)('protects a %s routine with the report name during upgrade', async by => {
    const f = fixture('Check messages.');
    await f.poll();
    const current = f.inboxes()[0]!, old = structuredClone(current);
    old.id = 'previous';
    old.members[0]!.nativeSessionId = 'previous';
    const report = { id: 'communication', name: 'Communication report', by: 'system' as const, schedule: { kind: 'every' as const, minutes: 1440 }, anchor: 1, runCount: 0, runs: [] };
    current.inbox!.routines = [report];
    old.inbox!.routines = [{ ...report, id: 'custom', by, prompt: 'Keep this prompt.' }];
    f.seed(old);
    const before = structuredClone(f.inboxes());
    await expect(f.poll()).rejects.toThrow('Inbox handoff conflict: routine name Communication report');
    expect(f.inboxes()).toEqual(before);
  });

  it.each(['person', 'bot'] as const)('refuses to fold a %s routine into system work', async by => {
    const f = fixture('Check messages.');
    await f.poll();
    const current = f.inboxes()[0]!, old = structuredClone(current);
    old.id = 'previous';
    old.members[0]!.nativeSessionId = 'previous';
    const work = { id: 'work', name: 'work', by: 'system' as const, work: true as const, schedule: { kind: 'quiet' as const, minutes: 15 }, anchor: 1, runCount: 0, runs: [] };
    current.inbox!.routines = [work];
    old.inbox!.routines = [{ ...work, by, prompt: 'Custom' }];
    f.seed(old);
    const before = structuredClone(f.inboxes());
    await expect(f.poll()).rejects.toThrow('Inbox handoff conflict: routine work');
    expect(f.inboxes()).toEqual(before);
  });

  it('keeps a live review chain and both full history windows across repeated polls', async () => {
    const f = fixture('Watch the release.');
    await f.poll();
    const current = f.inboxes()[0]!, old = structuredClone(current);
    old.id = 'previous';
    old.members[0]!.nativeSessionId = 'previous';
    for (const team of [old, current]) {
      team.inbox!.routines = [{ id: 'review', name: 'review', by: 'system', review: true, anchor: 1, schedule: { kind: 'quiet', minutes: 15 },
        ...(team === old ? { paused: true as const } : {}), runCount: 20, runs: Array.from({ length: 20 }, (_, i) =>
          ({ n: i + 1, dueAt: i, trigger: 'schedule', state: team === old && i === 19 ? 'running' : 'done' })) }];
      team.inbox!.reviewLog = Array.from({ length: 30 }, (_, i) => ({ at: i, run: 20, kind: 'memory', op: 'add', after: team.id + i }));
    }
    f.seed(old);
    await f.poll();
    await f.poll();
    const [retired, active] = f.inboxes();
    expect(active!.inbox!.routines).toMatchObject([{ runCount: 40, paused: true }]);
    expect(active!.inbox!.routines![0]!.runs).toContainEqual(expect.objectContaining({ n: 20, state: 'running' }));
    const all = f.inboxes().flatMap(team => team.inbox!.routines![0]!.runs.map(run => run.n));
    expect(all.sort((a, b) => a - b)).toEqual(Array.from({ length: 40 }, (_, i) => i + 1));
    expect(retired!.inbox!.reviewLog).toEqual(old.inbox!.reviewLog);
    expect(active!.inbox!.reviewLog).toEqual(current.inbox!.reviewLog!.map(entry => ({ ...entry, run: 40 })));
    expect(f.inboxes().map(savedTeamProblem)).toEqual([undefined, undefined]);
  });

  it.each([false, true])('keeps a full inbound thread and late receipts across handoff (overlapping boards: %s)', async overlap => {
    const f = fixture('Watch the release.');
    await f.poll();
    const current = f.inboxes()[0]!, old = structuredClone(current);
    old.id = 'previous';
    old.status = 'archiving';
    old.members[0]!.nativeSessionId = 'previous';
    old.inbox!.board = board();
    if (overlap) current.inbox!.board = board();
    const entries = Array.from({ length: 78 }, (_, i) => ({ id: 'm' + i.toString(16).padStart(12, '0'), operationId: 'op' + i, from: 'b_' + '3'.repeat(32), hop: 1 }));
    old.inbox!.recent = entries.slice(0, 64);
    current.inbox!.recent = entries.slice(64);
    const memberId = old.members[0]!.id, messageId = inboxMessageId(old.id, entries[0]!.id);
    old.messages = [{ id: messageId, from: memberId, to: memberId, createdAt: 1, status: 'dispatching', text: 'Already claimed' }];
    f.seed(old);
    await f.poll();
    await f.poll();
    await f.broker.hostCall('mac', { action: 'settle', teamId: old.id, memberId, messageId, outcome: 'accepted', acceptance: 'handled' });
    expect(f.inboxes()[1]!.inbox!.recent!.find(item => item.id === entries[0]!.id)).toMatchObject({ seen: 1 });
    expect(f.inboxes().flatMap(team => team.inbox!.recent!.map(entry => entry.id)).sort()).toEqual(entries.map(entry => entry.id));
    expect(f.inboxes().map(savedTeamProblem)).toEqual([undefined, undefined]);
  });

  it.each([
    ['old live to live', false, false, false], ['new live to live', true, false, false],
    ['old live to archive', false, false, true], ['new live to archive', true, false, true],
    ['old archive to live', false, true, false], ['new archive to live', true, true, false],
    ['old archive to archive', false, true, true], ['new archive to archive', true, true, true],
  ] as const)('keeps a missing parent on the %s side unresolved through retry', async (_, reverse, archived, archivedTarget) => {
    const f = fixture('Watch the release.');
    await f.poll();
    const current = f.inboxes()[0]!, old = structuredClone(current);
    old.id = 'previous';
    old.status = 'archiving';
    const seat = old.members[0]!.id;
    old.messages = [{ id: 'handoff', from: seat, to: seat, createdAt: 1, status: 'queued', text: 'Review both boards' }];
    const [source, other] = reverse ? [current, old] : [old, current];
    const gone = { title: 'Finished', status: 'done' as const, closedAt: 1 };
    source.inbox!.board = archived ? { next: 8, items: [], archive: [{ ...gone, key: 6, parent: 5 }, { ...gone, key: 7, parent: 5 }] }
      : { next: 8, items: [{ ...item(6), parent: 5 }] };
    other.inbox!.board = archivedTarget ? { next: 6, items: [], archive: [{ ...gone, key: 5 }] } : { next: 6, items: [item(5)] };
    f.seed(old);
    const prior = structuredClone(old.inbox!.board), latest = structuredClone(current.inbox!.board);
    await f.poll();
    await f.poll();
    expect(f.inboxes().map(team => team.inbox!.board)).toEqual([prior, { ...latest, next: 8 }]);
    expect(f.inboxes().map(team => team.messages.filter(row => row.id === 'handoff').length)).toEqual([0, 1]);
    expect(await f.call({ action: 'update_board', items: [{ title: 'Next' }] })).toMatchObject({ items: [{ key: 8 }] });
  });

  it('requires a new observation after a handoff even when key, version and item content survived', async () => {
    const f = fixture('Watch the release.');
    await f.poll();
    await f.call({ action: 'update_board', items: [{ title: 'Canvas', status: 'working' }] });
    const read = () => f.call({ action: 'board', item: 1 }) as Promise<{ ifCurrent: string }>;
    const finish = (ifCurrent: string) => f.call({ action: 'update_board', items: [{ key: 1, version: 1, status: 'done', ifCurrent }] });
    const before = await read();
    f.binding.nativeSessionId = 'next';
    await f.poll();
    const state = structuredClone(f.inboxes());
    await expect(finish(before.ifCurrent)).rejects.toThrow('Board or item changed');
    expect(f.inboxes()).toEqual(state);
    const after = await read();
    expect(after.ifCurrent).not.toBe(before.ifCurrent);
    expect(await finish(after.ifCurrent)).toMatchObject({ items: [{ key: 1, version: 2 }] });
  });

  it.each(['complete', 'orphaned', 'merged'])('closes only current work when the previous family is %s', async history => {
    const f = fixture('Watch the release.');
    await f.poll();
    const current = f.inboxes()[0]!, old = structuredClone(current);
    old.id = 'previous';
    old.status = history === 'merged' ? 'archived' : 'archiving';
    const children = [6, 7].map(key => ({ key, parent: 5, title: 'Previous work', status: 'done' as const, closedAt: 1 }));
    const family = [10, 14, 16].map((version, index) => ({ ...item(5 + index), version, status: 'done' as const,
      closedAt: 1, ...(index ? { parent: 5 } : {}) }));
    const plan = (version: number) => ({ text: 'Plan', version, changes: [] });
    old.inbox!.board = { next: 8, plan: plan(21), items: history === 'complete' ? family : [],
      ...(history === 'orphaned' ? { archive: children } : {}) };
    current.inbox!.board = { next: 8, plan: plan(3), items: [{ ...item(5), title: 'Mobile canvas', version: 7, status: 'working', followUp: 'owner' }],
      ...(history === 'merged' ? { archive: children } : {}) };
    f.seed(old);
    const previous = structuredClone(old.inbox!.board);
    await f.poll();
    const { ifCurrent } = await f.call({ action: 'board', item: 5 }) as { ifCurrent: string };
    expect(ifCurrent).toMatch(/^[0-9a-f]{64}$/);
    await f.call({ action: 'update_board', items: [{ key: 5, version: 7, status: 'done', ifCurrent }] });
    await f.poll();
    const [retired, live] = f.inboxes().map(team => team.inbox!.board);
    expect(retired).toEqual(previous);
    expect(live!.plan).toEqual(plan(3));
    expect(live!.items).toMatchObject([{ key: 5, title: 'Mobile canvas', version: 8, status: 'done' }]);
    expect(live!.archive).toEqual(history === 'merged' ? children : undefined);
  });

  it('merges disjoint boards without allocating the number of a missing ancestor on the next write', async () => {
    const f = fixture('Watch the release.');
    await f.poll();
    const current = f.inboxes()[0]!, old = structuredClone(current);
    old.id = 'previous';
    old.status = 'archiving';
    old.inbox!.board = { next: 3, items: [{ ...item(2), parent: 5 }] };
    current.inbox!.board = { next: 5, items: [item(4)] };
    f.seed(old);
    await f.poll();
    expect(await f.call({ action: 'update_board', items: [{ title: 'Next' }] })).toMatchObject({ items: [{ key: 6 }] });
    expect(await f.call({ action: 'board' })).toMatchObject({ items: [{ key: 2, parent: 5 }, { key: 4 }, { key: 6 }] });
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
