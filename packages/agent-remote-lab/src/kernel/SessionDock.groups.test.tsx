import { assistantStatus } from '@orchardworks/agent-client';
import { act, useEffect, useState } from 'react';
import { expect, it, vi } from 'vitest';
import { render } from '../test/setup.js';
import { SessionDockProvider, SessionDockRail } from './SessionDock.js';

it('keeps every primary group mounted while selection, collapse and compact presentation change', async () => {
  const mounts = new Map<string, number>();
  const resized = vi.fn(), collapsed = vi.fn(), selected = vi.fn();
  let select!: (id: string) => void, compact!: (value: boolean) => void, collapse!: (value: boolean) => void;
  function Chat({ id }: { id: string }) { useEffect(() => { mounts.set(id, (mounts.get(id) ?? 0) + 1); }, [id]); return <textarea aria-label={`${id} draft`} defaultValue={id} />; }
  function Harness() {
    const [current, setCurrent] = useState('a'), [narrow, setNarrow] = useState(false), [minimized, setMinimized] = useState(false);
    select = setCurrent; compact = setNarrow; collapse = setMinimized;
    return <SessionDockProvider enabled={!narrow}><SessionDockRail compact={narrow} minimizedHeader={<button type="button" aria-label="View options">View</button>} primaryGroups={['a', 'b'].map(id => ({ id, title: id, width: 400, additionalWidth: id === 'a' ? 240 : 0, collapsed: id === 'a' && minimized, selected: id === current, content: <Chat id={id} /> }))}
      onSelectPrimaryGroup={selected} onResizePrimaryGroup={resized} onCollapsePrimaryGroup={collapsed} /></SessionDockProvider>;
  }
  const view = await render(<Harness />);
  const first = view.querySelector<HTMLTextAreaElement>('[aria-label="a draft"]')!;
  expect(first).not.toBeNull();
  const a = () => view.querySelector<HTMLElement>('[data-primary-group-id="a"]')!;
  expect(a().style.width).toBe('640px');
  expect(a().dataset.selected).toBe('true');
  await act(async () => a().dispatchEvent(new Event('pointerdown', { bubbles: true })));
  expect(selected).toHaveBeenCalledWith('a');
  await act(async () => view.querySelector('[aria-label="a width"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
  expect(resized).toHaveBeenCalledWith('a', 410);
  await act(async () => view.querySelector<HTMLButtonElement>('[aria-label="Minimize primary group: a"]')!.click());
  expect(collapsed).toHaveBeenCalledWith('a', true);
  await act(async () => collapse(true));
  expect(a().style.width).toBe('48px');
  expect(a().querySelector<HTMLElement>('.lab-primary-group-content')!.hidden).toBe(true);
  expect(a().querySelector('[aria-label="View options"]')?.closest('[hidden]')).toBeNull();
  expect(a().querySelector('[aria-label="View options"]')).not.toBeNull();
  await act(async () => view.querySelector<HTMLButtonElement>('[aria-label="Restore primary group: a"]')!.click());
  expect(collapsed).toHaveBeenCalledWith('a', false);
  await act(async () => { compact(true); select('b'); });
  expect(a().hidden).toBe(true);
  expect(view.querySelector<HTMLElement>('[data-primary-group-id="b"]')!.hidden).toBe(false);
  await act(async () => select('a'));
  expect(a().hidden).toBe(false);
  expect(a().querySelector<HTMLElement>('.lab-primary-group-content')!.hidden).toBe(false);
  expect(view.querySelector('[aria-label="a draft"]')).toBe(first);
  expect([...mounts.values()]).toEqual([1, 1]);
});

it('offers no minimize or restore in a compact layout, which shows one group at a time and does not minimize', async () => {
  const group = (id: string, collapsed: boolean) => ({ id, title: id, width: 640, collapsed, selected: id === 'a', content: <textarea aria-label={`${id} draft`} /> });
  const view = await render(<SessionDockRail compact primaryGroups={[group('a', true), group('b', false)]} onCollapsePrimaryGroup={vi.fn()} />);
  const names = () => [...view.querySelectorAll('button')].map(button => button.getAttribute('aria-label') ?? '');
  expect(names().filter(name => /^(Minimize|Restore) primary group/.test(name))).toEqual([]);
  expect(view.querySelector<HTMLElement>('[data-primary-group-id="a"] .lab-primary-group-content')!.hidden).toBe(false);
  expect(view.querySelectorAll('[role="separator"]')).toHaveLength(0);
});

it('retains attached widths during a primary group resize preview and commits only its own width', async () => {
  const { WindowLayoutContext } = await import('./window-workspace-context.js');
  const { createWindowView } = await import('@orchardworks/agent-remote-protocol');
  const resized = vi.fn();
  const view = await render(<WindowLayoutContext.Provider value={{ window: { schemaVersion: 3, id: 'window', title: 'Window', revision: 0, selectedPrimaryViewId: 'a', selectedViewId: 'a', views: [createWindowView('a', undefined, 'primary')] }, operate() {} }}>
    <SessionDockRail primaryGroups={[{ id: 'a', title: 'A', width: 400, additionalWidth: 240, collapsed: false, selected: true, content: <div>Attached session</div> }]} onResizePrimaryGroup={resized} />
  </WindowLayoutContext.Provider>);
  const pane = view.querySelector<HTMLElement>('[data-primary-group-id="a"]')!;
  const separator = pane.querySelector<HTMLElement>('[role="separator"]')!;
  separator.setPointerCapture = () => {};
  separator.hasPointerCapture = () => false;
  await act(async () => separator.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 100 })));
  await act(async () => separator.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 120 })));
  expect(pane.style.width).toBe('660px');
  expect(resized).not.toHaveBeenCalled();
  await act(async () => separator.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 120 })));
  expect(resized).toHaveBeenCalledTimes(1);
  expect(resized).toHaveBeenCalledWith('a', 420);
  expect(pane.style.width).toBe('640px');
});

