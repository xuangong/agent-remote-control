import { expect, it } from 'vitest';
import { createWindowView, type WindowGroup, type WindowSessionBinding, type WindowView } from '@orchardworks/agent-remote-protocol';
import { projectBotRoster } from './bot-roster.js';
import type { SessionActivityStatus } from './session-activity-status.js';

const binding = (id: string) => ({ hostId: 'host', providerId: 'recorded', nativeSessionId: id, title: id });
const group = (id: string, views: WindowView[], rank = 'm'): WindowGroup => ({ window: { schemaVersion: 3, id, revision: 0, title: id, views, selectedPrimaryViewId: views.find(v => v.placement === 'primary')?.id ?? null, selectedViewId: views[0]?.id ?? null }, bots: { rank, members: {} } });
it('derives Other sessions against every binding in all groups', () => {
  const section = group('section', [createWindowView('one', binding('one'), 'primary'), createWindowView('hidden', binding('hidden'), 'dock')]);
  section.bots!.members.hidden = { hidden: true };
  const ordinary = group('ordinary', [createWindowView('history', { ...binding('past'), sessionIntent: 'history' }, 'primary')]); delete ordinary.bots;
  const result = projectBotRoster([section, ordinary], ['one', 'hidden', 'past', 'loose'].map(binding), { status: () => 'starting' });
  expect(result.sections[0]?.rows.map(row => row.viewId)).toEqual(['one']);
  expect(result.sections[0]?.hidden).toEqual(['hidden']);
  expect(result.sections[0]?.rows[0]?.assistant.state).toBe('working');
  expect(result.other.map(session => session.nativeSessionId)).toEqual(['loose']);
});
it('makes every session a bot with its role, except Asks, history, subagents and empty views', () => {
  const views = ['primary', 'dock', 'float'].map(placement => createWindowView(placement, binding(placement), placement as 'primary' | 'dock' | 'float'));
  views.push(createWindowView('empty'), createWindowView('history', { ...binding('history'), sessionIntent: 'history' }), createWindowView('child', { ...binding('child'), parentNativeSessionId: 'parent' }),
    { ...createWindowView('side', binding('side'), 'attached'), attachedTo: 'primary' },
    // The Team and TPM views saved by an older build are bots with no role of their own.
    { ...createWindowView('lead', binding('lead')), bindingPolicy: 'managed', feature: { kind: 'team', id: 'release', metadata: { role: 'leader' } } },
    { ...createWindowView('member', binding('member')), bindingPolicy: 'managed', closeWith: 'lead', feature: { kind: 'team', id: 'release', metadata: { role: 'member', memberId: 'm1' } } },
    { ...createWindowView('coordinator', binding('coordinator')), bindingPolicy: 'managed', feature: { kind: 'team', id: 'support', metadata: { role: 'leader' } } },
    { ...createWindowView('tpm', binding('tpm')), bindingPolicy: 'managed', feature: { kind: 'tpm', id: 'work', metadata: { hostId: 'host' } } },
    { ...createWindowView('ask', binding('ask')), bindingPolicy: 'managed', closeWith: 'primary', feature: { kind: 'ask', id: 'ask-1' } });
  const rows = projectBotRoster([group('all', views)], [], { status: () => 'idle' }).sections[0]!.rows;
  expect(rows.map(row => [row.viewId, row.role])).toEqual([['primary', undefined], ['dock', undefined], ['float', undefined], ['side', 'Side'],
    ['lead', undefined], ['member', undefined], ['coordinator', undefined], ['tpm', undefined]]);
  expect(rows[0]!.asks).toEqual([{ viewId: 'ask', title: 'ask' }]);
  expect(rows.slice(1).every(row => row.asks.length === 0)).toBe(true);
});

it('shows every group not hidden in Bot mode in catalog order, ranked or not, so a group never moves when it gains details', () => {
  const plain = (id: string) => { const result = group(id, [createWindowView(`${id}-main`, binding(id), 'primary')]); delete result.bots; return result; };
  const hidden = { ...plain('hidden'), presentation: { bots: false as const } };
  const formed = group('formed-empty', [createWindowView('none')]); delete formed.bots;
  const made = group('made-empty', [createWindowView('none')], 'c');
  const result = projectBotRoster([plain('second'), hidden, made, group('ranked', [createWindowView('r', binding('ranked'), 'primary')], 'b'), plain('first'), formed], [], { status: () => 'idle' });
  // A group formed from sessions appears once it has a bot; one made in Bot mode shows while still empty.
  expect(result.sections.map(section => section.groupId)).toEqual(['second', 'made-empty', 'ranked', 'first']);
});

