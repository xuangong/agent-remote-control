import { act } from 'react';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WindowWorkspaceClient } from '@orchardworks/agent-client';
import { createWindowView, type WindowGroup } from '@orchardworks/agent-remote-protocol';
import { botGroup, botTarget, mountBotApp, seedGroup, until, visibleButton } from '../../test/bot-mode-fixtures.js';
import { SessionDirectoryClient } from '../../kernel/directory-client.js';
import { promptText, setPromptText } from '../../test/setup.js';

const dialogMethods = ['showModal', 'close'] as const;
const originalDialog = Object.fromEntries(dialogMethods.map(name => [name, Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, name)]));
beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value(this: HTMLDialogElement) { this.setAttribute('open', ''); } });
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value(this: HTMLDialogElement) { this.removeAttribute('open'); } });
});
/** The + menu of the sidebar header: Add, then New assistant. */
async function newAssistant(app: { button(name: string): HTMLElement }) {
  await act(async () => app.button('Add').click());
  await act(async () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent?.includes('New assistant'))!.click());
}
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); sessionStorage.clear(); });
afterAll(() => {
  for (const name of dialogMethods) {
    const original = originalDialog[name];
    if (original) Object.defineProperty(HTMLDialogElement.prototype, name, original);
    else delete (HTMLDialogElement.prototype as Partial<HTMLDialogElement>)[name];
  }
});

it.each(['deleted', 'hidden', 'ineligible'] as const)('shows the compact roster and unavailable notice immediately after the selected Bot becomes %s', async change => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 1180px)' || query === '(max-width: 760px)', addEventListener() {}, removeEventListener() {} }));
  const scope = `http://localhost/bot-compact-${change}/`; seedGroup(scope, botGroup('A'));
  history.replaceState(null, '', '/?mode=bot&section=A&bot=A1');
  const app = await mountBotApp(scope, { hosted: true });
  try {
    await until(() => expect(app.container.querySelector('.lab-bot-conversation [role="textbox"]')).not.toBeNull());
    const beforeUrl = location.href, editor = app.container.querySelector('.lab-bot-conversation [role="textbox"]')!;
    const group = structuredClone(app.hostedGroups.get('A')!); group.window.revision++;
    // A group keeps details only for its bots, so a view that stops being one loses its details too.
    if (change === 'deleted') { group.window.views = group.window.views.filter(view => view.id !== 'A1'); delete group.bots!.members.A1; }
    else if (change === 'hidden') group.bots!.members.A1 = { hidden: true };
    // A Side or a managed view stays a bot; a history view is no bot.
    else { group.window.views[0]!.binding = { ...group.window.views[0]!.binding!, sessionIntent: 'history' }; delete group.bots!.members.A1; }
    app.hostedGroups.set('A', group); await act(async () => app.workspace().refreshGroups());
    await until(() => expect(editor.isConnected).toBe(false));
    expect(app.container.querySelector<HTMLElement>('.lab-bot-roster')!.hidden).toBe(false);
    expect(app.container.querySelector('.lab-bot-roster [role="alert"]')?.textContent).toContain('unavailable');
    expect(app.button('Add')).toBeDefined(); expect(app.button('Retry')).toBeDefined();
    expect(location.href).toBe(beforeUrl); expect(app.sendMessages).toEqual([]);
  } finally { await app.close(); }
});

it('keeps the compact retained editor when access pauses a valid Bot', async () => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 1180px)' || query === '(max-width: 760px)', addEventListener() {}, removeEventListener() {} }));
  const scope = 'http://localhost/bot-compact-access/'; seedGroup(scope, botGroup('A'));
  history.replaceState(null, '', '/?mode=bot&section=A&bot=A1');
  const app = await mountBotApp(scope, { hosted: true });
  try {
    await until(() => expect(app.container.querySelector('.lab-bot-conversation [role="textbox"]')).not.toBeNull());
    const editor = app.container.querySelector<HTMLElement>('.lab-bot-conversation [role="textbox"]')!;
    await act(async () => app.setAccessReady(false));
    expect(editor.isConnected).toBe(true); expect(editor.closest('[hidden]')).toBeNull();
    expect(app.container.querySelector<HTMLElement>('.lab-bot-roster')!.hidden).toBe(true);
    await act(async () => app.setAccessReady(true));
    expect(app.container.querySelector('.lab-bot-conversation [role="textbox"]')).toBe(editor);
  } finally { await app.close(); }
});

