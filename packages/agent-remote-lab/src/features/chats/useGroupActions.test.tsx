// @vitest-environment jsdom
import { act } from 'react';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { applyGroupOperation, type WindowGroup, type WindowGroupOperation } from '@orchardworks/agent-remote-protocol';
import { applyMoveSteps, type MoveStep } from '../../kernel/assistant-groups.js';
import { projectBotRoster } from '../../kernel/bot-roster.js';
import { botGroup } from '../../test/bot-mode-fixtures.js';
import { render } from '../../test/setup.js';
import { AssistantDirectory } from './AssistantDirectory.js';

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
const mount = (workspace: ReturnType<typeof workspaceOf>) => render(<AssistantDirectory model={projectBotRoster(workspace.groups, [], { status: () => 'idle', everyone: true })}
  workspace={workspace as unknown as Parameters<typeof AssistantDirectory>[0]['workspace']} onOpen={() => {}} />);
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
  const workspace = workspaceOf([botGroup('A'), botGroup('B')]);
  const container = await mount(workspace);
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
