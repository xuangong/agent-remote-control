import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { MoveReadiness, MoveStatus, MoveTarget, PresenceRecord } from '@orchardworks/agent-remote-protocol';
import { MoveRefused } from '@orchardworks/agent-client';
import { render } from '../../test/setup.js';
import { MOVE_CHECK_DELAY_MS, MoveSection, type MoveChoice } from './MoveDialog.js';
import { StatusLog } from './StatusLog.js';

const click = (element: Element | null | undefined) => act(async () => { (element as HTMLElement).click(); });
const button = (root: ParentNode, text: string) => [...root.querySelectorAll('button')].find(item => item.textContent === text);
const settle = () => act(async () => { for (let turn = 0; turn < 5; turn++) await Promise.resolve(); });
// The target folder is checked a moment after the person stops changing the target; the clock is the test's.
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }); });
afterEach(() => { vi.useRealTimers(); });
const checked = () => act(async () => { await vi.advanceTimersByTimeAsync(MOVE_CHECK_DELAY_MS); });
const ready: MoveReadiness = { ready: true, checks: [{ key: 'folder', state: 'pass' }, { key: 'repository', state: 'pass' }, { key: 'same_repository', state: 'pass' },
  { key: 'branch', state: 'pending', code: 'branch_pending' }, { key: 'clean', state: 'pass' }, { key: 'provider', state: 'pass' }] };
const otherRepository: MoveReadiness = { ready: false, checks: [{ key: 'folder', state: 'pass' }, { key: 'repository', state: 'pass' }, { key: 'same_repository', state: 'fail', code: 'other_repository' },
  { key: 'branch', state: 'skipped' }, { key: 'clean', state: 'warn', code: 'local_changes', changes: 2 }, { key: 'provider', state: 'pass' }] };
const readyItems = (dialog: Element) => [...dialog.querySelectorAll('.lab-move-ready li')].map(item => [item.getAttribute('data-ok'), item.textContent]);
const hosts = [{ id: 'mac', name: 'Mac mini', online: true, providers: [{ providerId: 'claude', displayName: 'Claude Code' }] },
  { id: 'linux', name: 'Linux box', online: true, providers: [{ providerId: 'claude', displayName: 'Claude Code' }, { providerId: 'codex', displayName: 'Codex' }] },
  { id: 'away', name: 'Laptop', online: false, providers: [{ providerId: 'claude', displayName: 'Claude Code' }] }];
const base: MoveStatus = { botId: 'b_1', current: { hostId: 'mac', providerId: 'claude', cwd: '/work/parser' }, moves: [] };
function choice(over: Partial<MoveChoice> & { statuses?: MoveStatus[]; readiness?: (target: MoveTarget) => MoveReadiness } = {}) {
  const started: MoveTarget[] = [], checks: MoveTarget[] = [], statuses = over.statuses ?? [base];
  const move: MoveChoice = { name: 'Atlas', activity: 'idle', hosts, status: async () => statuses.length > 1 ? statuses.shift()! : statuses[0]!,
    start: async target => { started.push(target); return { ...base, move: { phase: 'checkpoint', target, by: 'person', startedAt: 1, updatedAt: 1, deadline: Date.now() + 600_000 } }; },
    check: async target => { checks.push(target); return over.readiness?.(target) ?? ready; }, ...over };
  return { move, started, checks };
}
async function openDialog(move: MoveChoice) {
  const container = await render(<MoveSection move={move} />);
  await settle();
  await click(button(container, 'Move to another computer…'));
  await settle();
  await checked();
  return document.querySelector('dialog.orchard-dialog') as HTMLElement;
}

