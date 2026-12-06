import { act } from 'react';
import { translator } from '@orchardworks/agent-client';
import { LocaleContext } from '@orchardworks/agent-client-web/react';
import { render } from '../../test/setup.js';
import { AssistantDetails, type AssistantRef } from './AssistantDetails.js';
import { SessionsList } from './SessionsList.js';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WindowWorkspaceClient } from '@orchardworks/agent-client';
import { botGroup, mountBotApp, seedGroup, until, visibleButton } from '../../test/bot-mode-fixtures.js';

const dialogMethods = ['showModal', 'close'] as const;
const originalDialog = Object.fromEntries(dialogMethods.map(name => [name, Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, name)]));
beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value(this: HTMLDialogElement) { this.setAttribute('open', ''); } });
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value(this: HTMLDialogElement) { this.removeAttribute('open'); } });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); sessionStorage.clear(); });
afterAll(() => {
  for (const name of dialogMethods) {
    const original = originalDialog[name];
    if (original) Object.defineProperty(HTMLDialogElement.prototype, name, original);
    else delete (HTMLDialogElement.prototype as Partial<HTMLDialogElement>)[name];
  }
});

/** Presses an action of the assistant's name card, in its details beside the conversation (or of a group's header menu). */
async function choose(menu: string, label: string) {
  if (menu !== 'card') {
    await act(async () => document.querySelector<HTMLButtonElement>(`button[aria-label="${menu}"]`)!.click());
    const item = [...document.querySelectorAll<HTMLElement>(`[role="menu"][aria-label="${menu}"] [role="menuitem"]`)].find(entry => entry.textContent === label);
    if (!item) throw new Error(`No menu item ${label}`);
    await act(async () => item.click());
    return;
  }
  await until(() => expect(document.querySelector('.lab-assistant-details .lab-assistant-card-actions')).not.toBeNull());
  // One action stands on the card; the others are in its ⋯ menu.
  const shown = [...document.querySelectorAll<HTMLButtonElement>('.lab-assistant-details .lab-assistant-card-actions > button')].find(button => button.textContent === label);
  if (shown) { await act(async () => shown.click()); return; }
  await act(async () => document.querySelector<HTMLButtonElement>('.lab-assistant-details .lab-assistant-card-actions button[aria-label^="More actions for"]')!.click());
  const item = [...document.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]')].find(entry => entry.textContent === label);
  if (!item) throw new Error(`No card action ${label}`);
  await act(async () => item.click());
}
/** Opens a tab of the details (Now, Routines, Setup). */
async function showTab(root: ParentNode, name: string) {
  await until(() => expect(root.querySelector('.lab-details-tabs')).not.toBeNull());
  await act(async () => visibleButton(root.querySelector('.lab-details-tabs')!, name).click());
}
/** The rows of a settings card as [name, hint, value]. */
const settingRows = (root: ParentNode) => [...root.querySelectorAll('.lab-setting-row')].map(row =>
  [row.querySelector('.lab-setting-text strong')?.textContent, row.querySelector('.lab-setting-text small')?.textContent ?? '', row.querySelector('.lab-setting-control')?.textContent ?? '']);
const sectionTitles = (root: ParentNode) => [...root.querySelectorAll('.lab-details-panel .lab-setting-section-title')].map(heading => heading.textContent);
const sheet = () => document.querySelector<HTMLDialogElement>('dialog:is(.orchard-sheet, .orchard-dialog)[open]');
async function type(input: HTMLInputElement, value: string) {
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true })); });
}
async function open(name: string, groups: Parameters<typeof seedGroup>[1][], place: string) {
  const scope = `http://localhost/${name}/`;
  for (const group of groups) seedGroup(scope, group);
  history.replaceState(null, '', place);
  const app = await mountBotApp(scope, { hosted: true });
  await until(() => expect(app.container.querySelector('.lab-bot-conversation [role="textbox"]')).not.toBeNull());
  return app;
}
const row = (app: Awaited<ReturnType<typeof open>>, group: string, view: string) =>
  app.container.querySelector<HTMLButtonElement>(`nav[aria-label="Chats"] [data-bot-place='${JSON.stringify([group, view])}']`);

