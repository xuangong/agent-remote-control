// @vitest-environment jsdom
import { act, useState } from 'react';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { applyGroupOperation, type WindowGroup, type WindowGroupOperation } from '@orchardworks/agent-remote-protocol';
import { applyMoveSteps, type MoveStep } from '../../kernel/assistant-groups.js';
import { projectBotRoster } from '../../kernel/bot-roster.js';
import { botGroup } from '../../test/bot-mode-fixtures.js';
import { render } from '../../test/setup.js';
import { BotRoster } from './BotRoster.js';
import { HiddenInChats } from './HiddenInChats.js';
import { useGroupActions } from './useGroupActions.js';
import { preloadBotSheets } from './lazy-bot-sheets.js';

// The sheets' code is warmed, as on a page that has been idle after its first rows.
beforeAll(() => preloadBotSheets());

const dialogMethods = ['showModal', 'close'] as const;
const originalDialog = Object.fromEntries(dialogMethods.map(name => [name, Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, name)]));
beforeAll(() => {
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value(this: HTMLDialogElement) { this.setAttribute('open', ''); } });
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value(this: HTMLDialogElement) { this.removeAttribute('open'); } });
});
afterAll(() => { for (const name of dialogMethods) { const original = originalDialog[name]; if (original) Object.defineProperty(HTMLDialogElement.prototype, name, original); else delete (HTMLDialogElement.prototype as Partial<HTMLDialogElement>)[name]; } });

/** A workspace that applies what it is asked as the Relay would, and records the order of its calls. */
function workspaceOf(groups: WindowGroup[]) {
  let state = [...groups]; const calls: string[] = [], steps: MoveStep[] = [];
  return { calls, steps, get groups() { return state; }, readGroup: (id: string) => state.find(group => group.window.id === id),
    operateGroup: vi.fn(async (id: string, operation: WindowGroupOperation) => { calls.push(`operate ${id}`); state = state.map(group => group.window.id === id ? applyGroupOperation(group, operation) : group); }),
    createGroup: vi.fn(async (title: string) => { calls.push(`create ${title}`); const id = 'made'; state = [...state, { window: { schemaVersion: 3, id, revision: 0, title, selectedPrimaryViewId: null, selectedViewId: null, views: [] }, bots: { rank: 'zz', members: {} } } as WindowGroup]; return id; }),
    moveAssistant: vi.fn(async (next: readonly MoveStep[]) => { calls.push('move'); steps.push(...next); state = applyMoveSteps(state, next); }),
    deleteGroup: vi.fn(async (id: string) => { calls.push(`delete ${id}`); state = state.filter(group => group.window.id !== id); }),
    rename: vi.fn() };
}
/** The sidebar as Chats mounts it: the roster with its group menus, and the Hidden section after it. */
function Sidebar({ workspace, hiddenOpen = false }: { workspace: ReturnType<typeof workspaceOf>; hiddenOpen?: boolean }) {
  const [open, setOpen] = useState(hiddenOpen);
  const actions = useGroupActions({ workspace: workspace as unknown as Parameters<typeof useGroupActions>[0]['workspace'], defaultTitle: 'Ungrouped' });
  const chats = projectBotRoster(workspace.groups, [], { status: () => 'idle' });
  const everyone = projectBotRoster(workspace.groups, [], { status: () => 'idle', everyone: true });
  return <>
    <BotRoster model={chats} groups={workspace.groups} onSelect={() => {}} directoryControls={null} manage={{ menu: actions.groupMenu, collapsed: new Set(), onToggle: () => {}, defaultTitle: 'Ungrouped', editing: false,
      onMoveBot: () => {}, onPlaceGroup: () => {}, indexOf: () => 0, teamNote: actions.teamNote }}
      menu={() => {}}
      hidden={<HiddenInChats model={everyone} groups={workspace.groups} defaultTitle="Ungrouped" open={open} onToggle={() => setOpen(value => !value)} actions={actions} hostName={id => id} compact={false} onOpen={() => {}} />} />
    {actions.sheets(everyone.sections.flatMap(section => section.rows))}
  </>;
}
const mount = (workspace: ReturnType<typeof workspaceOf>, hiddenOpen = false) => render(<Sidebar workspace={workspace} hiddenOpen={hiddenOpen} />);
const press = async (root: ParentNode, label: string) => act(async () => ([...root.querySelectorAll('button')].find(item => item.textContent?.trim() === label || item.getAttribute('aria-label') === label) as HTMLButtonElement).click());
const choose = async (container: ParentNode, group: string, item: string) => { await press(container, `Group actions: ${group}`); await act(async () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(entry => entry.textContent === item)!.click()); };
const sheet = () => document.querySelector('dialog[open]');

it('deletes an empty group at once', async () => {
  const workspace = workspaceOf([botGroup('A'), { ...botGroup('B'), window: { ...botGroup('B').window, views: [] }, bots: { rank: 'b', members: {} } }]);
  const container = await mount(workspace);
  await choose(container, 'B', 'Delete group');
  expect(workspace.calls).toEqual(['delete B']);
  expect(sheet()).toBeNull();
});