it('shows a session once: in a group with bot details before a group formed from sessions, else in the first group', () => {
  const ranked = group('ranked', [createWindowView('a', binding('shared'), 'primary')], 'b');
  const later = group('later', [createWindowView('b', binding('shared'), 'primary'), createWindowView('c', binding('own'))]); delete later.bots;
  const onlyDuplicate = group('only-duplicate', [createWindowView('d', binding('shared'), 'primary')]); delete onlyDuplicate.bots;
  const result = projectBotRoster([later, onlyDuplicate, ranked], [], { status: () => 'idle' });
  expect(result.sections.map(section => [section.groupId, section.rows.map(row => row.viewId)])).toEqual([['later', ['c']], ['ranked', ['a']]]);
  // Between groups formed from sessions, the first in catalog order shows it.
  expect(projectBotRoster([onlyDuplicate, later], [], { status: () => 'idle' }).sections.map(section => [section.groupId, section.rows.map(row => row.viewId)]))
    .toEqual([['only-duplicate', ['d']], ['later', ['c']]]);
});
it('orders bots by pin, rank, then document order', () => {
  const section = group('b', ['default-two', 'z', 'pin', 'a', 'default-one'].map(id => createWindowView(id, binding(id))));
  section.bots!.members = { z: { rank: 'z' }, a: { rank: 'a' }, pin: { pinned: true, rank: 'z' } };
  const result = projectBotRoster([group('z', [createWindowView('z1', binding('z1'))], 'z'), section, group('a', [createWindowView('a1', binding('a1'))])], [], { status: () => 'unknown' });
  expect(result.sections.map(section => section.groupId)).toEqual(['z', 'b', 'a']);
  expect(result.sections[1]?.rows.map(row => row.viewId)).toEqual(['pin', 'a', 'z', 'default-two', 'default-one']);
});
it("says each visible bot's live state by the one rule, and lists no hidden bot", () => {
  const section = group('s', ['working', 'failed', 'waiting', 'hidden'].map(id => createWindowView(id, binding(id))));
  section.bots!.members.hidden = { hidden: true };
  const values: Record<string, SessionActivityStatus> = { working: 'running', failed: 'failed', waiting: 'waiting', hidden: 'starting' };
  const states = () => projectBotRoster([section], [], { status: b => values[b.nativeSessionId]! }).sections[0]!.rows.map(row => [row.viewId, row.assistant.state]);
  expect(states()).toEqual([['working', 'working'], ['failed', 'failed'], ['waiting', 'needs_you']]);
  values.waiting = 'idle'; values.failed = 'closed'; values.working = 'offline';
  expect(states()).toEqual([['working', 'host_offline'], ['failed', 'ended'], ['waiting', 'idle']]);
});
it('deduplicates fallback by full identity and sorts timestamps with missing ones last', () => {
  const loose = { ...binding('loose'), updatedAt: '2026-11-07', createdAt: '2026-01-01' };
  const entries = [binding('missing'), { ...binding('created'), createdAt: '2026-11-08' }, loose, { ...loose, title: 'duplicate' }, { ...binding('loose'), hostId: 'other', updatedAt: '2026-11-08' }];
  const result = projectBotRoster([], entries, { status: () => 'idle' });
  expect(result.other.map(s => [s.hostId, s.nativeSessionId])).toEqual([['other', 'loose'], ['host', 'loose'], ['host', 'created'], ['host', 'missing']]);
});

it("carries each bot's latest reply and whether it is unread, and marks a group with an unread bot", () => {
  const groups = [group('A', [createWindowView('a1', binding('a1'), 'primary'), createWindowView('a2', binding('a2'), 'primary')]), group('B', [createWindowView('b1', binding('b1'), 'primary')])];
  const replies: Record<string, { replyAt: number; preview: string }> = { a1: { replyAt: 5, preview: 'Done.' }, b1: { replyAt: 3, preview: 'Old.' } };
  const model = projectBotRoster(groups, [], { status: () => 'idle', reply: value => replies[value.nativeSessionId], unread: (_value, replyAt) => (replyAt ?? 0) > 4 });
  const [a, b] = model.sections;
  expect(a!.rows.map(row => [row.viewId, row.reply?.preview, row.unread])).toEqual([['a1', 'Done.', true], ['a2', undefined, undefined]]);
  expect(a!.unread).toBe(true);
  expect(b!.rows[0]).toMatchObject({ reply: { replyAt: 3, preview: 'Old.' } });
  expect(b!.rows[0]!.unread).toBeUndefined();
  expect(b!.unread).toBeUndefined();
});