it('labels a bot from its card, shows the label beside its name, and clears it', async () => {
  const app = await open('bot-menu-label', [botGroup('A')], '/?mode=bot&section=A&bot=A1');
  try {
    await choose('card', 'Label…');
    expect(sheet()?.querySelector('h2')?.textContent).toBe('Label');
    await type(sheet()!.querySelector<HTMLInputElement>('input[aria-label="Label"]')!, 'Reviewer');
    await act(async () => visibleButton(sheet()!, 'Save').click());
    await until(() => expect(app.workspace().readGroup('A')?.bots?.members.A1).toEqual({ name: 'A1', label: 'Reviewer' }));
    expect(sheet()).toBeNull();
    expect(row(app, 'A', 'A1')?.querySelector('.lab-bot-label')?.textContent).toBe('Reviewer');
    await choose('card', 'Label…');
    expect(sheet()!.querySelector<HTMLInputElement>('input[aria-label="Label"]')!.value).toBe('Reviewer');
    await act(async () => visibleButton(sheet()!, 'Remove label').click());
    await until(() => expect(app.workspace().readGroup('A')?.bots?.members.A1).toEqual({ name: 'A1' }));
  } finally { await app.close(); }
});

it('gives a group formed from sessions its bot details in the same change as the label, without moving it', async () => {
  const app = await open('bot-menu-details', [botGroup('A', false), botGroup('B', false)], '/?mode=bot&section=B&bot=B1');
  try {
    const mutate = vi.mocked(WindowWorkspaceClient.prototype.mutate);
    const before = mutate.mock.calls.length;
    // The bot has no stored name: its first edit stores the one it is called by.
    const name = row(app, 'B', 'B1')?.getAttribute('aria-label');
    await choose('card', 'Label…');
    await type(sheet()!.querySelector<HTMLInputElement>('input[aria-label="Label"]')!, 'Lead');
    await act(async () => visibleButton(sheet()!, 'Save').click());
    await until(() => expect(app.workspace().readGroup('B')?.bots?.members.B1).toEqual({ label: 'Lead', name }));
    const sent = mutate.mock.calls.slice(before).map(([, mutation]) => mutation.operation);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ type: 'batch', operations: [{ type: 'bots.add' }, { type: 'bot.update', viewId: 'B1', details: { label: 'Lead', name } }] });
    // The group A and B keep their places: the sidebar lists them in catalog order.
    const sections = [...app.container.querySelectorAll('.lab-chat-group-title')].map(heading => heading.firstChild?.textContent);
    expect(sections.slice(0, 2)).toEqual(['A', 'B']);
  } finally { await app.close(); }
});

it('hides a bot in Bot mode while it stays a pane of its Window, with Undo, and the group shows it again', async () => {
  const app = await open('bot-menu-hide', [botGroup('A')], '/?mode=bot&section=A&bot=A1');
  try {
    await choose('card', 'Hide in Bot mode');
    await until(() => expect(app.workspace().readGroup('A')?.bots?.members.A1).toEqual({ name: 'A1', hidden: true }));
    await until(() => expect(row(app, 'A', 'A1')).toBeNull());
    expect(app.workspace().readGroup('A')?.window.views.some(view => view.id === 'A1')).toBe(true);
    expect(new URL(location.href).searchParams.get('bot')).toBeNull();
    expect(app.container.querySelector('.lab-bot-notice')?.textContent).toContain('Hidden in Bot mode');
    await act(async () => visibleButton(app.container, 'Undo').click());
    await until(() => expect(app.workspace().readGroup('A')?.bots?.members.A1).toEqual({ name: 'A1' }));
    await until(() => expect(row(app, 'A', 'A1')).not.toBeNull());
    expect(app.container.querySelector('.lab-bot-notice')).toBeNull();
    await choose('card', 'Hide in Bot mode');
    await until(() => expect(row(app, 'A', 'A1')).toBeNull());
    // The Hidden section of the sidebar still lists it and shows it in Chats again.
    await act(async () => visibleButton(app.container.querySelector('.lab-bot-hidden')!, 'Hidden (1)').click());
    await act(async () => visibleButton(app.container.querySelector('.lab-bot-hidden')!, 'More actions for A1').click());
    await act(async () => visibleButton(document.body, 'Show in Chats').click());
    await until(() => expect(app.workspace().readGroup('A')?.bots?.members.A1).toEqual({ name: 'A1' }));
    await until(() => expect(row(app, 'A', 'A1')).not.toBeNull());
  } finally { await app.close(); }
});

