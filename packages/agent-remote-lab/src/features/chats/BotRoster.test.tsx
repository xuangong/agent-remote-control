import { act } from 'react';
import { expect, it } from 'vitest';
import { BotRoster } from './BotRoster.js';
import { projectBotRoster, type BotRosterOptions } from '../../kernel/bot-roster.js';
import { botGroup, botTarget, visibleButton } from '../../test/bot-mode-fixtures.js';
import { createWindowView, type WindowGroup } from '@orchardworks/agent-remote-protocol';
import { render } from '../../test/setup.js';
import { markChainsSeen, observeChains, resetChainAlerts } from '../../kernel/chain-alerts.js';
import { LocaleContext, TaskDirectoryContext } from '@orchardworks/agent-client-web/react';
import type { BotPlace } from '../../kernel/workbench-mode.js';

it('renders accessible metadata and fallback Host identity without hidden members or invented results', async () => {
  const group = botGroup('A'); group.bots!.members = { A1: { name: 'A1', label: 'Reviewer', picture: { shape: 'squircle', color: '#123456' } }, A2: { hidden: true } };
  const model = projectBotRoster([group], [{ ...botTarget('Other'), hostId: 'host-a' }, { ...botTarget('Other'), hostId: 'host-b' }], { status: () => 'offline' });
  let selected: BotPlace | undefined;
  const container = await render(<BotRoster model={model} groups={[group]} place={{ kind: 'bot', groupId: 'A', viewId: 'A1' }} onSelect={place => { selected = place; }} directoryControls={<button>Refresh</button>} />);
  expect(container.querySelector('nav[aria-label="Chats"]')).not.toBeNull();
  expect(container.textContent).toContain('Reviewer'); expect(container.textContent).not.toContain('A2');
  expect(container.textContent).not.toMatch(/Failed|New result/);
  expect(container.textContent).toContain('host-a'); expect(container.textContent).toContain('host-b');
  expect(visibleButton(container, 'A1').getAttribute('aria-current')).toBe('true');
  expect(container.querySelector<SVGPathElement>('[data-shape="squircle"] .orchard-avatar-body')?.style.fill).toBe('#123456');
  await act(async () => visibleButton(container, 'A1').click());
  expect(selected).toEqual({ kind: 'bot', groupId: 'A', viewId: 'A1' });
  expect([...container.querySelectorAll('h2,h3')].at(-1)?.textContent).toBe('Other sessions');
});

it('shows a bot like a teammate: name, role and label as tags, its sentence, Asks under it, and Host details only in its tooltip', async () => {
  const group = botGroup('A');
  group.window.views.push({ id: 'ask', binding: { ...botTarget('asked'), title: 'Why the delay?' }, closeWith: 'A1', feature: { kind: 'ask', id: 'ask-1' }, bindingPolicy: 'managed',
    placement: 'float', width: 440, collapsed: false, display: { mode: 'content', lettersVisible: true } });
  group.bots!.members = { A1: { name: 'A1', label: 'Release' } };
  const model = projectBotRoster([group], [], { status: binding => binding.nativeSessionId === 'A1' ? 'waiting' : 'idle' });
  let selected: BotPlace | undefined;
  const container = await render(<BotRoster model={model} groups={[group]} hostName={id => id === 'local' ? 'Lab server' : id} onSelect={place => { selected = place; }} directoryControls={null} />);
  const row = visibleButton(container, 'A1');
  expect(row.querySelector('.lab-bot-name')?.textContent).toBe('A1');
  expect(row.querySelector('.lab-bot-role')).toBeNull();
  expect(row.querySelector('.lab-bot-label')?.textContent).toBe('Release');
  expect(row.querySelector('.lab-bot-sentence')?.textContent).toBe('Wants to ask you something');
  expect(row.querySelector('.lab-bot-sentence')?.getAttribute('data-state')).toBe('needs_you');
  expect(row.textContent).not.toContain('recorded');
  expect(row.title).toBe('Lab server · recorded');
  expect(row.getAttribute('aria-description')).toBe('Needs you · Release · Wants to ask you something');
  const asks = container.querySelector('[data-bot-asks="A1"]')!;
  expect(asks.textContent).toBe('Why the delay?');
  await act(async () => asks.querySelector('button')!.click());
  expect(selected).toEqual({ kind: 'bot', groupId: 'A', viewId: 'A1' });
});

it('calls a bot by its stored name or a generated one, never by its session\'s title', async () => {
  const group = botGroup('A');
  group.window.views = group.window.views.map(view => ({ ...view, binding: { ...view.binding!, title: 'Reply with the words LOCAL and OK' } }));
  group.bots!.members = { A1: { name: 'Pebbles' } };
  const model = projectBotRoster([group], [], { status: () => 'idle' });
  const container = await render(<BotRoster model={model} groups={[group]} onSelect={() => {}} directoryControls={null} />);
  const names = [...container.querySelectorAll('.lab-bot-row .lab-bot-name')].map(name => name.textContent);
  expect(names[0]).toBe('Pebbles');
  expect(names[1]).toBeTruthy();
  expect(names).not.toContain('Reply with the words LOCAL and OK');
  expect(names[1]).toBe(projectBotRoster([group], [], { status: () => 'idle' }).sections[0]!.rows[1]!.name);
});

it('keeps Other sessions folded with their Refresh controls inside, and says an empty list plainly', async () => {
  const empty = botGroup('E'); empty.window.views = []; empty.window.selectedPrimaryViewId = null; empty.window.selectedViewId = null;
  const model = projectBotRoster([empty], [botTarget('loose')], { status: () => 'idle' });
  const container = await render(<BotRoster model={model} groups={[empty]} onSelect={() => {}} directoryControls={<button type="button">Refresh</button>} />);
  expect(container.textContent).toContain('No chats yet. Add an assistant to start one.');
  const other = container.querySelector<HTMLDetailsElement>('details.lab-bot-other')!;
  expect(other.open).toBe(false);
  expect(other.querySelector('summary')?.textContent).toBe('Other sessions');
  expect(other.textContent).toContain('Refresh');
});