// Conversation-column V25: the row's dot and its sentence come from one update of the reply, though the turn that wrote it still runs.
it("says an unread reply with its dot while the assistant still works, and Working on it once the reply is read", () => {
  const groups = [group('A', [createWindowView('a1', binding('a1'), 'primary')])];
  const reply = { replyAt: 5, preview: 'UNREAD' };
  const row = (readAt: number) => projectBotRoster(groups, [], { status: () => 'running', reply: () => reply, unread: (_value, replyAt) => (replyAt ?? 0) > readAt }).sections[0]!.rows[0]!;
  expect([row(4).unread, row(4).assistant.sentence, row(4).assistant.state]).toEqual([true, 'UNREAD', 'working']);
  expect([row(5).unread, row(5).assistant.sentence]).toEqual([undefined, 'Working on it']);
});

it("carries the unsent draft of a bot's current session", () => {
  const groups = [group('A', [createWindowView('a1', binding('a1'), 'primary'), createWindowView('a2', binding('a2'), 'primary')])];
  const drafts: Record<string, string> = { a1: 'Ship the notes', after: 'Continue from here' };
  const model = projectBotRoster(groups, [], { status: () => 'idle', draft: value => drafts[value.nativeSessionId] });
  expect(model.sections[0]!.rows.map(row => row.draft)).toEqual(['Ship the notes', undefined]);
  // After a handoff the draft belongs to the session that drives the bot now.
  const followed = projectBotRoster(groups, [], { status: () => 'idle', current: (_group, viewId) => ({ hostId: 'host', providerId: 'recorded', nativeSessionId: viewId === 'a2' ? 'after' : 'a1' }),
    draft: value => drafts[value.nativeSessionId] });
  expect(followed.sections[0]!.rows.map(row => row.draft)).toEqual(['Ship the notes', 'Continue from here']);
});

it("marks a bot whose current session has messages waiting for its Host", () => {
  const groups = [group('A', [createWindowView('a1', binding('a1'), 'primary'), createWindowView('a2', binding('a2'), 'primary')])];
  const model = projectBotRoster(groups, [], { status: () => 'idle', waiting: value => value.nativeSessionId === 'a2' });
  expect(model.sections[0]!.rows.map(row => row.waiting)).toEqual([undefined, true]);
});

it("follows a bot's current session after a handoff and keeps the latest reply of its chain", () => {
  const groups = [group('A', [createWindowView('a1', binding('before'), 'primary')])];
  const replies: Record<string, { replyAt: number; preview: string }> = { before: { replyAt: 7, preview: 'Handing off.' } };
  const statuses: Record<string, SessionActivityStatus> = { before: 'idle', after: 'running' };
  const model = projectBotRoster(groups, [], { status: session => statuses[session.nativeSessionId] ?? 'unknown',
    current: () => ({ hostId: 'host', providerId: 'recorded', nativeSessionId: 'after' }),
    reply: session => replies[session.nativeSessionId], unread: (session, replyAt) => session.nativeSessionId === 'before' && (replyAt ?? 0) > 5 });
  const row = model.sections[0]!.rows[0]!;
  expect(row.session.nativeSessionId).toBe('after');
  expect(row.assistant.state).toBe('working');
  // The successor has not replied yet: the latest reply is still the one before the handoff.
  expect(row.reply).toEqual({ replyAt: 7, preview: 'Handing off.' });
  expect(row.unread).toBe(true);
  replies.after = { replyAt: 9, preview: 'Picked it up.' };
  expect(projectBotRoster(groups, [], { status: () => 'idle', current: () => ({ hostId: 'host', providerId: 'recorded', nativeSessionId: 'after' }), reply: session => replies[session.nativeSessionId] })
    .sections[0]!.rows[0]!.reply).toEqual({ replyAt: 9, preview: 'Picked it up.' });
});