it('removes a bot and what closes with it from its group only after confirming', async () => {
  const group = botGroup('A');
  group.window.views.push({ ...group.window.views[0]!, id: 'A1-ask', placement: 'dock', bindingPolicy: 'managed', closeWith: 'A1', feature: { kind: 'ask', id: 'ask-1' },
    binding: { hostId: 'local', providerId: 'recorded', nativeSessionId: 'A1-ask', title: 'Why the delay?' } });
  const app = await open('bot-menu-remove', [group], '/?mode=bot&section=A&bot=A1');
  try {
    await choose('card', 'Remove assistant…');
    expect(sheet()?.querySelector('h2')?.textContent).toBe('Remove “A1”?');
    expect(sheet()?.textContent).toContain('Its session keeps running.');
    expect(sheet()?.textContent).toContain('1 Ask closes with it.');
    await act(async () => visibleButton(sheet()!, 'Cancel').click());
    expect(sheet()).toBeNull();
    expect(app.workspace().readGroup('A')?.window.views.map(view => view.id)).toContain('A1');
    await choose('card', 'Remove assistant…');
    await act(async () => visibleButton(sheet()!, 'Remove').click());
    await until(() => expect(app.workspace().readGroup('A')?.window.views.map(view => view.id)).toEqual(['A2']));
    await until(() => expect(row(app, 'A', 'A1')).toBeNull());
    expect(sheet()).toBeNull();
  } finally { await app.close(); }
});

it('shows where a bot runs in its details, beside its card, and closes them', async () => {
  const app = await open('bot-menu-info', [botGroup('A')], '/?mode=bot&section=A&bot=A1');
  try {
    const details = () => app.container.querySelector<HTMLElement>('.lab-assistant-details')!;
    await until(() => expect(details().querySelector('.lab-assistant-card-name')?.textContent).toBe('A1'));
    await showTab(details(), 'Setup');
    expect(settingRows(details())).toEqual(expect.arrayContaining([['Agent', '', 'Recorded Provider'], ['Runs on', '', 'Test Host']]));
    expect(details().textContent).not.toContain('before:');
    await act(async () => visibleButton(details(), 'Close details').click());
    expect(details().hidden).toBe(true);
    expect(app.container.querySelector('.lab-assistant-top-bar button.lab-assistant-title')?.getAttribute('aria-expanded')).toBe('false');
  } finally { await app.close(); }
});

it('puts a bot to sleep: quiet and dimmed in the roster, with Undo, and opening it wakes it everywhere', async () => {
  const app = await open('bot-menu-sleep', [botGroup('A')], '/?mode=bot&section=A&bot=A1');
  try {
    await choose('card', 'Sleep');
    await until(() => expect(app.workspace().readGroup('A')?.bots?.members.A1).toEqual({ name: 'A1', asleep: true }));
    const asleep = () => row(app, 'A', 'A1')!;
    expect(asleep().getAttribute('data-asleep')).toBe('true');
    // The Resting tag is the one paused mark; the sentence does not repeat it (V14): with no message and no presence known it keeps the empty-row words.
    expect(asleep().querySelector('.lab-bot-sentence')?.textContent).toBe('No messages yet');
    expect(new URL(location.href).searchParams.get('bot')).toBeNull();
    expect(app.container.querySelector('.lab-bot-notice')?.textContent).toContain('asleep');
    await act(async () => visibleButton(app.container, 'Undo').click());
    await until(() => expect(app.workspace().readGroup('A')?.bots?.members.A1).toEqual({ name: 'A1' }));
    await choose('card', 'Sleep');
    await until(() => expect(asleep().getAttribute('data-asleep')).toBe('true'));
    // Opening a sleeping bot wakes it.
    await act(async () => asleep().click());
    await until(() => expect(app.workspace().readGroup('A')?.bots?.members.A1).toEqual({ name: 'A1' }));
    await until(() => expect(app.container.querySelector('.lab-bot-conversation [role="textbox"]')).not.toBeNull());
  } finally { await app.close(); }
});