it("shows a bot's unsent draft where its latest reply would be, except for the bot on screen, and after a sentence that asks for something", async () => {
  const group = botGroup('A');
  const model = projectBotRoster([group], [], { status: binding => binding.nativeSessionId === 'A2' ? 'waiting' : 'idle',
    reply: () => ({ replyAt: Date.now(), preview: 'Release notes are ready.' }), draft: binding => `Draft of ${binding.nativeSessionId}\nsecond line` });
  const container = await render(<BotRoster model={model} groups={[group]} place={{ kind: 'bot', groupId: 'A', viewId: 'A1' }} onSelect={() => {}} directoryControls={null} />);
  // The bot on screen shows its reply: its draft is right below, in its composer.
  const current = visibleButton(container, 'A1');
  expect(current.querySelector('.lab-bot-draft')).toBeNull();
  expect(current.querySelector('.lab-bot-sentence')?.textContent).toBe('Release notes are ready.');
  // Another bot shows its draft after a sentence that asks for something, and in place of a quiet one.
  const other = visibleButton(container, 'A2');
  expect(other.querySelector('.lab-bot-sentence')?.textContent).toBe('Wants to ask you something');
  expect(other.querySelector('.lab-bot-draft-label')?.textContent).toBe('Draft');
  expect(other.querySelector('.lab-bot-draft')?.textContent).toBe('DraftDraft of A2 second line');
  expect(other.getAttribute('aria-description')).toContain('Draft: Draft of A2 second line');
  const quiet = projectBotRoster([group], [], { status: () => 'idle', reply: () => ({ replyAt: Date.now(), preview: 'Release notes are ready.' }), draft: () => 'Ship it' });
  const quietRow = visibleButton(await render(<BotRoster model={quiet} groups={[group]} onSelect={() => {}} directoryControls={null} />), 'A2');
  expect(quietRow.querySelector('.lab-bot-sentence')).toBeNull();
  expect(quietRow.querySelector('.lab-bot-draft')?.textContent).toBe('DraftShip it');
});

it('says a bot has messages waiting to send when nothing more urgent shows', async () => {
  const group = botGroup('A');
  const model = projectBotRoster([group], [], { status: binding => binding.nativeSessionId === 'A2' ? 'waiting' : 'idle', waiting: () => true });
  const container = await render(<BotRoster model={model} groups={[group]} onSelect={() => {}} directoryControls={null} />);
  const quiet = visibleButton(container, 'A1'), urgent = visibleButton(container, 'A2');
  expect(quiet.querySelector('.lab-bot-sentence')?.textContent).toBe('Will send when it is ready');
  expect(quiet.querySelector('.lab-bot-sentence')?.getAttribute('data-state')).toBe('waiting_to_send');
  expect(quiet.getAttribute('aria-description')).toContain('Will send when it is ready');
  expect(urgent.querySelector('.lab-bot-sentence')?.textContent).toBe('Wants to ask you something');
});

it('draws each bot\'s avatar from its view id, lets a stored picture win and shows its mood', async () => {
  const group = botGroup('A');
  group.window.views.push({ ...group.window.views[0]!, id: 'A2', binding: botTarget('A2') }, { ...group.window.views[0]!, id: 'A3', binding: botTarget('A3') });
  group.bots!.members = { A1: { name: 'A1', picture: { shape: 'triangle', color: '#22b3c2', gaze: 2 } }, A2: { name: 'A2', picture: { shape: 'sideways', color: '#ff6fa8' } }, A3: { name: 'A3', asleep: true } };
  const model = projectBotRoster([group], [], { status: binding => binding.nativeSessionId === 'A1' ? 'waiting' : binding.nativeSessionId === 'A2' ? 'running' : 'idle' });
  const container = await render(<BotRoster model={model} groups={[group]} onSelect={() => {}} directoryControls={null} />);
  const avatar = (name: string) => visibleButton(container, name).querySelector<HTMLElement>('.orchard-avatar')!;
  const fill = (name: string) => avatar(name).querySelector<SVGPathElement>('.orchard-avatar-body')!.style.fill;
  for (const name of ['A1', 'A2', 'A3']) {
    expect(avatar(name).dataset.shape, name).toMatch(/^(circle|squircle|triangle|sideways)$/);
    expect(avatar(name).dataset.mood, name).toBeTruthy();
  }
  expect([avatar('A1').dataset.shape, fill('A1')]).toEqual(['triangle', '#22b3c2']);
  expect([avatar('A2').dataset.shape, fill('A2')]).toEqual(['sideways', '#ff6fa8']);
  expect([avatar('A1').dataset.mood, avatar('A2').dataset.mood]).toEqual(['needs_you', 'working']);
  expect(avatar('A3').dataset.mood).toBe('resting');
  expect(fill('A3')).toBe('var(--orchard-avatar-resting)');
});

it("says each assistant's state in one sentence with its avatar's mood, the unread dot and the reply time, in the reader's language", async () => {
  const group = botGroup('A');
  group.window.views.push({ ...group.window.views[0]!, id: 'A3', binding: botTarget('A3') });
  group.bots!.members = { A1: { name: 'A1' }, A2: { name: 'A2' }, A3: { name: 'A3', asleep: true } };
  const replyAt = Date.now() - 60_000;
  const model = (t?: Parameters<typeof projectBotRoster>[2]['t']) => projectBotRoster([group], [], {
    status: binding => binding.nativeSessionId === 'A1' ? 'running' : 'idle', host: () => ({ online: true, name: 'Mac mini' }),
    reply: binding => binding.nativeSessionId === 'A2' ? { replyAt, preview: 'Done reading, I have 3 thoughts' } : undefined, unread: () => true, ...(t ? { t } : {}) });
  const container = await render(<BotRoster model={model()} groups={[group]} onSelect={() => {}} directoryControls={null} />);
  const row = (name: string) => visibleButton(container, name);
  expect([row('A1'), row('A2'), row('A3')].map(item => [item.querySelector('.lab-bot-sentence')?.textContent, item.querySelector<HTMLElement>('.orchard-avatar')?.dataset.mood]))
    .toEqual([['Working on it', 'working'], ['Done reading, I have 3 thoughts', 'idle'], ['No messages yet', 'resting']]);
  expect(row('A2').querySelector('.lab-bot-unread')).not.toBeNull();
  expect(row('A2').getAttribute('data-unread')).toBe('true');
  expect(row('A2').querySelector('.lab-bot-time')?.textContent).toBeTruthy();
  expect(row('A2').getAttribute('aria-description')).toMatch(/^Done reading, I have 3 thoughts · Unread · /);
  // The sentences of a Chinese reader are the design's voice.
  const { translator } = await import('@orchardworks/agent-client');
  const chinese = await render(<BotRoster model={model(translator('zh'))} groups={[group]} onSelect={() => {}} directoryControls={null} />);
  expect(visibleButton(chinese, 'A1').querySelector('.lab-bot-sentence')?.textContent).toBe('在忙，稍等～');
  expect(visibleButton(chinese, 'A3').querySelector('.lab-bot-sentence')?.textContent).toBe('No messages yet');
});

