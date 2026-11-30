import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { render } from '../../test/setup.js';
import type { WorkbenchModel, WorkbenchTile } from '../../features/windows/bot-workbench.js';
import { WorkbenchOverview } from './WorkbenchOverview.js';

const tile = (id: string, title: string, extra: Partial<WorkbenchTile> = {}): WorkbenchTile => ({ id, source: 'derived', title, folded: true, ...extra });
const model: WorkbenchModel = {
  botId: 'b1', main: tile('main', 'Dango', { source: 'main', state: 'idle' }), stored: [tile('note', 'My notes', { source: 'stored', mark: 'you' })],
  derived: [tile('sub:s1', 'Fix the build', { state: 'needs_input' }), tile('sub:s2', 'Read the logs', { state: 'working', currentStep: 'Reading the failing test' }),
    tile('sub:s3', 'Tidy imports', { state: 'idle' }), tile('sub:s4', 'Rename files', { state: 'idle' })],
  answerTiles: [], ended: [tile('sub:s5', 'Old job', { state: 'ended', ended: true }), tile('sub:s6', 'Older job', { state: 'ended', ended: true })],
  answers: [], loaded: true, botSubSessions: 4, attention: { needsYou: 1, working: 1 },
};
const props = () => ({ name: 'Dango', model, staff: [{ botId: 's', name: 'Pebbles' }], section: 'sessions' as const, ledger: <p data-ledger="">The ledger</p>,
  onSection: vi.fn(), onOpenTile: vi.fn(), onOpenAnswer: vi.fn(), onOpenWorkbench: vi.fn(), onOpenChat: vi.fn() });

it('is a list screen: a large title, one segmented control, and a row per session with its name, one status line and a chevron', async () => {
  const container = await render(<WorkbenchOverview {...props()} />);
  expect(container.querySelector('h2')!.textContent).toBe('Dango');
  expect(container.querySelectorAll('.orchard-segmented')).toHaveLength(1);
  expect([...container.querySelectorAll('.orchard-segmented button')].map(button => button.textContent)).toEqual(['Sessions', 'Ledger']);
  const row = container.querySelector<HTMLElement>('[data-tile="sub:s2"]')!;
  expect(row.classList.contains('ui-list-row')).toBe(true);
  expect(row.querySelector('.ui-list-row-title')!.textContent).toBe('Read the logs');
  expect(row.querySelector('.ui-list-row-subtitle')!.textContent).toBe('Reading the failing test');
  expect(row.querySelector('.orchard-avatar')).not.toBeNull();
  expect(row.querySelector('.ui-list-row-chevron')).not.toBeNull();
});

it('names the main conversation by the bot, with its session title beneath', async () => {
  const container = await render(<WorkbenchOverview {...props()} name="Atlas" model={{ ...model, main: tile('main', 'Plan the 2.0 release', { source: 'main', state: 'idle' }) }} />);
  const row = container.querySelector<HTMLElement>('[data-tile="main"]')!;
  expect(row.querySelector('.ui-list-row-title')!.textContent).toBe('Atlas');
  expect(row.querySelector('.ui-list-row-subtitle')!.textContent).toContain('Plan the 2.0 release');
});

it('draws the bot own row with its stored picture, as Chats does', async () => {
  const picture = { shape: 'triangle', color: '#ff8a3d', gaze: 1 } as const;
  const pictureOf = (botId: string) => botId === 'b1' ? picture : botId === 's' ? { shape: 'circle', color: '#3d8bff', gaze: 2 } as const : undefined;
  const plain = await render(<WorkbenchOverview {...props()} />);
  const generated = plain.querySelector('[data-tile="main"] .orchard-avatar')!.outerHTML;
  const container = await render(<WorkbenchOverview {...props()} pictureOf={pictureOf} />);
  expect(container.querySelector('[data-tile="main"] .orchard-avatar')!.outerHTML).not.toBe(generated);
  expect(container.querySelector('[data-tile="main"] .orchard-avatar')!.outerHTML).toContain('#ff8a3d');
  expect(container.querySelector('.lab-workbench-rows [data-tile="sub:s2"] .orchard-avatar')!.outerHTML).not.toContain('#ff8a3d');
});

it('heads each group with its count, except the main conversation', async () => {
  const container = await render(<WorkbenchOverview {...props()} />);
  const heads = [...container.querySelectorAll('h3')].map(head => head.textContent);
  expect(heads).toEqual(['Main conversation', 'Needs you (1)', 'Working (1)', 'Idle (2)', 'Added by you (1)', 'Staff']);
});

it('folds the ended sessions into one disclosure that opens on a tap', async () => {
  const container = await render(<WorkbenchOverview {...props()} />);
  const toggle = [...container.querySelectorAll('button')].find(button => button.textContent === 'Ended (2)')!;
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(container.querySelector('[data-tile="sub:s5"]')).toBeNull();
  await act(async () => toggle.click());
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(container.querySelectorAll('[data-tile^="sub:s"][data-state="ended"]')).toHaveLength(2);
});

it('has no loose button but the segmented control, Open in chat and the rows', async () => {
  const container = await render(<WorkbenchOverview {...props()} />);
  expect(container.querySelector('.lab-workbench-overview-ledger')).toBeNull();
  const own = [...container.querySelectorAll('button')].filter(button => !button.closest('.orchard-segmented') && !button.closest('.ui-list-row-chevron') && !button.classList.contains('ui-list-row') && !button.classList.contains('orchard-disclosure-button'));
  expect(own.map(button => button.textContent)).toEqual(['Open in chat']);
});

it('shows the ledger in place of the sessions when its segment is chosen, and opens a row or a staff workbench', async () => {
  const p = props();
  const sessions = await render(<WorkbenchOverview {...p} />);
  await act(async () => sessions.querySelector<HTMLElement>('[data-tile="sub:s1"]')!.click());
  expect(p.onOpenTile).toHaveBeenCalledWith('sub:s1');
  await act(async () => [...sessions.querySelectorAll('button')].find(button => button.textContent === 'Pebbles')!.click());
  expect(p.onOpenWorkbench).toHaveBeenCalledWith('s');
  await act(async () => [...sessions.querySelectorAll<HTMLElement>('.orchard-segmented button')][1]!.click());
  expect(p.onSection).toHaveBeenCalledWith('ledger');
  const ledger = await render(<WorkbenchOverview {...p} section="ledger" />);
  expect(ledger.querySelector('[data-ledger]')).not.toBeNull();
  expect(ledger.querySelector('[data-tile]')).toBeNull();
});