it('shows a bot that fell asleep while open as asleep, with Wake, and releases its conversation', async () => {
  const group = botGroup('A'); group.bots!.members.A1 = { name: 'A1', asleep: true };
  const scope = 'http://localhost/bot-asleep-open/'; seedGroup(scope, group);
  history.replaceState(null, '', '/?mode=bot&section=A&bot=A1');
  const app = await mountBotApp(scope, { hosted: true });
  try {
    await until(() => expect(app.container.querySelector('.lab-bot-asleep')).not.toBeNull());
    expect(app.workspace().readGroup('A')?.bots?.members.A1).toEqual({ name: 'A1', asleep: true });
    await act(async () => visibleButton(app.container.querySelector('.lab-bot-asleep')!, 'Wake').click());
    await until(() => expect(app.workspace().readGroup('A')?.bots?.members.A1).toEqual({ name: 'A1' }));
    await until(() => expect(app.container.querySelector('.lab-bot-asleep')).toBeNull());
  } finally { await app.close(); }
});

const reference = (overrides: Partial<AssistantRef> = {}): AssistantRef => ({
  id: 'chief', picture: { shape: 'triangle', color: '#ff8a3d', gaze: 1 }, name: 'Chief', label: 'Reviewer', role: 'Side',
  actions: [{ label: 'Label…', onSelect: () => {} }, { label: 'Sleep', onSelect: () => {} }],
  where: { host: 'Mac mini', online: false, provider: 'Claude Code', earlier: ['Codex'] },
  sessions: { session: { hostId: 'local', providerId: 'claude', nativeSessionId: 's7', title: 'Release notes' }, directory: '/Users/me/notes', sessionId: 'session-7' },
  process: { mode: 'process', device: 'concise', chooseForAssistant: () => {}, chooseForDevice: () => {} },
  settings: <p>Model: Opus</p>,
  files: [{ path: '/Users/me/notes/notes.md', change: 'modified', source: 'change', entryKey: 'e1', additions: 3, deletions: 1 }],
  ...overrides,
});

it("renders each section from the assistant's state, on the tab it belongs to, in the reader's language", async () => {
  const container = await render(<AssistantDetails assistant={reference()} surface="panel" onClose={() => {}} />);
  expect([...container.querySelectorAll('.lab-details-tabs button')].map(tab => tab.textContent)).toEqual(['Now', 'Setup']);
  expect(sectionTitles(container)).toEqual(['Sessions', 'Files']);
  expect(container.querySelector('.lab-assistant-card-name')?.textContent).toBe('Chief');
  // One line of its role; its actions are in the card's ⋯ menu when none stands visible.
  expect(container.querySelector('.lab-assistant-card-role')?.textContent).toBe('Side · Reviewer');
  expect(container.querySelector('.lab-assistant-card-actions button[aria-label="More actions for Chief"]')).not.toBeNull();
  expect([...container.querySelectorAll('.lab-assistant-card-actions button')].map(button => button.getAttribute('aria-label'))).toEqual(['More actions for Chief']);
  // A session is one two-line row; pressing it shows its working directory and ID.
  const session = container.querySelector('.lab-detail-row')!;
  expect(session.querySelector('.ui-list-row-title')?.textContent).toBe('Release notes');
  expect(container.querySelector('.lab-details-more')).toBeNull();
  await act(async () => session.querySelector<HTMLButtonElement>('button')!.click());
  expect([...container.querySelectorAll<HTMLInputElement>('.lab-details-more input')].map(input => input.value)).toEqual(['/Users/me/notes', 'session-7']);
  expect(container.querySelector('[data-change]')?.querySelector('.ui-list-row-title')?.textContent).toBe('notes.md');
  expect(container.querySelector('[data-change] .ui-list-row-subtitle')?.textContent).toBe('edited · +3 −1');
  await showTab(container, 'Setup');
  expect(sectionTitles(container)).toEqual(['Process', 'Where it works', 'Model and settings']);
  expect(settingRows(container).filter(row => row[0] === 'Agent' || row[0] === 'Runs on')).toEqual([['Agent', 'before: Codex', 'Claude Code'], ['Runs on', 'offline', 'Mac mini']]);
  expect(container.querySelector('[aria-label="This assistant"] [aria-pressed="true"]')?.textContent).toBe('Process');
  // The device's default, notifications and letters are in Settings > Assistants, not on the assistant.
  expect(container.querySelector('[aria-label="All assistants on this device"]')).toBeNull();
  const chinese = await render(<LocaleContext.Provider value="zh"><AssistantDetails assistant={reference({ files: [] })} surface="panel" onClose={() => {}} /></LocaleContext.Provider>);
  expect(sectionTitles(chinese)).toEqual(['会话', '文件']);
  expect(chinese.querySelector('.lab-details-empty')?.textContent).toBe(translator('zh')('details.noFiles'));
  await showTab(chinese, '设置');
  expect(sectionTitles(chinese)).toEqual(['过程显示', '它在哪里工作', '模型和设置']);
});