it('offers the other computers, their agents and the folder, lists the checks, and starts the move', async () => {
  const { move, started } = choice();
  const dialog = await openDialog(move);
  expect(dialog.querySelector('h2')?.textContent).toBe('Move Atlas to another computer');
  const [host, provider] = [...dialog.querySelectorAll('select')];
  expect(host!.value).toBe('linux');
  expect([...provider!.options].map(option => option.textContent)).toEqual(['Claude Code', 'Codex']);
  expect((dialog.querySelector('input') as HTMLInputElement).value).toBe('/work/parser');
  expect([...dialog.querySelectorAll('.lab-move-checks li')].map(item => [item.getAttribute('data-ok'), item.textContent])).toEqual([
    ['true', '✓Linux box is connected'], ['true', '✓Linux box offers Claude Code'], ['true', '✓Atlas is not in the middle of a turn or waiting for you'],
    ['true', '✓Atlas has not moved in the last hour'], ['info', '→Atlas reaches a checkpoint first: subagents done, code pushed, a handoff note written, board current']]);
  // The folder there is checked on the target computer: it passes, and the branch waits for the bot's checkpoint.
  expect(readyItems(dialog)).toEqual([['true', '✓The folder exists on Linux box and may be opened'], ['true', '✓It is a git repository'], ['true', '✓It is the same repository as Atlas\'s folder'],
    ['pending', '…Checked once Atlas pushes its branch and reports ready.'], ['true', '✓It has no local changes']]);
  await act(async () => { provider!.value = 'codex'; provider!.dispatchEvent(new Event('change', { bubbles: true })); });
  await checked();
  await click(dialog.querySelector('[data-move-confirm]'));
  await settle();
  expect(started).toEqual([{ hostId: 'linux', providerId: 'codex', cwd: '/work/parser' }]);
  expect(dialog.querySelector('.lab-move-phase')?.textContent).toMatch(/^Waiting for Atlas to reach a checkpoint/);
  expect(button(dialog, 'Done')).toBeDefined();
});