it('compact Back restores the roster row and preserves the same editor without focusing it', async () => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 1180px)' || query === '(max-width: 760px)', addEventListener() {}, removeEventListener() {} }));
  const scope = 'http://localhost/bot-compact/'; seedGroup(scope, botGroup('A')); history.replaceState(null, '', '/?mode=bot');
  const app = await mountBotApp(scope);
  const row = () => app.row('A', 'A1');
  await act(async () => row().click());
  await until(() => expect(app.container.querySelector('.lab-bot-conversation [role="textbox"]')).not.toBeNull());
  const input = app.container.querySelector<HTMLElement>('.lab-bot-conversation [role="textbox"]')!;
  expect(document.activeElement).not.toBe(input);
  await act(async () => { setPromptText(input, 'retained'); input.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(async () => app.button('Back to chats').click());
  // Back pops the history entry the chat pushed, which the page learns from a later popstate event. Until then the open chat's
  // title, also named A1, holds the focus, so the wait is for the roster's own row.
  await until(() => { expect(row().closest('[hidden]')).toBeNull(); expect(document.activeElement).toBe(row()); });
  await act(async () => row().click());
  expect(app.container.querySelector('.lab-bot-conversation [role="textbox"]')).toBe(input);
  expect(promptText(input)).toBe('retained');
  await app.close();
});

it('goes back to the chat list from a chat on a phone with ‹ Chats, at the place it left', async () => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 1180px)' || query === '(max-width: 760px)', addEventListener() {}, removeEventListener() {} }));
  const scope = 'http://localhost/bot-phone-back/'; seedGroup(scope, botGroup('A')); history.replaceState(null, '', '/?mode=bot');
  const app = await mountBotApp(scope);
  try {
    const roster = () => app.container.querySelector<HTMLElement>('.lab-bot-roster')!;
    roster().scrollTop = 120;
    await act(async () => app.button('A1').click());
    await until(() => expect(app.container.querySelector('.lab-bot-conversation [role="textbox"]')).not.toBeNull());
    const back = app.button('Back to chats');
    // Like a phone's navigation bar: a chevron and the list's name, never a bare Back.
    expect(back.textContent).toBe('Chats');
    expect(back.querySelector('svg')).not.toBeNull();
    // A browser drops the scroll position of a list it stops displaying.
    roster().scrollTop = 0;
    // Back pops the history entry that opening the chat pushed, as the system back gesture does.
    await act(async () => back.click());
    await until(() => expect(roster().hidden).toBe(false));
    expect(roster().scrollTop).toBe(120);
  } finally { await app.close(); }
});

it('starts a new bot in its own group, named after its session, and opens its conversation', async () => {
  const scope = 'http://localhost/bot-new/'; seedGroup(scope, botGroup('A')); history.replaceState(null, '', '/?mode=bot');
  const create = vi.spyOn(SessionDirectoryClient.prototype, 'create').mockResolvedValue({ agentId: 'agent-N1', nativeSessionId: 'N1' });
  const app = await mountBotApp(scope);
  try {
    expect(app.container.querySelector('input[aria-label="Section title"]')).toBeNull();
    await newAssistant(app);
    const sheet = () => app.container.querySelector<HTMLDialogElement>('dialog:is(.orchard-sheet, .orchard-dialog)[open]');
    expect(sheet()?.querySelector('h2')?.textContent).toBe('New assistant');
    const provider = [...sheet()!.querySelectorAll('label')].find(label => label.textContent === 'Provider')!;
    expect(sheet()!.querySelector<HTMLSelectElement>(`select#${provider.htmlFor.replace(/:/g, '\\:')}`)?.selectedOptions[0]?.textContent).toBe('Recorded Provider');
    await act(async () => visibleButton(sheet()!, 'Start').click());
    await until(() => expect(create).toHaveBeenCalledTimes(1));
    const made = () => app.workspace().groups.find(group => group.window.views.some(view => view.binding?.nativeSessionId === 'N1'));
    await until(() => expect(made()).toBeDefined());
    expect(made()!.window.title).toBe('New session'); expect(made()!.presentation).toBeUndefined();
    // Its only bot detail is the avatar it was given at creation.
    expect(Object.keys(made()!.bots?.members ?? {})).toEqual(['main']); expect(Object.keys(made()!.bots!.members.main!)).toEqual(['picture']);
    await until(() => expect(new URL(location.href).searchParams.get('bot')).toBe('main'));
    expect(new URL(location.href).searchParams.get('section')).toBe(made()!.window.id);
    await until(() => expect(app.container.querySelector('.lab-bot-conversation [role="textbox"]')).not.toBeNull());
    expect(sheet()).toBeNull();
  } finally { await app.close(); }
});