it('lists the chain newest first, marks the current session and offers Return to current from an earlier one', async () => {
  const entry = (id: string, title: string) => ({ hostId: 'local', providerId: 'claude', nativeSessionId: id, title });
  const opened: string[] = [];
  const container = await render(<SessionsList sessions={{ chain: { open: async session => { opened.push(session.nativeSessionId); return true; },
    navigation: { roleKey: 'role', history: true, session: entry('s2', 'Second'), current: entry('s3', 'Third'), predecessor: entry('s1', 'First'), ancestors: [] } } }} />);
  const items = [...container.querySelectorAll('.lab-detail-row')];
  expect(items.map(item => item.querySelector('.ui-list-row-title')?.textContent)).toEqual(['Third', 'Second', 'First']);
  expect(items.map(item => item.querySelector('.ui-list-row-subtitle')?.textContent)).toEqual(['current', 'earlier', 'earlier']);
  expect(items[1]!.querySelector('button')!.getAttribute('aria-current')).toBe('true');
  // An earlier session opens from its row; Return to current opens the current one.
  await act(async () => items[2]!.querySelector<HTMLButtonElement>('.lab-detail-row-main')!.click());
  await act(async () => [...container.querySelectorAll('a')].find(link => link.textContent === 'Return to current')!.click());
  expect(opened).toEqual(['s1', 's3']);
});

it("chooses the process mode for this assistant, keeping its other details, and offers no device default or notifications", async () => {
  const group = botGroup('A'); group.bots!.members.A1 = { name: 'A1', label: 'Reviewer' };
  const app = await open('bot-details-process', [group], '/?mode=bot&section=A&bot=A1');
  try {
    const details = () => app.container.querySelector<HTMLElement>('.lab-assistant-details')!;
    await showTab(details(), 'Setup');
    await until(() => expect(details().querySelector('[aria-label="This assistant"]')).not.toBeNull());
    await act(async () => visibleButton(details().querySelector('[aria-label="This assistant"]')!, 'Full').click());
    await until(() => expect(app.workspace().readGroup('A')?.bots?.members.A1).toEqual({ name: 'A1', label: 'Reviewer', process: 'full' }));
    expect(details().querySelector('[aria-label="All assistants on this device"]')).toBeNull();
    expect(sectionTitles(details())).not.toContain('Notifications');
    expect(localStorage.getItem('agent-remote:process-mode')).toBeNull();
  } finally { await app.close(); }
});