it('sections the chats by group, each pinned first and then by latest reply, and keeps the default group to one plain list', async () => {
  const first = botGroup('A'), second = botGroup('B');
  second.bots!.members.B2 = { name: 'B2', pinned: true };
  const replies: Record<string, number> = { A1: 10, B1: 30 };
  const options = { status: () => 'idle' as const, reply: (session: { nativeSessionId: string }) => replies[session.nativeSessionId] ? { replyAt: replies[session.nativeSessionId]!, preview: 'ok' } : undefined };
  const container = await render(<BotRoster model={projectBotRoster([first, second], [], options)} groups={[first, second]} onSelect={() => {}} directoryControls={null} />);
  expect([...container.querySelectorAll('.lab-chat-group')].map(section => [section.querySelector('h2')?.textContent, [...section.querySelectorAll('.lab-bot-name')].map(name => name.textContent)]))
    .toEqual([['A', ['A1', 'A2']], ['B', ['B2', 'B1']]]);
  // Groups of one assistant, still named after its session, are the default group: alone it is one list without headings.
  const own = (id: string): WindowGroup => ({ window: { schemaVersion: 3, id, revision: 0, title: `${id}1`, selectedPrimaryViewId: `${id}1`, selectedViewId: `${id}1`, views: [createWindowView(`${id}1`, botTarget(`${id}1`), 'primary')] },
    bots: { rank: 'm', members: { [`${id}1`]: { name: `${id}1` } } } });
  const alone = [own('P'), own('Q')];
  replies.Q1 = 40;
  const plain = await render(<BotRoster model={projectBotRoster(alone, [], options)} groups={alone} onSelect={() => {}} directoryControls={null} />);
  expect([...plain.querySelectorAll('.lab-bot-chats .lab-bot-name')].map(name => name.textContent)).toEqual(['Q1', 'P1']);
  expect([...plain.querySelectorAll('h2')].map(heading => heading.textContent)).toEqual(['Other sessions']);
});

it('marks needs you with the hand on its avatar in place of the unread dot, and a muted chat with a quiet unread dot', async () => {
  const group = botGroup('A'); group.bots!.members.A2 = { name: 'A2', muted: true };
  const model = projectBotRoster([group], [], { status: binding => binding.nativeSessionId === 'A1' ? 'waiting' : 'idle', reply: () => ({ replyAt: 5, preview: 'ok' }), unread: () => true });
  const container = await render(<BotRoster model={model} groups={[group]} onSelect={() => {}} directoryControls={null} />);
  const needing = visibleButton(container, 'A1'), muted = visibleButton(container, 'A2');
  expect([needing.querySelector('.orchard-presence-dot[data-presence="needs_you"]') !== null, needing.querySelector('.lab-bot-unread')]).toEqual([true, null]);
  expect(muted.dataset.muted).toBe('true');
  expect(muted.querySelector('.lab-bot-unread')).not.toBeNull();
  expect(muted.getAttribute('aria-description')).toContain('Muted');
});

it('marks a bot with its chief, and a quiet bot shows where its open work stands', async () => {
  const group = botGroup('A');
  group.window.views.push(createWindowView('A2', botTarget('A2'), 'primary'));
  group.bots!.members = { A1: { name: 'Chief', botId: 'b_' + '1'.repeat(32) }, A2: { name: 'Scribe', botId: 'b_' + '2'.repeat(32), chief: 'b_' + '1'.repeat(32) } };
  const model = projectBotRoster([group], [], { status: () => 'idle' });
  const directory = { canOpen: () => false, open: () => {}, owned: () => [], act: async () => {},
    board: (bot: { nativeSessionId: string }) => bot.nativeSessionId === 'A2' ? [{ key: 1, title: 'Release notes', status: 'waiting' as const, assignee: 'self' as const, links: [], version: 1, changedAt: {}, updatedBy: 'person' as const, updatedAt: 1 }] : [] };
  const container = await render(<TaskDirectoryContext.Provider value={directory}><BotRoster model={model} groups={[group]} onSelect={() => {}} directoryControls={null} /></TaskDirectoryContext.Provider>);
  const scribe = visibleButton(container, 'Scribe');
  expect(scribe.querySelector('[data-chief]')?.textContent).toBe('Staff of Chief');
  expect(scribe.querySelector('.lab-bot-sentence')?.textContent).toBe('Release notes · Waiting');
  expect(visibleButton(container, 'Chief').querySelector('[data-chief]')).toBeNull();
});

it('marks a chief\'s row with the raised hand while one of its staff needs the owner', async () => {
  const group = botGroup('A');
  group.window.views.push(createWindowView('A2', botTarget('A2'), 'primary'));
  group.bots!.members = { A1: { name: 'Chief', botId: 'b_' + '1'.repeat(32) }, A2: { name: 'Scribe', botId: 'b_' + '2'.repeat(32), chief: 'b_' + '1'.repeat(32) } };
  const model = projectBotRoster([group], [], { status: binding => binding.nativeSessionId === 'A2' ? 'waiting' : 'idle' });
  const container = await render(<BotRoster model={model} groups={[group]} onSelect={() => {}} directoryControls={null} />);
  const chief = visibleButton(container, 'Chief');
  expect([chief.dataset.needsYou, chief.querySelector('.orchard-presence-dot[data-presence="needs_you"]') !== null]).toEqual(['true', true]);
  expect(visibleButton(container, 'Scribe').dataset.needsYou).toBe('true');
});

