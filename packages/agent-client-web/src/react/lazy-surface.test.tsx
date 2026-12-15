// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { translator } from '@orchardworks/agent-client';
import { render } from '../test/setup.js';
import { lazySurface, SURFACE_PENDING_DELAY_MS } from './lazy-surface.js';
import { SURFACE_WORDS } from './surface-words.js';

afterEach(() => { vi.useRealTimers(); });
// jsdom has no modal dialogs; like a browser, showing one opens it and closing it queues nothing the tests wait for.
beforeAll(() => {
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: { configurable: true, value(this: HTMLDialogElement) { this.open = true; } },
    close: { configurable: true, value(this: HTMLDialogElement) { this.open = false; } },
  });
});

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

it('fails a dialog where it would have opened, a modal dialog of the kit with Retry that loads the chunk again', async () => {
  const chunk = controlledLoad();
  const { Later } = lazySurface(chunk.load, module => module.Panel, { frame: 'overlay' });
  const close = vi.fn();
  const container = await render(<main><Later label="Palette" onClose={close} /></main>);
  await act(async () => chunk.fail());
  const waiting = container.querySelector<HTMLDialogElement>('dialog.agent-surface-waiting')!;
  expect(waiting.open).toBe(true);
  expect(waiting.getAttribute('data-frame')).toBe('overlay');
  expect(waiting.querySelector('[role="alert"]')?.textContent).toContain(SURFACE_WORDS.en.unavailable);
  const buttons = [...waiting.querySelectorAll('button')];
  await act(async () => buttons.find(button => button.textContent === SURFACE_WORDS.en.retry)!.click());
  expect(chunk.load).toHaveBeenCalledTimes(2);
  await act(async () => chunk.succeed());
  expect(container.querySelector('[data-panel]')?.firstChild?.textContent).toBe('Palette');
  expect(container.querySelector('.agent-surface-waiting')).toBeNull();
});

it('lets a failed dialog be closed through its own onClose', async () => {
  const chunk = controlledLoad();
  const { Later } = lazySurface(chunk.load, module => module.Panel, { frame: 'overlay' });
  const close = vi.fn();
  const container = await render(<Later label="Sheet" onClose={close} />);
  await act(async () => chunk.fail());
  await act(async () => [...container.querySelectorAll('button')].find(button => button.textContent === SURFACE_WORDS.en.close)!.click());
  expect(close).toHaveBeenCalledOnce();
});

it('closes a failed dialog of a surface with no close of its own, and leaves the page to work', async () => {
  const chunk = controlledLoad();
  const { Later } = lazySurface(chunk.load, module => module.Panel, { frame: 'overlay' });
  const pageClick = vi.fn();
  const container = await render(<main><button type="button" data-page-action="" onClick={pageClick}>Act</button><Later label="Viewer" /></main>);
  await act(async () => chunk.fail());
  await act(async () => [...container.querySelectorAll('dialog button')].find(button => button.textContent === SURFACE_WORDS.en.close)!.click());
  expect(container.querySelector('.agent-surface-waiting')).toBeNull();
  container.querySelector<HTMLButtonElement>('[data-page-action]')!.click();
  expect(pageClick).toHaveBeenCalledOnce();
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