it('keeps the move closed while a check fails, and says why', async () => {
  const { move } = choice({ activity: 'working' });
  const dialog = await openDialog(move);
  expect((dialog.querySelector('[data-move-confirm]') as HTMLButtonElement).disabled).toBe(true);
  expect(dialog.querySelector('.lab-move-refusal')?.textContent).toBe('The bot is in the middle of a turn; move it once the turn ends.');
  const host = dialog.querySelector('select')!;
  await act(async () => { host.value = 'away'; host.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(dialog.querySelector('.lab-move-refusal')?.textContent).toBe('That computer is not connected.');
});

it('checks the folder again when the target changes, and keeps Move closed until the folder is ready', async () => {
  const { move, checks } = choice({ readiness: target => target.cwd === '/work/lexer' ? otherRepository : ready });
  const dialog = await openDialog(move);
  expect(checks).toEqual([{ hostId: 'linux', providerId: 'claude', cwd: '/work/parser' }]);
  const input = dialog.querySelector('input') as HTMLInputElement;
  await act(async () => { const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!; set.call(input, '/work/lexer'); input.dispatchEvent(new Event('input', { bubbles: true })); });
  // While the person types, nothing is asked and Move waits.
  expect(checks.length).toBe(1);
  expect((dialog.querySelector('[data-move-confirm]') as HTMLButtonElement).disabled).toBe(true);
  expect(dialog.querySelector('.lab-move-ready [role="status"]')?.textContent).toBe('Checking the folder on Linux box…');
  await checked();
  expect(checks.at(-1)).toEqual({ hostId: 'linux', providerId: 'claude', cwd: '/work/lexer' });
  expect(readyItems(dialog)).toEqual([['true', '✓The folder exists on Linux box and may be opened'], ['true', '✓It is a git repository'], ['false', '✕The target repository is not the same as the source repository.'],
    ['skipped', '–Linux box can reach the branch Atlas pushes'], ['warn', '!It has 2 local changes; Atlas will find them there.']]);
  expect((dialog.querySelector('[data-move-confirm]') as HTMLButtonElement).disabled).toBe(true);
  expect(dialog.querySelector('.lab-move-refusal')?.textContent).toBe('The folder on that computer is not ready for the move.');
});

it('words a move the target refused after the bot reported ready', async () => {
  const failed: MoveReadiness = { ready: false, checks: [{ key: 'branch', state: 'fail', code: 'branch_unreachable', branch: 'move/atlas' }] };
  const { move } = choice({ statuses: [{ ...base, move: { phase: 'failed', failure: 'target_not_ready', reason: 'The target computer cannot reach branch move/atlas.', readiness: failed,
    target: { hostId: 'linux', providerId: 'claude', cwd: '/w' }, by: 'person', startedAt: 1, updatedAt: 1 } }] });
  const container = await render(<MoveSection move={move} />);
  await settle();
  expect(container.querySelector('.lab-move-phase')?.textContent).toBe('The move did not finish: The target computer cannot reach branch move/atlas (it may have no access).');
});

it('words a refusal of the Relay by its code and leaves the form usable', async () => {
  const { move } = choice({ start: async () => { throw new MoveRefused('target_overloaded', 'That computer is overloaded.'); } });
  const dialog = await openDialog(move);
  await click(dialog.querySelector('[data-move-confirm]'));
  await settle();
  expect(dialog.querySelector('.orchard-notice[data-tone="danger"]')?.textContent).toBe('That computer is overloaded (little free memory or a busy CPU).');
  expect((dialog.querySelector('[data-move-confirm]') as HTMLButtonElement).disabled).toBe(false);
});

it('shows the bot\'s proposal with its reason and opens the move to the computer it proposed', async () => {
  const { move } = choice({ statuses: [{ ...base, proposal: { at: 1, hostId: 'linux', providerId: 'codex', reason: 'Mac mini has been overloaded for an hour.' } }] });
  const container = await render(<MoveSection move={move} />);
  await settle();
  expect(container.querySelector('.lab-move-proposal')?.textContent).toContain('Atlas proposes moving to Linux box: Mac mini has been overloaded for an hour.');
  await click(button(container, 'Review the move'));
  await settle();
  const dialog = document.querySelector('dialog.orchard-dialog') as HTMLElement;
  const [host, provider] = [...dialog.querySelectorAll('select')];
  expect([host!.value, provider!.value]).toEqual(['linux', 'codex']);
});

it('says where a move under way stands, and how the last one ended', async () => {
  for (const [move, words] of [[{ phase: 'not_ready', reason: 'A subagent is still running.' }, 'Atlas is not ready: A subagent is still running.'], [{ phase: 'moved' }, 'Atlas moved to Linux box.'],
    [{ phase: 'moving' }, 'Atlas is ready; moving when its turn ends…']] as const) {
    const { move: choiceOf } = choice({ statuses: [{ ...base, move: { target: { hostId: 'linux', providerId: 'claude', cwd: '/w' }, by: 'person', startedAt: 1, updatedAt: 1, ...move } }] });
    const container = await render(<MoveSection move={choiceOf} />);
    await settle();
    expect(container.querySelector('.lab-move-phase')?.textContent).toBe(words);
  }
});

it('lists the bot\'s moves in its status log, newest first, with the computers\' names', async () => {
  const record: PresenceRecord = { botId: 'b_1', actions: [], history: [], moves: [
    { at: Date.now() - 60_000, from: { hostId: 'linux', providerId: 'codex', nativeSessionId: 'b' }, to: { hostId: 'mac', providerId: 'claude', nativeSessionId: 'c' }, by: 'bot' },
    { at: Date.now() - 7_200_000, from: { hostId: 'mac', providerId: 'claude', nativeSessionId: 'a' }, to: { hostId: 'linux', providerId: 'codex', nativeSessionId: 'b' }, by: 'person' }] };
  const container = await render(<StatusLog log={{ read: async () => record, act: async () => record, names: {}, hostName: id => hosts.find(host => host.id === id)?.name ?? id }} />);
  await settle();
  expect([...container.querySelectorAll('[data-move] strong')].map(item => item.textContent)).toEqual(['Moved from Linux box (codex) to Mac mini (claude)', 'Moved from Mac mini (claude) to Linux box (codex)']);
  expect([...container.querySelectorAll('[data-move] .lab-status-reason')].map(item => item.textContent)).toEqual(['proposed by the bot', 'by you']);
});