it('marks the row of a bot whose chain passed a threshold the owner has not seen, until the audit shows it', async () => {
  const bot = 'b_' + '1'.repeat(32);
  const group = botGroup('A'); group.bots!.members = { A1: { name: 'Chief', botId: bot } };
  const model = projectBotRoster([group], [], { status: () => 'idle' });
  const container = await render(<BotRoster model={model} groups={[group]} onSelect={() => {}} directoryControls={null} />);
  expect(visibleButton(container, 'Chief').dataset.needsYou).toBeUndefined();
  const passed = [{ id: 'c_0000000000000001', cause: 'person' as const, bot, bots: [bot], messages: 1, turns: 1, created: 0, depth: 3, usage: { tokens: 1 }, startedAt: 1, updatedAt: 2, passed: ['depth' as const] }];
  act(() => observeChains('/', passed));
  expect([visibleButton(container, 'Chief').dataset.needsYou, visibleButton(container, 'Chief').querySelector('.orchard-presence-dot[data-presence="needs_you"]') !== null]).toEqual(['true', true]);
  act(() => markChainsSeen('/'));
  expect(visibleButton(container, 'Chief').dataset.needsYou).toBeUndefined();
  resetChainAlerts();
});

it('marks the row of a bot whose /side waits on an approval only the person can answer, and not one that waits on its owner', async () => {
  const group = botGroup('A');
  const model = projectBotRoster([group], [], { status: () => 'idle' });
  const owned = (reason: 'interaction' | 'question') => [{ taskId: 't', title: 'Side', state: 'needs_input' as const, waiting: { reason, text: 'x', since: 1 } }];
  const rowWith = async (reason: 'interaction' | 'question') => visibleButton(await render(<TaskDirectoryContext.Provider value={{ canOpen: () => false, open: () => {}, act: async () => {}, owned: () => owned(reason) as never }}>
    <BotRoster model={model} groups={[group]} onSelect={() => {}} directoryControls={null} /></TaskDirectoryContext.Provider>), 'A1');
  expect((await rowWith('interaction')).getAttribute('data-needs-you')).toBe('true');
  expect((await rowWith('question')).getAttribute('data-needs-you')).toBeNull();
});

it('keeps a quiet shell, with no words, for a roster nothing has answered, and says it is empty only once a load confirmed so', async () => {
  const model = projectBotRoster([], [], { status: () => 'idle' });
  const quiet = await render(<BotRoster model={model} groups={[]} knowledge="unknown" onSelect={() => {}} directoryControls={null} />);
  expect(quiet.querySelector('.lab-bot-quiet')).not.toBeNull();
  expect(quiet.querySelector('.lab-bot-empty')).toBeNull();
  expect(quiet.textContent).not.toContain('No chats yet');
  const stored = await render(<BotRoster model={model} groups={[]} knowledge="stored" onSelect={() => {}} directoryControls={null} />);
  expect(stored.querySelector('.lab-bot-empty')).toBeNull();
  const confirmed = await render(<BotRoster model={model} groups={[]} knowledge="confirmed" onSelect={() => {}} directoryControls={null} />);
  expect(confirmed.querySelector('.lab-bot-quiet')).toBeNull();
  expect(confirmed.querySelector('.lab-bot-empty')?.textContent).toContain('No chats yet');
});

it('shows the stored rows and no shell while the roster is not confirmed yet', async () => {
  const group = botGroup('A');
  const model = projectBotRoster([group], [], { status: () => 'idle' });
  const container = await render(<BotRoster model={model} groups={[group]} knowledge="stored" onSelect={() => {}} directoryControls={null} />);
  expect(container.querySelector('.lab-bot-quiet')).toBeNull();
  expect(container.querySelectorAll('.lab-bot-row').length).toBeGreaterThan(0);
});

it('marks the primary bot in Chats and lists it first', async () => {
  const group = botGroup('A');
  group.bots!.members = { A1: { name: 'A1' }, A2: { name: 'A2', primary: true } };
  const model = projectBotRoster([group], [], { status: () => 'idle' });
  const container = await render(<BotRoster model={model} groups={[group]} onSelect={() => {}} directoryControls={null} />);
  const rows = [...container.querySelectorAll('.lab-bot-chats .lab-bot-row')];
  expect(rows.map(row => row.getAttribute('aria-label'))).toEqual(['A2', 'A1']);
  expect(rows[0]!.querySelector('[data-primary]')?.getAttribute('aria-label')).toBe('Primary');
  expect(rows[0]!.getAttribute('aria-description')).toContain('Primary');
  expect(rows[1]!.querySelector('[data-primary]')).toBeNull();
});

it('keeps the name line to the name, a star and the time: roles, labels and chief marks are second-level cues on the sentence line', async () => {
  const group = botGroup('A');
  group.bots!.members = { A1: { name: 'Reviewer', label: 'Release manager', primary: true }, A2: { name: 'Builder' } };
  const model = projectBotRoster([group], [], { status: () => 'idle', reply: () => ({ replyAt: Date.now(), preview: 'Done.' }) });
  const container = await render(<BotRoster model={model} groups={[group]} onSelect={() => {}} directoryControls={null} />);
  const row = container.querySelector('.lab-bot-chats .lab-bot-row')!;
  const nameLine = row.querySelector('.ui-list-row-title')!, sentenceLine = row.querySelector('.ui-list-row-subtitle')!;
  expect(nameLine.querySelector('.lab-bot-label, .lab-bot-role')).toBeNull();
  expect(sentenceLine.querySelector('.lab-bot-tags .lab-bot-label')?.textContent).toBe('Release manager');
  expect(nameLine.querySelector('.lab-bot-name')?.textContent).toBe('Reviewer');
  expect(nameLine.querySelector('[data-primary]')).not.toBeNull();
  expect(nameLine.querySelector('.lab-bot-time')).not.toBeNull();
});

it('gives every row a second line: a row without a message says so in the same place', async () => {
  const group = botGroup('A');
  const model = projectBotRoster([group], [], { status: () => 'unknown' });
  const container = await render(<BotRoster model={model} groups={[group]} onSelect={() => {}} directoryControls={null} />);
  const rows = [...container.querySelectorAll('.lab-bot-chats .lab-bot-row')];
  expect(rows.length).toBeGreaterThan(1);
  for (const row of rows) {
    expect(row.getAttribute('data-density')).toBe('roomy');
    expect(row.querySelector('.ui-list-row-subtitle .lab-bot-sentence')?.textContent).toBe('No messages yet');
  }
});