it("keeps a row's read place at its latest reply's session, or its own session without a reply, and asks there whether it is unread", () => {
  const groups = [group('A', [createWindowView('a1', binding('before'), 'primary'), createWindowView('a2', binding('quiet'), 'primary')])];
  const replies: Record<string, { replyAt: number; preview: string }> = { before: { replyAt: 7, preview: 'Handing off.' } };
  const asked: Array<[string, number | undefined]> = [];
  const model = projectBotRoster(groups, [], { status: () => 'idle', reply: session => replies[session.nativeSessionId],
    current: (_group, viewId) => ({ hostId: 'host', providerId: 'recorded', nativeSessionId: viewId === 'a1' ? 'after' : 'quiet' }),
    // The quiet chat was marked unread: it is unread with no reply at all.
    unread: (session, replyAt) => { asked.push([session.nativeSessionId, replyAt]); return session.nativeSessionId === 'quiet'; } });
  const [handedOff, quiet] = model.sections[0]!.rows;
  expect(handedOff!.readPlace).toEqual({ session: { hostId: 'host', providerId: 'recorded', nativeSessionId: 'before' }, replyAt: 7 });
  expect(handedOff!.unread).toBeUndefined();
  expect(quiet!.readPlace).toEqual({ session: { hostId: 'host', providerId: 'recorded', nativeSessionId: 'quiet' } });
  expect(quiet!.unread).toBe(true);
  expect(asked).toEqual([['before', 7], ['quiet', undefined]]);
});

it("keeps the latest reply of a handed-off bot on a device that did not hand it off, from the sessions its chain lists", () => {
  const groups = [group('A', [createWindowView('a1', binding('after'), 'primary')])];
  const replies: Record<string, { replyAt: number; preview: string }> = { before: { replyAt: 7, preview: 'Said on the first provider.' } };
  const earlier = (windowId: string, viewId: string) => windowId === 'A' && viewId === 'a1' ? [{ hostId: 'host', providerId: 'recorded', nativeSessionId: 'before' }] : [];
  const row = (options: { earlier?: typeof earlier }) => projectBotRoster(groups, [], { status: () => 'idle', reply: session => replies[session.nativeSessionId], ...options }).sections[0]!.rows[0]!;
  expect(row({}).reply).toBeUndefined();
  expect(row({ earlier }).reply).toEqual({ replyAt: 7, preview: 'Said on the first provider.' });
});

it('lists every assistant in the directory by group in catalog order, marking those Chats does not show', () => {
  const shown = group('shown', ['a', 'b'].map(id => createWindowView(id, binding(id))));
  shown.bots!.members.b = { hidden: true, asleep: true };
  const hiddenGroup = { ...group('hidden-group', [createWindowView('c', binding('c'))], 'b'), presentation: { bots: false as const } };
  const windowOnly = group('window-only', [createWindowView('d', binding('d'))], 'c'); delete windowOnly.bots;
  const everyone = projectBotRoster([shown, hiddenGroup, windowOnly], [], { status: () => 'idle', everyone: true });
  expect(everyone.sections.map(section => [section.groupId, section.hiddenInChats ?? false, section.rows.map(row => [row.viewId, row.hiddenInChats ?? false])])).toEqual([
    ['shown', false, [['a', false], ['b', true]]], ['hidden-group', true, [['c', true]]], ['window-only', false, [['d', false]]]]);
  expect(everyone.sections[0]!.rows[1]!.details.asleep).toBe(true);
  // The Chats projection of the same groups leaves the group hidden in Bot mode out.
  expect(projectBotRoster([shown, hiddenGroup, windowOnly], [], { status: () => 'idle' }).sections.map(section => section.groupId)).toEqual(['shown', 'window-only']);
});

it('names a bot\'s chief, by its record (bots design 10)', () => {
  const team = group('team', [createWindowView('chief', binding('chief'), 'primary'), createWindowView('scribe', binding('scribe'), 'primary')]);
  team.bots!.members.chief = { botId: 'b_' + '1'.repeat(32), name: 'Chief' };
  team.bots!.members.scribe = { botId: 'b_' + '2'.repeat(32), name: 'Scribe', chief: 'b_' + '1'.repeat(32) };
  const rows = projectBotRoster([team], [], { status: () => 'idle' }).sections[0]!.rows;
  expect(rows.map(row => [row.name, row.chief])).toEqual([['Chief', undefined], ['Scribe', 'Chief']]);
});