it("writes an assistant's mission in its details, keeping its other details, and clears it", async () => {
  const group = botGroup('A'); group.bots!.members.A1 = { name: 'A1', label: 'Reviewer' };
  const app = await open('bot-details-mission', [group], '/?mode=bot&section=A&bot=A1');
  try {
    const details = () => app.container.querySelector<HTMLElement>('.lab-assistant-details')!;
    const field = () => details().querySelector<HTMLTextAreaElement>('textarea')!;
    await showTab(details(), 'Setup');
    await until(() => expect(field()).not.toBeNull());
    expect(field().labels?.[0]?.textContent).toBe('Mission');
    expect(visibleButton(details(), 'Save').disabled).toBe(true);
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field(), 'Review every change before release.');
      field().dispatchEvent(new Event('input', { bubbles: true })); });
    await act(async () => visibleButton(details(), 'Save').click());
    await until(() => expect(app.workspace().readGroup('A')?.bots?.members.A1).toEqual({ name: 'A1', label: 'Reviewer', mission: 'Review every change before release.' }));
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field(), '  ');
      field().dispatchEvent(new Event('input', { bubbles: true })); });
    await act(async () => visibleButton(details(), 'Save').click());
    await until(() => expect(app.workspace().readGroup('A')?.bots?.members.A1).toEqual({ name: 'A1', label: 'Reviewer' }));
  } finally { await app.close(); }
});

it("lists an assistant's memory beside its mission, and adds, edits or deletes a fact in its details, keeping its other details", async () => {
  const group = botGroup('A');
  const facts = [{ id: 'f0000000a', text: 'Releases ship on Thursdays.' }, { id: 'f0000000b', text: 'The build takes 9 minutes.' }];
  group.bots!.members.A1 = { name: 'A1', label: 'Reviewer', mission: 'Review.', memory: facts };
  const app = await open('bot-details-memory', [group], '/?mode=bot&section=A&bot=A1');
  try {
    const details = () => app.container.querySelector<HTMLElement>('.lab-assistant-details')!;
    const items = () => [...details().querySelectorAll('.lab-memory-fact')].map(item => item.querySelector('.lab-memory-text')!.textContent);
    await showTab(details(), 'Setup');
    await until(() => expect(items()).toEqual(['Releases ship on Thursdays.', 'The build takes 9 minutes.']));
    const sections = sectionTitles(details());
    expect(sections.indexOf('Memory')).toBe(sections.indexOf('Mission') + 1);
    const row = (text: string) => [...details().querySelectorAll<HTMLElement>('.lab-memory-fact')].find(item => item.textContent!.includes(text))!;
    await act(async () => visibleButton(row('Thursdays'), 'Edit fact').click());
    const field = () => details().querySelector<HTMLInputElement>('input[aria-label="Fact"]')!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(), 'Releases ship on Fridays.');
      field().dispatchEvent(new Event('input', { bubbles: true })); });
    await act(async () => visibleButton(details(), 'Save fact').click());
    await until(() => expect(app.workspace().readGroup('A')?.bots?.members.A1).toEqual({ name: 'A1', label: 'Reviewer', mission: 'Review.',
      memory: [{ id: 'f0000000a', text: 'Releases ship on Fridays.' }, facts[1]] }));
    await act(async () => visibleButton(row('9 minutes'), 'Delete fact').click());
    await until(() => expect(app.workspace().readGroup('A')?.bots?.members.A1?.memory).toEqual([{ id: 'f0000000a', text: 'Releases ship on Fridays.' }]));
    await act(async () => visibleButton(row('Fridays'), 'Delete fact').click());
    await until(() => expect(app.workspace().readGroup('A')?.bots?.members.A1).toEqual({ name: 'A1', label: 'Reviewer', mission: 'Review.' }));
    await until(() => expect(details().textContent).toContain('Nothing learned yet.'));
    // The person adds a fact of their own; it gets an id the Relay accepts.
    const added = () => details().querySelector<HTMLInputElement>('input[aria-label="A fact it should keep"]')!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(added(), 'Ask Dana before a release.');
      added().dispatchEvent(new Event('input', { bubbles: true })); });
    await act(async () => visibleButton(details(), 'Add fact').click());
    await until(() => expect(app.workspace().readGroup('A')?.bots?.members.A1?.memory).toEqual([{ id: expect.stringMatching(/^f[0-9a-f]{8}$/), text: 'Ask Dana before a release.' }]));
  } finally { await app.close(); }
});