it('offers to start an assistant from an empty roster', async () => {
  const empty = botGroup('E'); empty.window.views = []; empty.window.selectedPrimaryViewId = null; empty.window.selectedViewId = null;
  const model = projectBotRoster([empty], [], { status: () => 'idle' });
  let started = 0;
  const container = await render(<BotRoster model={model} groups={[empty]} onSelect={() => {}} onNew={() => { started++; }} directoryControls={null} />);
  const action = [...container.querySelectorAll('button')].find(button => button.textContent === 'Start an assistant')!;
  await act(async () => action.click());
  expect(started).toBe(1);
});

/** The roster of a sidebar that manages groups: headings that fold, menus, an empty group kept, handles in Edit. */
const managed = (overrides: Partial<NonNullable<Parameters<typeof BotRoster>[0]['manage']>> = {}) => ({ menu: () => [], collapsed: new Set<string>(), onToggle: () => {}, defaultTitle: 'Ungrouped', editing: false,
  onMoveBot: () => {}, onPlaceGroup: () => {}, indexOf: () => 0, teamNote: () => undefined, ...overrides });
const renderManaged = (groups: WindowGroup[], manage: ReturnType<typeof managed>) => render(<BotRoster model={projectBotRoster(groups, [], { status: () => 'idle' })} groups={groups}
  onSelect={() => {}} directoryControls={null} manage={manage} />);

it('heads a lone group when it manages groups, folds a group by its heading, and counts what it hides', async () => {
  const group = botGroup('A');
  const toggled: string[] = [];
  const container = await renderManaged([group], managed({ onToggle: key => toggled.push(key) }));
  const toggle = container.querySelector<HTMLButtonElement>('.lab-chat-group-toggle')!;
  expect(toggle.textContent).toBe('A');
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  await act(async () => toggle.click());
  expect(toggled).toEqual(['A']);
  const folded = await renderManaged([group], managed({ collapsed: new Set(['A']) }));
  expect(folded.querySelector('.lab-chat-group-toggle')!.getAttribute('aria-expanded')).toBe('false');
  expect(folded.querySelector<HTMLElement>('.lab-chat-group-body')!.hidden).toBe(true);
  expect(folded.querySelector('.lab-chat-group-count')!.getAttribute('aria-label')).toBe('2 in this group');
});

it('keeps an empty group as a place to drop, and shows a handle on each row and each group heading only while editing', async () => {
  const empty = { ...botGroup('B'), window: { ...botGroup('B').window, views: [] }, bots: { rank: 'b', members: {} } } as WindowGroup;
  const groups = [botGroup('A'), empty];
  const idle = await renderManaged(groups, managed());
  expect(idle.querySelector('[data-chat-group="B"] .lab-chat-group-empty')!.textContent).toBe('No assistants yet. Drag one here.');
  expect(idle.querySelector('[data-drag-handle]')).toBeNull();
  const editing = await renderManaged(groups, managed({ editing: true }));
  expect([...editing.querySelectorAll('[data-drag-handle]')].map(item => item.getAttribute('aria-label'))).toEqual(['Drag to reorder A', 'Drag to move A1', 'Drag to move A2', 'Drag to reorder B']);
});

it('puts a group menu on each heading, and a short one on the default group, from the menu it is given', async () => {
  const labels: string[] = [];
  const container = await renderManaged([botGroup('A')], managed({ menu: section => { labels.push(section.title); return [{ label: 'Rename…', onSelect: () => {} }]; } }));
  expect(labels).toEqual(['A']);
  expect(container.querySelector('button[aria-label="Group actions: A"]')).not.toBeNull();
});

it('opens a row only outside Edit', async () => {
  const opened: BotPlace[] = [];
  const group = botGroup('A');
  const model = projectBotRoster([group], [], { status: () => 'idle' });
  const mount = (editing: boolean) => render(<BotRoster model={model} groups={[group]} onSelect={place => opened.push(place)} directoryControls={null} manage={managed({ editing })} />);
  const plain = await mount(false);
  await act(async () => visibleButton(plain, 'A1').click());
  expect(opened).toHaveLength(1);
  const editing = await mount(true);
  await act(async () => visibleButton(editing, 'A1').click());
  expect(opened).toHaveLength(1);
});

it('tints and scrolls to the group an address names, once, and shows the Hidden section after the list', async () => {
  const groups = [botGroup('A'), botGroup('B')];
  const scrolled: string[] = [];
  const original = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) { scrolled.push(this.dataset.groupId ?? ''); };
  try {
    const model = projectBotRoster(groups, [], { status: () => 'idle' });
    const mount = (focusGroup?: string) => <BotRoster model={model} groups={groups} onSelect={() => {}} directoryControls={null} manage={managed()} {...(focusGroup ? { focusGroup } : {})} hidden={<section className="lab-bot-hidden">Hidden</section>} />;
    const container = await render(mount('B'));
    expect(container.querySelector('[data-chat-group="B"]')!.hasAttribute('data-focus')).toBe(true);
    expect(container.querySelector('[data-chat-group="A"]')!.hasAttribute('data-focus')).toBe(false);
    expect(scrolled).toEqual(['B']);
    expect(container.querySelector('nav')!.lastElementChild!.className).toBe('lab-bot-hidden');
  } finally { if (original) HTMLElement.prototype.scrollIntoView = original; else delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView; }
});

it('marks a resting assistant, and shows a group heading its unread dot only while it is folded', async () => {
  const group = botGroup('A'); group.bots!.members.A1 = { name: 'A1', asleep: true };
  const model = projectBotRoster([group], [], { status: () => 'idle', reply: () => ({ replyAt: 5, preview: 'ok' }), unread: () => true });
  const mount = (collapsed: string[]) => render(<BotRoster model={model} groups={[group]} onSelect={() => {}} directoryControls={null} manage={managed({ collapsed: new Set(collapsed) })} />);
  const expanded = await mount([]);
  expect(expanded.querySelector('.lab-chat-group-head .lab-bot-section-unread')).toBeNull();
  expect([...expanded.querySelectorAll('.lab-bot-role')].map(item => item.textContent)).toEqual(['Resting']);
  const folded = await mount(['A']);
  expect(folded.querySelector('.lab-chat-group-head .lab-bot-section-unread')).not.toBeNull();
});