it('does not change the selected view when using global controls inside a pane', async () => {
  const selected = vi.fn();
  const view = await render(<SessionDockProvider enabled><SessionDockRail
    primaryGroups={[{ id: 'a', title: 'A', width: 400, collapsed: false, selected: false,
      content: <div data-pane-selection-ignore><button type="button">View</button></div> }]}
    onSelectPrimaryGroup={selected} /></SessionDockProvider>);
  const button = view.querySelector<HTMLButtonElement>('button')!;
  await act(async () => { button.dispatchEvent(new Event('pointerdown', { bubbles: true })); button.focus(); });
  expect(selected).not.toHaveBeenCalled();
});

it('can close a minimized group without restoring or selecting it first', async () => {
  const selected = vi.fn(), closed = vi.fn();
  const view = await render(<SessionDockProvider enabled><SessionDockRail
    primaryGroups={[{ id: 'a', title: 'A', width: 400, collapsed: true, selected: false, content: <div>Conversation</div> }]}
    onSelectPrimaryGroup={selected} onClosePrimaryGroup={closed} /></SessionDockProvider>);
  const button = view.querySelector<HTMLButtonElement>('[aria-label="Close primary group: A"]')!;
  await act(async () => { button.dispatchEvent(new Event('pointerdown', { bubbles: true })); button.focus(); button.click(); });
  expect(closed).toHaveBeenCalledWith('a');
  expect(selected).not.toHaveBeenCalled();
});

it('folds a primary group into a rail with its bot\'s avatar and status badge, naming it in its tooltip', async () => {
  const collapsed = vi.fn();
  const view = await render(<SessionDockProvider enabled><SessionDockRail onCollapsePrimaryGroup={collapsed} primaryGroups={[{ id: 'a', title: 'Release check', width: 400, collapsed: true, selected: false,
    fold: { id: 'a', name: 'Release check', role: 'Team Leader', status: assistantStatus({ activity: 'waiting', asleep: false, waitingToSend: false }) }, content: <textarea aria-label="draft" /> }]} /></SessionDockProvider>);
  const pane = view.querySelector<HTMLElement>('[data-primary-group-id="a"]')!;
  const card = pane.querySelector<HTMLButtonElement>('button.lab-folded-bot')!;
  expect(card.getAttribute('aria-label')).toBe('Restore primary group: Release check');
  expect(card.getAttribute('aria-description')).toBe('Team Leader · Wants to ask you something');
  expect(card.querySelector<HTMLElement>('.orchard-avatar')?.dataset.mood).toBe('needs_you');
  expect(card.querySelector('.lab-folded-bot-status')?.getAttribute('data-attention')).toBe('true');
  expect(card.getAttribute('title')).toBe('Release check · Team Leader');
  expect(card.textContent).toBe('');
  // The conversation stays mounted, folded away.
  expect(pane.querySelector<HTMLElement>('.lab-primary-group-content')!.hidden).toBe(true);
  expect(pane.querySelector('[aria-label="draft"]')).not.toBeNull();
  await act(async () => card.click());
  expect(collapsed).toHaveBeenCalledWith('a', false);
});