it('names the group a new bot started once its session is named, keeps the bot\'s own name, and leaves a renamed group alone', async () => {
  const scope = 'http://localhost/bot-titles/';
  const started = (id: string, title: string): WindowGroup => ({ window: { schemaVersion: 3, id, revision: 0, title, selectedPrimaryViewId: 'main', selectedViewId: 'main',
    views: [createWindowView('main', { ...botTarget(`${id}-session`), title: 'New session' }, 'primary')] }, bots: { rank: id.toLowerCase(), members: {} } });
  seedGroup(scope, started('G', 'New session')); seedGroup(scope, started('R', 'Release'));
  history.replaceState(null, '', '/?mode=bot&section=G&bot=main');
  const app = await mountBotApp(scope, { hosted: true });
  try {
    await until(() => expect(app.container.querySelector('.lab-bot-conversation [role="textbox"]')).not.toBeNull());
    // The bot keeps its name: a session's title names its group and its conversation, never the assistant.
    const name = () => app.container.querySelector(`[data-bot-place='${JSON.stringify(['G', 'main'])}'] .lab-bot-name`)?.textContent;
    const before = name();
    await act(async () => app.emitTitle({ hostId: 'local', providerId: 'recorded', nativeSessionId: 'G-session', title: 'Fix the build', revision: 1 }));
    await until(() => expect(app.workspace().readGroup('G')?.window.title).toBe('Fix the build'));
    expect(app.workspace().readGroup('G')?.window.views[0]?.binding?.title).toBe('Fix the build');
    expect(before).toBeTruthy();
    expect(name()).toBe(before);
    await act(async () => app.container.querySelector<HTMLButtonElement>(`[data-bot-place='${JSON.stringify(['R', 'main'])}']`)!.click());
    await act(async () => app.emitTitle({ hostId: 'local', providerId: 'recorded', nativeSessionId: 'R-session', title: 'Ship notes', revision: 1 }));
    await until(() => expect(app.workspace().readGroup('R')?.window.views[0]?.binding?.title).toBe('Ship notes'));
    expect(app.workspace().readGroup('R')?.window.title).toBe('Release');
  } finally { await app.close(); }
});

it('keeps an unconfirmed new group and recovers that same creation on Retry', async () => {
  const scope = 'http://localhost/bot-new-uncertain/'; seedGroup(scope, botGroup('A')); history.replaceState(null, '', '/?mode=bot');
  vi.spyOn(SessionDirectoryClient.prototype, 'create').mockResolvedValue({ agentId: 'agent-N2', nativeSessionId: 'N2' });
  const app = await mountBotApp(scope, { hosted: true, serverProviders: true });
  let original!: WindowGroup, identity!: { operationId: string; issuedAt: number };
  const creation = vi.spyOn(WindowWorkspaceClient.prototype, 'createGroup').mockImplementation(async (group, operation) => {
    original = group; identity = operation!; throw new Error('Creation receipt unavailable.');
  });
  const recovery = vi.spyOn(WindowWorkspaceClient.prototype, 'recoverCreate').mockImplementation(async (window, operation) => {
    expect(window.id).toBe(original.window.id); expect(operation).toEqual(identity); app.hostedGroups.set(original.window.id, original); return original;
  });
  try {
    await newAssistant(app);
    await act(async () => visibleButton(app.container.querySelector('dialog:is(.orchard-sheet, .orchard-dialog)[open]')!, 'Start').click());
    await until(() => expect(app.container.textContent).toContain('The new group is not confirmed.'));
    expect(original.window.views[0]?.binding?.nativeSessionId).toBe('N2');
    await act(async () => app.button('Retry').click());
    expect(creation).toHaveBeenCalledOnce(); expect(recovery).toHaveBeenCalledOnce();
    await until(() => expect(new URL(location.href).searchParams.get('section')).toBe(original.window.id));
    expect(new URL(location.href).searchParams.get('bot')).toBe('main');
  } finally { await app.close(); }
});

it('shows the shared sidebar header with the wordmark and a top bar above the conversation', async () => {
  const scope = 'http://localhost/bot-shell-frame/'; seedGroup(scope, botGroup('A'));
  history.replaceState(null, '', '/?mode=bot&section=A&bot=A1');
  const app = await mountBotApp(scope);
  try {
    await until(() => expect(app.container.querySelector('.lab-bot-conversation [role="textbox"]')).not.toBeNull());
    const roster = app.container.querySelector<HTMLElement>('.lab-bot-roster')!;
    // The rail carries the modes and Search: the sidebar's header holds the wordmark and the + menu only.
    expect(roster.querySelector('.lab-sidebar-header nav, .lab-sidebar-header [aria-label="Search"]')).toBeNull();
    expect(roster.querySelector('.lab-sidebar-header-actions button[aria-label="Add"]')).not.toBeNull();
    expect(roster.querySelector('.lab-sidebar-header .orchard-wordmark')?.textContent).toBe('orchard');
    expect(app.container.querySelector('.lab-rail [aria-current="page"]')?.getAttribute('aria-label')).toBe('Chats');
    expect(app.container.querySelector('.lab-bot-conversation header.lab-assistant-top-bar h2 button.lab-assistant-title')?.getAttribute('aria-label')).toBe('A1');
    // The panels stay: the shell shortcut that hid the sidebar has nothing to hide in Bot mode.
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: '\\', code: 'Backslash', ctrlKey: !/Mac/.test(navigator.platform), metaKey: /Mac/.test(navigator.platform), bubbles: true, cancelable: true })); });
    expect(roster.hidden).toBe(false);
  } finally { await app.close(); }
});