it('flags a chief whose staff bot needs the owner, and no one else (bots design 10)', () => {
  const ids = { chief: 'b_' + '1'.repeat(32), staff: 'b_' + '2'.repeat(32), solo: 'b_' + '3'.repeat(32) };
  const team = group('team', ['chief', 'staff', 'solo'].map(id => createWindowView(id, binding(id), 'primary')));
  team.bots!.members = { chief: { botId: ids.chief }, staff: { botId: ids.staff, chief: ids.chief }, solo: { botId: ids.solo } };
  const flagged = (waiting: string) => projectBotRoster([team], [], { status: item => item.nativeSessionId === waiting ? 'waiting' : 'idle' }).sections[0]!.rows.filter(row => row.staffNeedsYou).map(row => row.viewId);
  expect(flagged('staff')).toEqual(['chief']);
  // The chief's own need and a bot whose chief is the person flag no row.
  expect(flagged('chief')).toEqual([]);
  expect(flagged('solo')).toEqual([]);
});

it('nests a bot\'s subagents under it with their state, and counts none of them as a bot or an Other session', () => {
  const child = (id: string, parent: string, attachedTo?: string) => ({ ...createWindowView(id, { ...binding(id), parentNativeSessionId: parent }, attachedTo ? 'attached' : 'primary'), ...(attachedTo ? { attachedTo } : {}) });
  const section = group('team', [createWindowView('lead', binding('lead'), 'primary'), createWindowView('other', binding('other'), 'primary'),
    child('review', 'lead', 'lead'), child('stray', 'lead'), child('foreign', 'elsewhere', 'other')]);
  const states: Record<string, SessionActivityStatus> = { review: 'running', stray: 'idle', foreign: 'waiting' };
  const result = projectBotRoster([section], ['review', 'lone'].map(binding), { status: session => states[session.nativeSessionId] ?? 'idle' });
  const rows = result.sections[0]!.rows;
  expect(rows.map(row => row.viewId)).toEqual(['lead', 'other']);
  expect(rows[0]!.subagents.map(item => [item.viewId, item.title, item.state])).toEqual([['review', 'review', 'working'], ['stray', 'stray', 'done']]);
  expect(rows[1]!.subagents.map(item => [item.viewId, item.state])).toEqual([['foreign', 'needs_you']]);
  expect(result.other.map(session => session.nativeSessionId)).toEqual(['lone']);
});

it('nests a bot\'s work sessions under it beside its subagents, and counts none of them as a bot or an Other session', () => {
  const owner = (id: string) => ({ hostId: 'host', providerId: 'recorded', nativeSessionId: id });
  const work = (id: string, bot: string, attachedTo?: string) => ({ ...createWindowView(id, { ...binding(id), subSessionOf: owner(bot) }, attachedTo ? 'attached' : 'primary'), ...(attachedTo ? { attachedTo } : {}) });
  const section = group('team', [createWindowView('lead', binding('lead'), 'primary'), createWindowView('other', binding('other'), 'primary'),
    work('build', 'lead', 'lead'), work('stray', 'lead'), work('foreign', 'elsewhere', 'other'),
    { ...createWindowView('review', { ...binding('review'), parentNativeSessionId: 'lead' }, 'attached'), attachedTo: 'lead' }]);
  const states: Record<string, SessionActivityStatus> = { build: 'running', stray: 'idle', foreign: 'waiting' };
  const result = projectBotRoster([section], ['build', 'lone'].map(binding), { status: session => states[session.nativeSessionId] ?? 'idle' });
  const rows = result.sections[0]!.rows;
  expect(rows.map(row => row.viewId)).toEqual(['lead', 'other']);
  expect(rows[0]!.workSessions.map(item => [item.viewId, item.title, item.state])).toEqual([['build', 'build', 'working'], ['stray', 'stray', 'done']]);
  expect(rows[0]!.subagents.map(item => item.viewId)).toEqual(['review']);
  expect(rows[1]!.workSessions.map(item => [item.viewId, item.state])).toEqual([['foreign', 'needs_you']]);
  expect(result.other.map(session => session.nativeSessionId)).toEqual(['lone']);
  // A work session whose sub-session ended is ended, whatever its session last said, and its end is its last activity; a subagent never is.
  const ended = projectBotRoster([section], [], { status: session => states[session.nativeSessionId] ?? 'idle', activityAt: () => 999,
    workEndedAt: session => session.nativeSessionId === 'build' || session.nativeSessionId === 'review' ? 42 : undefined });
  expect(ended.sections[0]!.rows[0]!.workSessions.map(item => [item.viewId, item.state, item.activityAt])).toEqual([['build', 'ended', 42], ['stray', 'done', 999]]);
  expect(ended.sections[0]!.rows[0]!.subagents.map(item => item.state)).toEqual(['done']);
});

