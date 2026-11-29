// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { render, rerender } from '../../test/setup.js';
import { PageCards, pageTime, withoutTitleHeading } from './PageCards.js';
import type { PageView } from '../TaskDirectory.js';

const page: PageView = { pageId: 'pg_0a1b2c3d4e5f', botId: 'b_tracker', bot: 'tracker', title: 'Launch tracker', contents: '| Task | Owner |\n|---|---|\n| Ship | tracker |', version: 1, updatedAt: Date.UTC(2026, 10, 28, 9, 30), team: true };

it('shows a team page as one closed card with its writer and time, and opens to the rendered table', async () => {
  const container = await render(<PageCards pages={[page]} />);
  const card = container.querySelector('[data-page-card]')!;
  expect(card.getAttribute('aria-label')).toBe('Page: Launch tracker');
  expect(card.textContent).toContain('Launch tracker');
  expect(card.textContent).toMatch(/Updated by tracker /);
  expect(card.querySelector('table')).toBeNull();
  await act(async () => card.querySelector<HTMLButtonElement>('button')!.click());
  expect(card.querySelector('table')?.textContent).toContain('Ship');
  expect(card.querySelector('button')!.getAttribute('aria-expanded')).toBe('true');
});

it('is updated in place: a rewrite changes the card where it stands, keeps it open and adds no card', async () => {
  const container = await render(<PageCards pages={[page]} />);
  await act(async () => container.querySelector<HTMLButtonElement>('button')!.click());
  const first = container.querySelector('[data-page-card]')!;
  await rerender(container, <PageCards pages={[{ ...page, contents: '| Task | Owner |\n|---|---|\n| Ship | tracker |\n| Test | scout |', version: 2, updatedAt: page.updatedAt + 60_000 }]} />);
  const cards = container.querySelectorAll('[data-page-card]');
  expect(cards).toHaveLength(1);
  expect(cards[0]).toBe(first);
  expect(cards[0]!.textContent).toContain('Test');
  expect(cards[0]!.getAttribute('data-open')).toBe('true');
});

it('shows nothing without a page, and tells the time of today as a time and another day with its date', () => {
  const now = Date.UTC(2026, 10, 28, 12, 0);
  expect(pageTime(Date.UTC(2026, 10, 28, 9, 30), 'en', now)).toMatch(/\d{1,2}:30/);
  expect(pageTime(Date.UTC(2026, 10, 20, 9, 30), 'en', now)).toMatch(/Nov 20/);
});

it('leaves out a first heading that only repeats the card title, and keeps any other heading', async () => {
  expect(withoutTitleHeading('# Launch tracker\n\nWhere things stand.', 'Launch tracker')).toBe('Where things stand.');
  expect(withoutTitleHeading('# launch tracker #\n\n| a | b |', 'Launch Tracker')).toBe('| a | b |');
  expect(withoutTitleHeading('# Another title\n\ntext', 'Launch tracker')).toBe('# Another title\n\ntext');
  const container = await render(<PageCards pages={[{ ...page, contents: '# Launch tracker\n\nWhere things stand.' }]} />);
  await act(async () => container.querySelector<HTMLButtonElement>('button')!.click());
  expect(container.querySelector('.agent-page-card-body h1')).toBeNull();
  expect(container.querySelector('.agent-page-card-body')!.textContent).toBe('Where things stand.');
});

describe('on a phone', () => {
  const phone = (matches: boolean) => Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches, addEventListener() {}, removeEventListener() {} }) });
  beforeEach(() => {
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value: function (this: HTMLDialogElement) { this.setAttribute('open', ''); } });
    Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value: function (this: HTMLDialogElement) { this.removeAttribute('open'); } });
  });
  afterEach(() => { Reflect.deleteProperty(window, 'matchMedia'); });

  it('opens the page as a sheet with its title, not as a panel over the conversation, and Close hides it', async () => {
    phone(true);
    const container = await render(<PageCards pages={[page]} />);
    await act(async () => container.querySelector<HTMLButtonElement>('[data-page-card] button')!.click());
    expect(container.querySelector('.agent-page-card-body')).toBeNull();
    const dialog = document.querySelector('dialog.orchard-dialog')!;
    expect(dialog.querySelector('h2')!.textContent).toBe('Launch tracker');
    expect(dialog.querySelector('table')?.textContent).toContain('Ship');
    await act(async () => dialog.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click());
    expect(document.querySelector('dialog')).toBeNull();
    expect(container.querySelector('[data-page-card]')!.getAttribute('data-open')).toBeNull();
  });

  it('keeps the bounded panel on a wide screen', async () => {
    phone(false);
    const container = await render(<PageCards pages={[page]} />);
    await act(async () => container.querySelector<HTMLButtonElement>('[data-page-card] button')!.click());
    expect(container.querySelector('.agent-page-card-body table')).not.toBeNull();
    expect(document.querySelector('dialog')).toBeNull();
  });
});
