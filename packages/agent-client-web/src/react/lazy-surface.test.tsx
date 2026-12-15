// @vitest-environment jsdom
import { act, useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { translator } from '@orchardworks/agent-client';
import { render } from '../test/setup.js';
import { lazySurface, SURFACE_PENDING_DELAY_MS, SurfacePlaceContext } from './lazy-surface.js';
import { SURFACE_WORDS } from './surface-words.js';

afterEach(() => { vi.useRealTimers(); });

function Panel({ label, onClose }: { label: string; onClose?: () => void }) {
  return <p data-panel="">{label}{onClose ? <button type="button" onClick={onClose}>x</button> : null}</p>;
}
/** A module load the test settles: the next call to `load` waits for the next `answer`. */
function controlledLoad() {
  const answers: Array<{ resolve(value: { Panel: typeof Panel }): void; reject(error: unknown): void }> = [];
  const load = vi.fn(() => new Promise<{ Panel: typeof Panel }>((resolve, reject) => { answers.push({ resolve, reject }); }));
  return { load, succeed: () => answers.shift()!.resolve({ Panel }), fail: () => answers.shift()!.reject(new TypeError('Failed to fetch dynamically imported module')) };
}

it('shows nothing for a quick load, a quiet loading line after the delay, then the surface in its place', async () => {
  vi.useFakeTimers();
  const chunk = controlledLoad();
  const { Later } = lazySurface(chunk.load, module => module.Panel);
  const container = await render(<main><h1>Page</h1><Later label="Ready" /></main>);
  expect(container.querySelector('.agent-surface-waiting')).toBeNull();
  await act(async () => { vi.advanceTimersByTime(SURFACE_PENDING_DELAY_MS); });
  expect(container.querySelector('.agent-surface-pending')?.getAttribute('role')).toBe('status');
  await act(async () => chunk.succeed());
  expect(container.querySelector('[data-panel]')?.textContent).toBe('Ready');
  expect(container.querySelector('.agent-surface-waiting')).toBeNull();
  expect(container.querySelector('h1')?.textContent).toBe('Page');
});

it('fails a dialog in a card of its own that leaves the page working, with Retry that loads the chunk again', async () => {
  const chunk = controlledLoad();
  const { Later } = lazySurface(chunk.load, module => module.Panel, { frame: 'overlay' });
  const pageClick = vi.fn(), close = vi.fn();
  const container = await render(<main><button type="button" data-page-action="" onClick={pageClick}>Act</button><Later label="Palette" onClose={close} /></main>);
  await act(async () => chunk.fail());
  const card = document.querySelector('.agent-surface-waiting')!;
  expect(card.getAttribute('data-frame')).toBe('overlay');
  // It stands above every part of the page, whatever frame opened it.
  expect(card.parentElement).toBe(document.body);
  expect(card.getAttribute('role')).toBe('dialog');
  expect(card.getAttribute('aria-modal')).toBe('false');
  expect(container.querySelector('dialog')).toBeNull();
  expect(card.querySelector('[role="alert"]')?.textContent).toContain(SURFACE_WORDS.en.unavailable);
  // The page around it works while it shows, and using the page does not close it.
  await act(async () => container.querySelector<HTMLButtonElement>('[data-page-action]')!.click());
  expect(pageClick).toHaveBeenCalledOnce();
  expect(close).not.toHaveBeenCalled();
  await act(async () => [...card.querySelectorAll('button')].find(button => button.textContent === SURFACE_WORDS.en.retry)!.click());
  expect(chunk.load).toHaveBeenCalledTimes(2);
  await act(async () => chunk.succeed());
  expect(container.querySelector('[data-panel]')?.firstChild?.textContent).toBe('Palette');
  expect(document.querySelector('.agent-surface-waiting')).toBeNull();
});

it('keeps a failure in place while it retries, until the chunk fails again or the surface replaces it in one step', async () => {
  const chunk = controlledLoad();
  const { Later } = lazySurface(chunk.load, module => module.Panel, { frame: 'overlay' });
  const container = await render(<main><Later label="Palette" onClose={() => {}} /></main>);
  await act(async () => chunk.fail());
  const card = document.querySelector('.agent-surface-waiting[data-failed]')!;
  const retry = () => [...card.querySelectorAll('button')].find(button => button.getAttribute('aria-busy') === 'true' || button.textContent === SURFACE_WORDS.en.retry)!;
  await act(async () => retry().click());
  // Trying again: the same card, still failed, says so on its disabled button.
  expect(document.querySelector('.agent-surface-waiting')).toBe(card);
  expect(card.hasAttribute('data-failed') && card.hasAttribute('data-retrying')).toBe(true);
  expect(retry().disabled).toBe(true);
  expect(retry().textContent).toBe(SURFACE_WORDS.en.loading);
  await act(async () => chunk.fail());
  expect(document.querySelector('.agent-surface-waiting')).toBe(card);
  expect(card.hasAttribute('data-retrying')).toBe(false);
  expect(retry().disabled).toBe(false);
  // A Retry that loads: no commit has neither the card nor the surface.
  const seen: string[] = [];
  const observer = new MutationObserver(() => seen.push(`${!!document.querySelector('.agent-surface-waiting')}/${!!container.querySelector('[data-panel]')}`));
  observer.observe(document.body, { childList: true, subtree: true, attributes: true });
  await act(async () => retry().click());
  await act(async () => chunk.succeed());
  observer.disconnect();
  expect(seen).not.toContain('false/false');
  expect(container.querySelector('[data-panel]')?.firstChild?.textContent).toBe('Palette');
  expect(document.querySelector('.agent-surface-waiting')).toBeNull();
});

it('closes a failed dialog through its own onClose, from Close or Escape', async () => {
  const chunk = controlledLoad();
  const { Later } = lazySurface(chunk.load, module => module.Panel, { frame: 'overlay' });
  const close = vi.fn();
  const container = await render(<Later label="Sheet" onClose={close} />);
  await act(async () => chunk.fail());
  await act(async () => [...document.querySelectorAll('.agent-surface-card button')].find(button => button.textContent === SURFACE_WORDS.en.close)!.click());
  expect(close).toHaveBeenCalledOnce();
  await act(async () => document.querySelector('.agent-surface-card button')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  expect(close).toHaveBeenCalledTimes(2);
});

it('closes a failed dialog with its surface when the place changes, as switching chats does', async () => {
  const chunk = controlledLoad();
  const { Later } = lazySurface(chunk.load, module => module.Panel, { frame: 'overlay' });
  const close = vi.fn();
  let move!: (place: string) => void;
  function Page() {
    const [place, setPlace] = useState('chat-a'); move = setPlace;
    return <SurfacePlaceContext.Provider value={place}><Later label="Share" onClose={close} /></SurfacePlaceContext.Provider>;
  }
  await render(<Page />);
  await act(async () => chunk.fail());
  expect(close).not.toHaveBeenCalled();
  await act(async () => move('chat-b'));
  expect(close).toHaveBeenCalledOnce();
});

it('closes a failed dialog of a surface with no close of its own', async () => {
  const chunk = controlledLoad();
  const { Later } = lazySurface(chunk.load, module => module.Panel, { frame: 'overlay' });
  const container = await render(<main><Later label="Viewer" /></main>);
  await act(async () => chunk.fail());
  await act(async () => [...document.querySelectorAll('.agent-surface-card button')].find(button => button.textContent === SURFACE_WORDS.en.close)!.click());
  expect(document.querySelector('.agent-surface-waiting')).toBeNull();
});

it('keeps an inline surface\'s failure in its own place on the page, beside what works', async () => {
  const chunk = controlledLoad();
  const { Later } = lazySurface(chunk.load, module => module.Panel);
  const pageClick = vi.fn();
  const container = await render(<main><button type="button" data-page-action="" onClick={pageClick}>Act</button><section data-place=""><Later label="Panel" /></section></main>);
  await act(async () => chunk.fail());
  expect(container.querySelector('[data-place] > div.agent-surface-waiting[data-frame="inline"] [role="alert"]')).not.toBeNull();
  expect(container.querySelector('dialog')).toBeNull();
  container.querySelector<HTMLButtonElement>('[data-page-action]')!.click();
  expect(pageClick).toHaveBeenCalledOnce();
});

it('shares one load between preload and render, and loads again after a failed preload', async () => {
  const chunk = controlledLoad();
  const surface = lazySurface(chunk.load, module => module.Panel);
  const first = expect(surface.preload()).rejects.toThrow();
  await act(async () => chunk.fail());
  await first;
  const second = surface.preload();
  const container = await render(<surface.Later label="Again" />);
  expect(chunk.load).toHaveBeenCalledTimes(2);
  await act(async () => chunk.succeed());
  await second;
  expect(container.querySelector('[data-panel]')?.textContent).toBe('Again');
});

it('renders a loaded surface in the frame that opens it', async () => {
  const surface = lazySurface(async () => ({ Panel }), module => module.Panel);
  await surface.preload();
  const container = await render(<surface.Later label="At once" />);
  expect(container.querySelector('[data-panel]')?.textContent).toBe('At once');
});

it('keeps the words outside the catalogue equal to the catalogue\'s', () => {
  for (const locale of ['en', 'zh'] as const) {
    const t = translator(locale);
    expect(SURFACE_WORDS[locale]).toEqual({ loading: t('common.loading'), unavailable: t('common.partUnavailable'), retry: t('common.retry'), close: t('common.close') });
  }
});