it('keeps the Chats heading outside the roster and visually hidden, on desktop and on a phone', async () => {
  const listeners = new Set<(event: MediaQueryListEvent) => void>();
  let compact = false;
  vi.stubGlobal('matchMedia', (query: string) => ({ get matches() { return compact && (query === '(max-width: 1180px)' || query === '(max-width: 760px)'); }, media: query,
    addEventListener: (_: string, listener: (event: MediaQueryListEvent) => void) => { listeners.add(listener); }, removeEventListener: (_: string, listener: (event: MediaQueryListEvent) => void) => { listeners.delete(listener); } }));
  const scope = 'http://localhost/bot-shell-title/'; seedGroup(scope, botGroup('A'));
  history.replaceState(null, '', '/?mode=bot&section=A&bot=A1');
  const app = await mountBotApp(scope);
  try {
    await until(() => expect(app.container.querySelector('.lab-bot-conversation [role="textbox"]')).not.toBeNull());
    const main = app.container.querySelector<HTMLElement>('.lab-bot-workspace')!;
    const title = () => main.firstElementChild as HTMLElement;
    expect(title().tagName).toBe('H1'); expect(title().textContent).toBe('Chats');
    expect(title().classList.contains('agent-visually-hidden')).toBe(true);
    expect(main.querySelector('.lab-bot-roster h1')).toBeNull();
    await act(async () => { compact = true; listeners.forEach(listener => listener({ matches: true } as MediaQueryListEvent)); });
    const conversation = main.querySelector<HTMLElement>('.lab-bot-conversation')!;
    expect(conversation.hidden).toBe(false);
    expect(title().classList.contains('agent-visually-hidden')).toBe(true);
    await act(async () => app.button('Back to chats').click());
    expect(conversation.hidden).toBe(true);
    expect(title().classList.contains('agent-visually-hidden')).toBe(true);
  } finally { await app.close(); }
});

it('hides a group in Window mode or in Chats from its heading in the sidebar, whose Hidden section lists it and shows it again', async () => {
  const scope = 'http://localhost/bot-group-actions/'; seedGroup(scope, botGroup('A')); seedGroup(scope, botGroup('B', false)); history.replaceState(null, '', '/?mode=bot');
  const app = await mountBotApp(scope);
  try {
    const sidebar = () => app.container.querySelector<HTMLElement>('nav[aria-label="Chats"]')!;
    const choose = async (group: string, label: string) => {
      await act(async () => sidebar().querySelector<HTMLButtonElement>(`button[aria-label="Group actions: ${group}"]`)!.click());
      await act(async () => [...document.querySelectorAll<HTMLElement>(`[role="menu"][aria-label="Group actions: ${group}"] [role="menuitem"]`)].find(item => item.textContent === label)!.click());
    };
    await until(() => expect(sidebar().querySelector('button[aria-label="Group actions: B"]')).not.toBeNull());
    expect(app.container.querySelector('.lab-bot-hidden')).toBeNull();
    await choose('A', 'Hide in Window mode');
    await until(() => expect(app.workspace().readGroup('A')?.presentation).toEqual({ window: false }));
    await choose('A', 'Show in Window mode');
    await until(() => expect(app.workspace().readGroup('A')?.presentation).toBeUndefined());
    const names = [...sidebar().querySelectorAll('[data-chat-group="B"] .lab-bot-name')].map(name => name.textContent!);
    expect(names).toHaveLength(2);
    await choose('B', 'Hide in Chats');
    await until(() => expect(app.workspace().readGroup('B')?.presentation).toEqual({ bots: false }));
    await until(() => expect(app.container.querySelector('.lab-bot-hidden')?.textContent).toContain('Hidden (1)'));
    expect(sidebar().querySelector('[data-chat-group="B"]')).toBeNull();
    await act(async () => visibleButton(app.container.querySelector('.lab-bot-hidden')!, 'Hidden (1)').click());
    await act(async () => visibleButton(app.container.querySelector('.lab-bot-hidden')!, 'Group actions: B').click());
    await act(async () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent === 'Show in Chats')!.click());
    await until(() => expect(app.workspace().readGroup('B')?.presentation).toBeUndefined());
    await until(() => expect(sidebar().querySelector('[data-chat-group="B"]')).not.toBeNull());
    await until(() => expect(app.container.querySelector('.lab-bot-hidden')).toBeNull());
  } finally { await app.close(); }
});
