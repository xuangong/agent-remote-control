// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { translator } from '@orchardworks/agent-client';
import { render } from '../test/setup.js';
import { lazySurface, SURFACE_PENDING_DELAY_MS } from './lazy-surface.js';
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

it('fails only its own surface, with Retry that loads the chunk again, while the page around it keeps working', async () => {
  const chunk = controlledLoad();
  const { Later } = lazySurface(chunk.load, module => module.Panel, { frame: 'overlay' });
  const pageClick = vi.fn(), close = vi.fn();
  const container = await render(<main><button type="button" data-page-action="" onClick={pageClick}>Act</button><Later label="Palette" onClose={close} /></main>);
  await act(async () => chunk.fail());
  const waiting = container.querySelector('.agent-surface-waiting')!;
  expect(waiting.getAttribute('data-frame')).toBe('overlay');
  expect(waiting.querySelector('[role="alert"]')?.textContent).toContain(SURFACE_WORDS.en.unavailable);
  container.querySelector<HTMLButtonElement>('[data-page-action]')!.click();
  expect(pageClick).toHaveBeenCalledOnce();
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