const subagentView = (id: string, parent: string, to: string, title = id) => ({ ...createWindowView(id, { ...botTarget(id), title, parentNativeSessionId: parent }, 'attached'), attachedTo: to });
function teamWithSubagents() {
  const group = botGroup('A');
  group.window.views.push(createWindowView('A3', botTarget('A3'), 'primary'), subagentView('review', 'A1', 'A1', 'Review transport'), subagentView('audit', 'A1', 'A1', 'Audit logs'));
  group.bots!.members = { A1: { name: 'Chief', botId: 'b_' + '1'.repeat(32) }, A2: { name: 'Staff', botId: 'b_' + '2'.repeat(32), chief: 'b_' + '1'.repeat(32) } };
  const states: Record<string, 'running' | 'waiting' | 'idle'> = { review: 'running', audit: 'waiting' };
  return { group, model: projectBotRoster([group], [], { status: session => states[session.nativeSessionId] ?? 'idle' }) };
}

it('nests a bot\'s subagents under its row, apart from a staff bot: no picture, a Subagent tag and a state, never a bot row', async () => {
  const { group, model } = teamWithSubagents();
  const container = await render(<BotRoster model={model} groups={[group]} onSelect={() => {}} directoryControls={null} />);
  const staff = visibleButton(container, 'Staff');
  expect(staff.querySelector('[data-chief]')?.textContent).toBe('Staff of Chief');
  expect(staff.querySelector('.orchard-avatar-body, [data-shape]')).not.toBeNull();
  const branch = container.querySelector('[data-subagents-of="A1"]')!;
  expect(branch.closest('.lab-bot-branch')?.querySelector('[data-bot-place]')?.getAttribute('data-bot-place')).toBe(JSON.stringify(['A', 'A1']));
  const rows = [...branch.querySelectorAll('[data-subagent-place]')];
  expect(rows.map(row => [row.querySelector('.lab-subagent-title')?.textContent, row.querySelector('.lab-subagent-tag')?.textContent, row.querySelector('.lab-subagent-state')?.textContent]))
    .toEqual([['Review transport', 'Subagent', 'Working'], ['Audit logs', 'Subagent', 'Waiting for you']]);
  expect(rows.every(row => row.querySelector('.orchard-avatar-body, [data-shape]') === null && !row.hasAttribute('data-bot-place') && row.closest('.lab-bot-member') === null)).toBe(true);
  expect([...container.querySelectorAll('[data-bot-place]')].map(row => row.getAttribute('data-bot-place'))).toEqual([JSON.stringify(['A', 'A1']), JSON.stringify(['A', 'A2']), JSON.stringify(['A', 'A3'])]);
  expect(container.querySelector('[data-subagents-of="A3"]')).toBeNull();
});

it('opens a subagent as a session carrying its parent, folds and unfolds its list, and dismisses it by a button', async () => {
  const { group, model } = teamWithSubagents();
  let selected: BotPlace | undefined; const dismissed: string[] = [];
  const container = await render(<BotRoster model={model} groups={[group]} onSelect={place => { selected = place; }} onDismissSubagent={child => dismissed.push(child.viewId)} directoryControls={null} />);
  await act(async () => visibleButton(container, 'Review transport · Subagent of Chief · Working').click());
  expect(selected).toEqual({ kind: 'session', session: { hostId: 'local', providerId: 'recorded', nativeSessionId: 'review', title: 'Review transport', parentNativeSessionId: 'A1' } });
  await act(async () => visibleButton(container, 'Dismiss Audit logs').click());
  expect(dismissed).toEqual(['audit']);
  const toggle = visibleButton(container, 'Hide subagents of Chief');
  await act(async () => toggle.click());
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(container.querySelector<HTMLElement>('.lab-subagents-body')!.hidden).toBe(true);
  expect(container.querySelector('.lab-subagent-rollup')?.getAttribute('data-state')).toBe('needs_you');
  await act(async () => visibleButton(container, 'Show subagents of Chief').click());
  expect(container.querySelector<HTMLElement>('.lab-subagents-body')!.hidden).toBe(false);
});

it('marks the open subagent as current', async () => {
  const { group, model } = teamWithSubagents();
  const container = await render(<BotRoster model={model} groups={[group]} place={{ kind: 'session', session: { hostId: 'local', providerId: 'recorded', nativeSessionId: 'audit', title: 'Audit logs', parentNativeSessionId: 'A1' } }} onSelect={() => {}} directoryControls={null} />);
  expect([...container.querySelectorAll('[data-subagent-place]')].map(row => row.hasAttribute('data-current'))).toEqual([false, true]);
  expect(visibleButton(container, 'Chief').getAttribute('aria-current')).toBeNull();
});

it('nests only the subagents that need you, work or ended within half an hour, newest activity first; the others wait behind Earlier, searchable', async () => {
  const group = botGroup('A'), now = Date.now(), minute = 60_000;
  group.window.views.push(subagentView('old', 'A1', 'A1', 'Old review'), subagentView('busy', 'A1', 'A1', 'Busy build'), subagentView('fresh', 'A1', 'A1', 'Fresh fix'),
    subagentView('stale', 'A1', 'A1', 'Stale audit'), subagentView('open', 'A1', 'A1', 'Open but old'));
  group.bots!.members = { A1: { name: 'Chief', botId: 'b_' + '1'.repeat(32) } };
  const states: Record<string, 'running' | 'idle'> = { busy: 'running' };
  const activity: Record<string, number> = { old: now - 120 * minute, busy: now - 40 * minute, fresh: now - 3 * minute, stale: now - 31 * minute, open: now - 500 * minute };
  const model = projectBotRoster([group], [], { status: session => states[session.nativeSessionId] ?? 'idle', activityAt: session => activity[session.nativeSessionId] });
  const container = await render(<BotRoster model={model} groups={[group]} onSelect={() => {}} directoryControls={null}
    place={{ kind: 'session', session: { hostId: 'local', providerId: 'recorded', nativeSessionId: 'open', title: 'Open but old', parentNativeSessionId: 'A1' } }} />);
  const branch = container.querySelector('[data-subagents-of="A1"]')!;
  const shown = () => [...branch.querySelectorAll('.lab-subagents-body > .lab-subagents [data-subagent-place] .lab-subagent-title')].map(title => title.textContent);
  expect(shown()).toEqual(['Fresh fix', 'Busy build', 'Open but old']);
  expect(branch.querySelector('.lab-subagent-count')?.textContent).toBe('3');
  const earlier = branch.querySelector<HTMLButtonElement>('.lab-subagents-earlier .orchard-disclosure-button')!;
  expect(earlier.textContent).toBe('Earlier 2');
  await act(async () => earlier.click());
  const older = () => [...branch.querySelectorAll('.lab-subagents-earlier [data-subagent-place] .lab-subagent-title')].map(title => title.textContent);
  expect(older()).toEqual(['Stale audit', 'Old review']);
  const search = branch.querySelector<HTMLInputElement>('.lab-subagents-earlier input[type="search"]')!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'audit'); search.dispatchEvent(new Event('input', { bubbles: true })); });
  expect(older()).toEqual(['Stale audit']);
});