it('asks before deleting a group with assistants, then moves them to Ungrouped before the group goes', async () => {
  const workspace = workspaceOf([botGroup('A'), botGroup('B')]);
  const container = await mount(workspace);
  await choose(container, 'A', 'Delete group');
  expect(sheet()!.textContent).toContain('Delete “A”?');
  expect(sheet()!.textContent).toContain('The assistants in it move to “Ungrouped”.');
  expect(workspace.calls).toEqual([]);
  await press(sheet()!, 'Cancel');
  expect(workspace.calls).toEqual([]);
  await choose(container, 'A', 'Delete group');
  await press(sheet()!, 'Delete group');
  expect(workspace.calls).toEqual(['move', 'delete A']);
  expect(workspace.groups.map(group => group.window.id)).not.toContain('A');
  // Each assistant now has a group of its own, which the default group holds.
  expect(workspace.groups.filter(group => group.window.id !== 'B').map(group => group.window.views.map(view => view.id))).toEqual([['A1'], ['A2']]);
});

it('creates a group and moves the assistant into it from Move to group, in that order', async () => {
  const group = botGroup('A'); group.bots!.members.A1 = { name: 'A1', hidden: true };
  const workspace = workspaceOf([group, botGroup('B')]);
  const container = await mount(workspace, true);
  await press(container, 'More actions for A1');
  await act(async () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(entry => entry.textContent === 'Move to group…')!.click());
  await press(sheet()!, 'New group…');
  const input = sheet()!.querySelector<HTMLInputElement>('input[aria-label="Group name"]')!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Launch'); input.dispatchEvent(new Event('input', { bubbles: true })); });
  await press(sheet()!, 'Save');
  expect(workspace.calls).toEqual(['create Launch', 'move']);
  expect(workspace.steps.some(step => step.kind === 'transfer' && step.target === 'made' && step.viewId === 'A1')).toBe(true);
  expect(workspace.readGroup('made')!.window.views.map(view => view.id)).toEqual(['A1']);
});

const menuItem = (label: string) => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(entry => entry.textContent === label);
const hiddenSection = (container: ParentNode) => container.querySelector<HTMLElement>('.lab-bot-hidden');

it('offers Hide in Window mode and Hide in Chats in a group menu, and never lets both leave a group nowhere', async () => {
  const workspace = workspaceOf([botGroup('A'), botGroup('B')]);
  const container = await mount(workspace);
  await press(container, 'Group actions: A');
  expect(menuItem('Hide in Window mode')).toBeDefined();
  expect(menuItem('Hide in Chats')).toBeDefined();
  await act(async () => menuItem('Hide in Window mode')!.click());
  expect(workspace.readGroup('A')!.presentation).toEqual({ window: false });
  // A group that is in Chats alone cannot leave Chats: the item is there and disabled.
  await press(await mount(workspace), 'Group actions: A');
  expect(menuItem('Hide in Chats')!.getAttribute('aria-disabled')).toBe('true');
  expect(menuItem('Show in Window mode')).toBeDefined();
  await act(async () => menuItem('Show in Window mode')!.click());
  expect(workspace.readGroup('A')!.presentation).toBeUndefined();
});

it('hides a group in Chats from its menu and lists it in the Hidden section, which shows it again', async () => {
  const workspace = workspaceOf([botGroup('A'), botGroup('B')]);
  const container = await mount(workspace);
  expect(hiddenSection(container)).toBeNull();
  await press(container, 'Group actions: B');
  await act(async () => menuItem('Hide in Chats')!.click());
  expect(workspace.readGroup('B')!.presentation).toEqual({ bots: false });
  const after = await mount(workspace);
  const section = hiddenSection(after)!;
  expect(section.querySelector('[aria-expanded]')!.textContent).toBe('Hidden (1)');
  expect(section.querySelector('[aria-expanded]')!.getAttribute('aria-expanded')).toBe('false');
  await press(section, 'Hidden (1)');
  expect(section.querySelector('[data-hidden-group="B"]')).not.toBeNull();
  await press(section, 'Group actions: B');
  await act(async () => menuItem('Show in Chats')!.click());
  expect(workspace.readGroup('B')!.presentation).toBeUndefined();
});

it('lists an assistant hidden on its own, once, and shows it in Chats from its menu', async () => {
  const group = botGroup('A'); group.bots!.members.A1 = { name: 'A1', hidden: true };
  const workspace = workspaceOf([group, botGroup('B')]);
  const container = await mount(workspace, true);
  const section = hiddenSection(container)!;
  expect(section.querySelector('[aria-expanded]')!.textContent).toBe('Hidden (1)');
  expect(section.querySelectorAll('.lab-bot-member')).toHaveLength(1);
  await press(section, 'More actions for A1');
  await act(async () => menuItem('Show in Chats')!.click());
  expect(workspace.readGroup('A')!.bots!.members.A1).toEqual({ name: 'A1' });
});

it('leaves no Hidden section while nothing is hidden, and keeps its rows out of reach while it is closed', async () => {
  const none = await mount(workspaceOf([botGroup('A')]));
  expect(hiddenSection(none)).toBeNull();
  const group = botGroup('A'); group.bots!.members.A1 = { name: 'A1', hidden: true };
  const closed = await mount(workspaceOf([group]));
  expect(hiddenSection(closed)!.querySelector<HTMLElement>('.lab-hidden-body')!.hidden).toBe(true);
  expect(hiddenSection(closed)!.querySelector('.lab-bot-member')).toBeNull();
});