it('dims the folded card of a sleeping bot, which rests unless it needs the owner', async () => {
  const pane = (activity: 'idle' | 'waiting') => <SessionDockProvider enabled><SessionDockRail onCollapsePrimaryGroup={vi.fn()} primaryGroups={[{ id: 'a', title: 'Night shift', width: 400, collapsed: true, selected: false,
    fold: { id: 'a', name: 'Night shift', asleep: true, status: assistantStatus({ activity, asleep: true, waitingToSend: false }) }, content: null }]} /></SessionDockProvider>;
  const view = await render(pane('idle'));
  const card = () => view.querySelector<HTMLButtonElement>('button.lab-folded-bot')!;
  expect(card().getAttribute('data-asleep')).toBe('true');
  expect(card().getAttribute('aria-description')).toBe('Resting. Wakes when you need it');
  expect(card().querySelector<HTMLElement>('.orchard-avatar')?.dataset.mood).toBe('resting');
  const waiting = await render(pane('waiting'));
  expect(waiting.querySelector('button.lab-folded-bot')!.getAttribute('aria-description')).toBe('Wants to ask you something');
  expect(waiting.querySelector<HTMLElement>('button.lab-folded-bot .orchard-avatar')?.dataset.mood).toBe('needs_you');
});

it('stands a collapsed tile as a 48 px rail, an avatar and a badge, and a fold of rows as its count', async () => {
  const view = await render(<SessionDockProvider enabled><SessionDockRail primaryGroups={[
    { id: 'bot', title: 'Release check', width: 400, collapsed: true, selected: false, content: <div />, fold: { id: 'bot', name: 'Release check', role: 'Side' } },
    { id: 'ended', title: 'Ended', width: 300, collapsed: true, selected: false, content: <div />, fold: { id: 'ended', name: 'Ended', count: 3 } },
    { id: 'plain', title: 'Notes', width: 400, collapsed: true, selected: false, content: <div /> }]}
    onCollapsePrimaryGroup={vi.fn()} onClosePrimaryGroup={vi.fn()} onRemovePrimaryGroup={vi.fn()} /></SessionDockProvider>);
  const pane = (id: string) => view.querySelector<HTMLElement>(`[data-primary-group-id="${id}"]`)!;
  for (const id of ['bot', 'ended', 'plain']) expect(pane(id).style.width).toBe('48px');
  expect(pane('bot').querySelector('.orchard-avatar')).not.toBeNull();
  expect(pane('bot').querySelector('.lab-folded-bot')!.getAttribute('title')).toBe('Release check · Side');
  expect(pane('ended').querySelector('.lab-folded-bot-count')?.textContent).toBe('3');
  expect(pane('ended').querySelector('.orchard-avatar')).toBeNull();
  expect(pane('ended').querySelector('.lab-folded-bot')!.getAttribute('title')).toBe('Ended');
});

it('in a shared Window, brings only the selected view\'s dock into view when docks mount, so a loaded Window starts at its selection', async () => {
  const { WindowLayoutContext } = await import('./window-workspace-context.js');
  const { createWindowView } = await import('@orchardworks/agent-remote-protocol');
  const { SessionViewPlacement } = await import('./SessionDock.js');
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 1; });
  vi.stubGlobal('cancelAnimationFrame', () => {});
  const revealed: string[] = [];
  const scroll = vi.fn(function (this: Element) { revealed.push(this.closest('[data-dock-id]')?.getAttribute('data-dock-id') ?? ''); });
  Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: scroll });
  try {
    const views = ['main', 'one', 'two'].map(id => createWindowView(id, undefined, id === 'main' ? 'primary' : 'dock'));
    await render(<WindowLayoutContext.Provider value={{ window: { schemaVersion: 3, id: 'window', title: 'Window', revision: 0, selectedPrimaryViewId: 'main', selectedViewId: 'two', views }, operate() {} }}>
      <SessionDockProvider enabled><SessionDockRail primaryGroups={[{ id: 'main', title: 'Main', width: 400, collapsed: false, selected: false, content: <div /> }]} />
        {['one', 'two'].map(id => <SessionViewPlacement key={id} id={id} title={id} visible dockRequest="open">{() => <p>{id}</p>}</SessionViewPlacement>)}
      </SessionDockProvider>
    </WindowLayoutContext.Provider>);
    // Every dock mounting used to reveal itself, so the last one won and a loaded Window opened scrolled away from its selection.
    expect(revealed).toEqual(['two']);
  } finally { delete (Element.prototype as Partial<Element>).scrollIntoView; vi.unstubAllGlobals(); }
});