it('offers a standing bot\'s chief as the person or another standing bot, and moves it only when a different one is chosen', async () => {
  const moves: Array<string | null> = [];
  const chief = { current: { botId: 'b_' + '1'.repeat(32), name: 'Chief' }, choices: [{ botId: 'b_' + '1'.repeat(32), name: 'Chief' }, { botId: 'b_' + '2'.repeat(32), name: 'Scribe' }], move: (next: string | null) => { moves.push(next); } };
  const container = await render(<AssistantDetails assistant={{ id: 'a', name: 'Tracker', chief }} surface="panel" onClose={() => {}} />);
  const select = () => container.querySelector<HTMLSelectElement>('select')!;
  expect(select().labels?.[0]?.textContent).toBe('Chief');
  const save = () => [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Save')!;
  expect([...select().options].map(option => option.textContent)).toEqual(['You', 'Chief', 'Scribe']);
  expect(select().value).toBe('b_' + '1'.repeat(32));
  expect(save().disabled).toBe(true);
  const choose = async (value: string) => act(async () => { Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select(), value); select().dispatchEvent(new Event('change', { bubbles: true })); });
  await choose('b_' + '2'.repeat(32));
  expect(save().disabled).toBe(false);
  await act(async () => save().click());
  await choose('');
  await act(async () => save().click());
  expect(moves).toEqual(['b_' + '2'.repeat(32), null]);
});

it("changes an assistant's avatar from its card, for every device", async () => {
  const app = await open('bot-details-avatar', [botGroup('A')], '/?mode=bot&section=A&bot=A1');
  try {
    const details = () => app.container.querySelector<HTMLElement>('.lab-assistant-details')!;
    await until(() => expect(details().querySelector('button[aria-label="Change avatar"]')).not.toBeNull());
    await act(async () => details().querySelector<HTMLButtonElement>('button[aria-label="Change avatar"]')!.click());
    await act(async () => details().querySelector<HTMLButtonElement>('button[aria-label="Sideways triangle"]')!.click());
    await until(() => expect(app.workspace().readGroup('A')?.bots?.members.A1?.picture?.shape).toBe('sideways'));
    await act(async () => details().querySelector<HTMLButtonElement>('button[aria-label="Teal"]')!.click());
    await until(() => expect(app.workspace().readGroup('A')?.bots?.members.A1?.picture).toMatchObject({ shape: 'sideways', color: '#22b3c2' }));
  } finally { await app.close(); }
});