const workView = (id: string, to: string, title = id) => ({ ...createWindowView(id, { ...botTarget(id), title, subSessionOf: botTarget('A1') }, 'attached'), attachedTo: to });
function teamWithWorkSessions() {
  const { group } = teamWithSubagents();
  group.window.views.push(workView('build', 'A1', 'Build the board'), workView('docs', 'A1', 'Write the docs'));
  const states: Record<string, 'running' | 'waiting' | 'idle'> = { review: 'running', audit: 'waiting', build: 'running', docs: 'waiting' };
  return { group, model: projectBotRoster([group], [], { status: session => states[session.nativeSessionId] ?? 'idle' }) };
}

it('nests a bot\'s work sessions in a list of their own beside its subagents: a Work session tag and a state, never a bot row', async () => {
  const { group, model } = teamWithWorkSessions();
  const container = await render(<BotRoster model={model} groups={[group]} onSelect={() => {}} directoryControls={null} />);
  const branch = container.querySelector('[data-work-sessions-of="A1"]')!;
  expect(branch.closest('.lab-bot-branch')?.querySelector('[data-subagents-of="A1"]')).not.toBeNull();
  expect(branch.querySelector('.lab-subagent-toggle')?.textContent).toContain('Work sessions of Chief');
  const rows = [...branch.querySelectorAll('[data-work-session-place]')];
  expect(rows.map(row => [row.querySelector('.lab-subagent-title')?.textContent, row.querySelector('.lab-subagent-tag')?.textContent, row.querySelector('.lab-subagent-state')?.textContent]))
    .toEqual([['Build the board', 'Work session', 'Working'], ['Write the docs', 'Work session', 'Waiting for you']]);
  expect(rows.every(row => row.getAttribute('data-kind') === 'work' && row.querySelector('.orchard-avatar-body, [data-shape]') === null && !row.hasAttribute('data-bot-place') && row.closest('.lab-bot-member') === null)).toBe(true);
  expect([...container.querySelectorAll('[data-subagent-place]')].map(row => row.querySelector('.lab-subagent-title')?.textContent)).toEqual(['Review transport', 'Audit logs']);
  expect([...container.querySelectorAll('[data-bot-place]')].map(row => row.getAttribute('data-bot-place'))).toEqual([JSON.stringify(['A', 'A1']), JSON.stringify(['A', 'A2']), JSON.stringify(['A', 'A3'])]);
});

it('says a work session whose turn ended while its background work runs is in the background, keeps it listed and rolls it up when folded, and says Done once the work ends (conversation-column V28)', async () => {
  const group = botGroup('A');
  group.bots!.members = { A1: { name: 'Chief', botId: 'b_' + '1'.repeat(32) } };
  group.window.views.push(workView('atlas', 'A1', 'Atlas package'));
  const old = Date.now() - 120 * 60_000;
  const model = (state: 'background' | 'idle') => projectBotRoster([group], [], { status: session => session.nativeSessionId === 'atlas' ? state : 'idle', activityAt: () => old });
  const container = await render(<BotRoster model={model('background')} groups={[group]} onSelect={() => {}} directoryControls={null} />);
  const row = () => container.querySelector('.lab-subagents-body > .lab-subagents [data-work-session-place]');
  expect(row()?.querySelector('.lab-subagent-state')?.textContent).toBe('In the background');
  expect(row()?.getAttribute('data-state')).toBe('background');
  await act(async () => visibleButton(container, 'Hide work sessions of Chief').click());
  expect(container.querySelector('[data-work-sessions-of] .lab-subagent-rollup')?.getAttribute('data-state')).toBe('background');
  await act(async () => visibleButton(container, 'Show work sessions of Chief').click());
  const done = await render(<BotRoster model={model('idle')} groups={[group]} onSelect={() => {}} directoryControls={null} />);
  // Ended two hours ago, it now waits behind Earlier, done.
  expect(done.querySelector('.lab-subagents-body > .lab-subagents [data-work-session-place]')).toBeNull();
  await act(async () => done.querySelector<HTMLButtonElement>('[data-work-sessions-of] .lab-subagents-earlier .orchard-disclosure-button')!.click());
  expect(done.querySelector('.lab-subagents-earlier [data-work-session-place] .lab-subagent-state')?.textContent).toBe('Done');
});

it('opens a work session as a plain session, folds its list apart from the subagents, dismisses it and marks it current', async () => {
  const { group, model } = teamWithWorkSessions();
  let selected: BotPlace | undefined; const dismissed: string[] = [];
  const container = await render(<BotRoster model={model} groups={[group]} onSelect={place => { selected = place; }} onDismissSubagent={child => dismissed.push(child.viewId)} directoryControls={null}
    place={{ kind: 'session', session: { hostId: 'local', providerId: 'recorded', nativeSessionId: 'docs', title: 'Write the docs' } }} />);
  await act(async () => visibleButton(container, 'Build the board · Work session of Chief · Working').click());
  expect(selected).toEqual({ kind: 'session', session: { hostId: 'local', providerId: 'recorded', nativeSessionId: 'build', title: 'Build the board' } });
  expect([...container.querySelectorAll('[data-work-session-place]')].map(row => row.hasAttribute('data-current'))).toEqual([false, true]);
  await act(async () => visibleButton(container, 'Dismiss Write the docs').click());
  expect(dismissed).toEqual(['docs']);
  await act(async () => visibleButton(container, 'Hide work sessions of Chief').click());
  expect(container.querySelector<HTMLElement>('[data-work-sessions-of] .lab-subagents-body')!.hidden).toBe(true);
  expect(container.querySelector<HTMLElement>('[data-subagents-of] .lab-subagents-body')!.hidden).toBe(false);
  expect(container.querySelector('[data-work-sessions-of] .lab-subagent-rollup')?.getAttribute('data-state')).toBe('needs_you');
});