it('gives an online bot the work going on for it: its working sub-sessions from the Teams and its running subagents', () => {
  const child = (id: string, parent: string) => ({ ...createWindowView(id, { ...binding(id), parentNativeSessionId: parent }, 'attached'), attachedTo: parent });
  const section = group('team', [createWindowView('lead', binding('lead'), 'primary'), createWindowView('quiet', binding('quiet'), 'primary'), child('a', 'lead'), child('b', 'lead'), child('c', 'lead')]);
  const states: Record<string, SessionActivityStatus> = { a: 'running', b: 'running', c: 'idle' };
  const rows = projectBotRoster([section], [], { status: session => states[session.nativeSessionId] ?? 'idle', host: () => ({ online: true }), residency: () => ({ resident: true }),
    workingSubSessions: session => session.nativeSessionId === 'lead' ? 3 : 0 }).sections[0]!.rows;
  expect(rows[0]!.presence).toEqual({ state: 'online', delegated: { subSessions: 3, subagents: 2 }, asleep: false });
  expect(rows[1]!.presence).toEqual({ state: 'online', asleep: false });
});

it('shows a dormant bot online while a sub-session under it works, and never fewer working than its rows say (the dot agrees with the rows)', () => {
  const owner = (id: string) => ({ hostId: 'host', providerId: 'recorded', nativeSessionId: id });
  const work = (id: string, bot: string) => ({ ...createWindowView(id, { ...binding(id), subSessionOf: owner(bot) }, 'attached'), attachedTo: bot });
  const section = group('team', [createWindowView('lead', binding('lead'), 'primary'), work('atlas', 'lead')]);
  const project = (atlas: SessionActivityStatus, teamsCount: number) => projectBotRoster([section], [], { status: session => session.nativeSessionId === 'atlas' ? atlas : 'idle',
    host: () => ({ online: true }), residency: session => ({ resident: session.nativeSessionId !== 'lead' }), workingSubSessions: () => teamsCount }).sections[0]!.rows[0]!;
  const row = project('running', 0);
  expect(row.workSessions.map(item => item.state)).toEqual(['working']);
  expect(row.presence).toEqual({ state: 'online', delegated: { subSessions: 1, subagents: 0 }, asleep: false });
  expect(project('running', 2).presence).toEqual({ state: 'online', delegated: { subSessions: 2, subagents: 0 }, asleep: false });
  expect(project('idle', 0).presence).toEqual({ state: 'dormant', asleep: false });
});

it('reads a work session and a subagent whose turn ended while their background work runs as in the background, done once it ends, and counts them for their bot (conversation-column V28)', () => {
  const owner = (id: string) => ({ hostId: 'host', providerId: 'recorded', nativeSessionId: id });
  const work = (id: string, bot: string) => ({ ...createWindowView(id, { ...binding(id), subSessionOf: owner(bot) }, 'attached'), attachedTo: bot });
  const child = (id: string, parent: string) => ({ ...createWindowView(id, { ...binding(id), parentNativeSessionId: parent }, 'attached'), attachedTo: parent });
  const section = group('team', [createWindowView('lead', binding('lead'), 'primary'), work('atlas', 'lead'), child('probe', 'lead')]);
  const project = (state: SessionActivityStatus) => projectBotRoster([section], [], { status: session => session.nativeSessionId === 'lead' ? 'idle' : state,
    host: () => ({ online: true }), residency: () => ({ resident: true }) }).sections[0]!.rows[0]!;
  const running = project('background');
  expect([running.workSessions[0]!.state, running.subagents[0]!.state]).toEqual(['background', 'background']);
  expect(running.presence).toEqual({ state: 'online', delegated: { subSessions: 1, subagents: 1 }, asleep: false });
  const ended = project('idle');
  expect([ended.workSessions[0]!.state, ended.subagents[0]!.state]).toEqual(['done', 'done']);
  expect(ended.presence).toEqual({ state: 'online', asleep: false });
  // The bot itself: its row says so, and its presence breathes, never ready or done.
  const bot = projectBotRoster([group('solo', [createWindowView('lead', binding('lead'), 'primary')])], [], { status: () => 'background', host: () => ({ online: true }), residency: () => ({ resident: true }) }).sections[0]!.rows[0]!;
  expect([bot.assistant.state, bot.assistant.sentence, bot.presence]).toEqual(['background', 'Running in the background', { state: 'online', background: true, asleep: false }]);
});