it("renames an assistant from its card: a click edits the name, Enter stores it for every device and Escape keeps it", async () => {
  const app = await open('bot-details-rename', [botGroup('A')], '/?mode=bot&section=A&bot=A1');
  try {
    const details = () => app.container.querySelector<HTMLElement>('.lab-assistant-details')!;
    await until(() => expect(details().querySelector('button[aria-label="Rename A1"]')).not.toBeNull());
    await act(async () => details().querySelector<HTMLButtonElement>('button[aria-label="Rename A1"]')!.click());
    const field = () => details().querySelector<HTMLInputElement>('input[aria-label="Name"]')!;
    expect(field().value).toBe('A1');
    await type(field(), 'Pebbles');
    await act(async () => field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    await until(() => expect(app.workspace().readGroup('A')?.bots?.members.A1?.name).toBe('Pebbles'));
    await until(() => expect(row(app, 'A', 'A1')?.getAttribute('aria-label')).toBe('Pebbles'));
    await act(async () => details().querySelector<HTMLButtonElement>('button[aria-label="Rename Pebbles"]')!.click());
    await type(field(), 'Something else');
    await act(async () => field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(details().querySelector('input[aria-label="Name"]')).toBeNull();
    expect(app.workspace().readGroup('A')?.bots?.members.A1?.name).toBe('Pebbles');
  } finally { await app.close(); }
});

it('calls a bot without a name by its generated name, never its title, and stores that name with its first edit', async () => {
  const group = botGroup('A'); group.bots!.members = {};
  const app = await open('bot-details-generated', [group], '/?mode=bot&section=A&bot=A1');
  try {
    const shown = row(app, 'A', 'A1')?.getAttribute('aria-label');
    expect(shown).toBeTruthy();
    expect(shown).not.toBe('A1');
    expect(app.container.querySelector('.lab-assistant-details .lab-assistant-card-name')?.textContent).toBe(shown);
    await choose('card', 'Sleep');
    await until(() => expect(app.workspace().readGroup('A')?.bots?.members.A1).toEqual({ name: shown, asleep: true }));
  } finally { await app.close(); }
});

it('keeps the tabs honest: Now first, Routines and Setup only when they have something, and one tab shows no tab control', async () => {
  const routines = { routines: [], zone: 'UTC', botPaused: false, pauseBot: async () => {}, save: async () => undefined, pause: async () => {}, remove: async () => {}, test: async () => {} };
  const container = await render(<AssistantDetails assistant={reference({ routines })} surface="panel" onClose={() => {}} />);
  const tabs = () => [...container.querySelectorAll('.lab-details-tabs button')].map(tab => [tab.textContent, tab.getAttribute('aria-pressed')]);
  expect(tabs()).toEqual([['Now', 'true'], ['Routines', 'false'], ['Setup', 'false']]);
  await showTab(container, 'Routines');
  expect(sectionTitles(container)).toEqual(['Unattended work', 'Routines']);
  expect(tabs()[1]).toEqual(['Routines', 'true']);
  // Every section has a title and the same container: no bare text button and no section without a heading.
  for (const tab of ['Now', 'Routines', 'Setup']) {
    await showTab(container, tab);
    for (const section of container.querySelectorAll('.lab-details-panel > section')) expect(section.querySelector('h3')?.textContent, `${tab} section`).toBeTruthy();
  }
  const only = await render(<AssistantDetails assistant={{ id: 'x', name: 'Only', files: [] }} surface="panel" onClose={() => {}} />);
  expect(only.querySelector('.lab-details-tabs')).toBeNull();
  expect(sectionTitles(only)).toEqual(['Files']);
});

it('shows a sub-session by a readable name on one line and its state and time on the next, never a protocol bracket', async () => {
  const { taskDirectory } = await import('../../features/tasks/task-directory.js');
  const { TaskDirectoryContext } = await import('@orchardworks/agent-client-web/react');
  const member = { hostId: 'mac', providerId: 'claude', responsibility: '', activity: 'idle' as const, summary: '', updatedAt: 1 };
  const team = (id: string, title: string) => ({ id, operationId: id, revision: 1, title, status: 'active', createdAt: 1, updatedAt: Date.now() - 42 * 60_000, source: { hostId: 'mac', providerId: 'claude', nativeSessionId: 'main', title: 'Main' }, messages: [],
    members: [{ ...member, id: `${id}-w`, role: 'leader', name: title, creation: 'ready', nativeSessionId: `${id}-s` }, { ...member, id: `${id}-o`, role: 'requester', name: 'Main', creation: 'ready', nativeSessionId: 'main' }],
    task: { title, brief: 'x', state: 'idle', createdAt: 1, updatedAt: Date.now() - 42 * 60_000 } }) as never;
  const directory = taskDirectory([team('a', 'csv-totals-exporter-for-the-quarterly-finance-review'), team('b', '[Message from Reviewer · m2fbe591d179b] Reviewer ready on shop-web')], () => {});
  const tasks = directory.owned({ providerId: 'claude', nativeSessionId: 'main' });
  const container = await render(<TaskDirectoryContext.Provider value={directory}><AssistantDetails assistant={{ id: 'x', name: 'X', tasks }} surface="panel" onClose={() => {}} /></TaskDirectoryContext.Provider>);
  const titles = [...container.querySelectorAll('.lab-assistant-tasks .ui-list-row-title')].map(title => title.textContent);
  expect(titles).toEqual(expect.arrayContaining(['csv-totals-exporter-for-the-quarterly-finance-review', 'Untitled session']));
  expect(container.textContent).not.toContain('[Message from');
  const subtitles = [...container.querySelectorAll('.lab-assistant-tasks .ui-list-row-subtitle')].map(line => line.textContent);
  expect(subtitles.every(line => line?.startsWith('Idle for 42 min · '))).toBe(true);
});