it('words the work sessions list in Chinese', async () => {
  const { group, model } = teamWithWorkSessions();
  const container = await render(<LocaleContext.Provider value="zh"><BotRoster model={model} groups={[group]} onSelect={() => {}} directoryControls={null} /></LocaleContext.Provider>);
  expect(container.querySelector('[data-work-sessions-of="A1"] .lab-subagent-toggle')?.textContent).toContain('Chief 的工作会话');
  expect(container.querySelector('[data-work-session-place] .lab-subagent-tag')?.textContent).toBe('工作会话');
});

// Presence: one dot on the avatar says online, dormant, working, needs you or offline, with its words as the dot's accessible name and in the row's description.
const presenceRoster = async (options: Partial<BotRosterOptions>, zh = false) => {
  const group = botGroup('A');
  const model = projectBotRoster([group], [], { status: () => 'idle', host: () => ({ online: true, name: 'Mac mini' }), ...options });
  const tree = <BotRoster model={model} groups={[group]} onSelect={() => {}} directoryControls={null} />;
  const container = await render(zh ? <LocaleContext.Provider value="zh">{tree}</LocaleContext.Provider> : tree);
  return container;
};
const dotOf = (container: HTMLElement, name: string) => visibleButton(container, name).querySelector<HTMLElement>('.orchard-presence-dot');

it.each<[string, Partial<BotRosterOptions>, string, string]>([
  ['online', { residency: () => ({ resident: true }) }, 'Online', '在线'],
  ['dormant', { residency: () => ({ resident: false }) }, 'Dormant', '休眠'],
  ['working', { status: () => 'running', residency: () => ({ resident: true }) }, 'Working', '忙碌'],
  ['needs_you', { status: () => 'waiting', residency: () => ({ resident: true }) }, 'Needs you', '举手'],
  ['offline', { host: () => ({ online: false, name: 'Mac mini' }), status: () => 'offline' }, 'Offline', '离线'],
])('draws the %s dot on the avatar with its words in English and Chinese', async (state, options, english, chinese) => {
  const en = await presenceRoster(options);
  expect(dotOf(en, 'A1')?.dataset.presence).toBe(state);
  expect(dotOf(en, 'A1')?.getAttribute('aria-label')).toContain(english);
  expect(visibleButton(en, 'A1').getAttribute('aria-description')).toContain(english);
  const cn = await presenceRoster(options, true);
  expect(dotOf(cn, 'A1')?.getAttribute('aria-label')).toContain(chinese);
});

it('draws no dot until the Host\'s Controller has said whether the runtime is resident, and never a second mark beside the hand', async () => {
  expect(dotOf(await presenceRoster({}), 'A1')).toBeNull();
  const needing = await presenceRoster({ status: () => 'waiting', residency: () => ({ resident: false }) });
  expect(needing.querySelectorAll('.orchard-presence-dot')).toHaveLength(2);
  expect(needing.querySelector('.lab-bot-needs-you')).toBeNull();
});

it('says why a bot is offline in the dot\'s words, and reconnecting during the Host\'s grace', async () => {
  const failed = await presenceRoster({ residency: () => ({ resident: false, openFailure: 'native_unresponsive' }), host: () => ({ online: true, name: 'Mac mini' }) });
  expect(dotOf(failed, 'A1')?.getAttribute('aria-label')).toBe('Offline · Could not open: the command line did not answer');
  const missing = await presenceRoster({ provider: () => ({ name: 'Claude', available: false }), residency: () => ({ resident: false }) });
  expect(dotOf(missing, 'A1')?.getAttribute('aria-label')).toBe('Offline · Claude was not found on Mac mini, or is switched off');
  const grace = await presenceRoster({ status: () => 'offline', host: () => ({ online: false, reconnecting: true, name: 'Mac mini' }) }, true);
  expect(dotOf(grace, 'A1')?.getAttribute('aria-label')).toBe('重新连接中 · Mac mini正在重新连接');
});

it('keeps the Resting tag beside the presence: a resting bot is dormant and marked resting', async () => {
  const group = botGroup('A'); group.bots!.members.A1 = { name: 'A1', asleep: true };
  const model = projectBotRoster([group], [], { status: () => 'idle', host: () => ({ online: true }), residency: () => ({ resident: false }) });
  const container = await render(<BotRoster model={model} groups={[group]} onSelect={() => {}} directoryControls={null} />);
  expect(dotOf(container, 'A1')?.getAttribute('aria-label')).toBe('Dormant · Resting');
  expect(visibleButton(container, 'A1').textContent).toContain('Resting');
});

it('does not repeat the Resting mark in a resting bot\'s sentence: its last message, else the presence word', async () => {
  const group = botGroup('A'); group.bots!.members.A1 = { name: 'A1', asleep: true };
  const withReply = projectBotRoster([group], [], { status: () => 'idle', host: () => ({ online: true }), residency: () => ({ resident: false }), reply: () => ({ replyAt: 5, preview: 'Shipped it.' }) });
  const container = await render(<BotRoster model={withReply} groups={[group]} onSelect={() => {}} directoryControls={null} />);
  expect(visibleButton(container, 'A1').querySelector('.lab-bot-sentence')?.textContent).toBe('Shipped it.');
  const bare = projectBotRoster([group], [], { status: () => 'idle', host: () => ({ online: true }), residency: () => ({ resident: false }) });
  const quiet = await render(<BotRoster model={bare} groups={[group]} onSelect={() => {}} directoryControls={null} />);
  expect(visibleButton(quiet, 'A1').querySelector('.lab-bot-sentence')?.textContent).toBe('Dormant');
});
