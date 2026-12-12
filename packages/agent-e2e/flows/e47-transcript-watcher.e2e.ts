// E47 (transcript watcher, history-backfill.md): a session nobody opened has 600 rows of old history, and a terminal goes on writing to
// it while the Controller holds no runtime of it. The Controller follows the transcript and appends only what is written; search finds
// a word the terminal wrote seconds ago and none of the old history, says from when it searches, and the palette opens the chat at the
// word straight from its journal. The flow prints how long a written word took to become searchable and how fast the chat opened.
import type { Browser, Page } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { row, SCRIPTED_PROVIDER, startStack, type HistoryEntry, type Stack } from '@orchardworks/agent-e2e/stack';
import { launchBrowser, openPage } from './browser.js';
import { waitForEntries } from './page.js';

const ROWS = 600;
const now = Date.now();
let stack: Stack; let browser: Browser;
/** When the Controller was connected: the watcher began then. */
let stackReadyAt = 0;

/** 600 old rows a minute apart; row 5 says a word that was written before the watcher began. */
function oldHistory(): HistoryEntry[] {
  return Array.from({ length: ROWS }, (_, at) => {
    const text = at === 5 ? 'Pelican crossing approved for the north gate' : `Row ${at} about the release plan`;
    const observation = row(SCRIPTED_PROVIDER, 'history', `dormant:r${at}`, { role: at % 2 ? 'assistant' : 'user', text }, at + 1);
    return { observation: { ...observation, occurredAt: now - (ROWS - at) * 60_000 } };
  });
}

beforeAll(async () => {
  stack = await startStack({ nativeTimeline: true, watcherLimits: { pollMs: 200, listMs: 200 }, sessions: {
    dormant: { title: 'Dormant', history: oldHistory() },
    other: { title: 'Other', history: [{ role: 'user', text: 'Hello other' }, { role: 'assistant', text: 'Hi there' }] },
  } });
  stackReadyAt = Date.now();
  browser = await launchBrowser();
});
afterAll(async () => { await browser?.close(); await stack?.close(); });

const relaySearch = (page: Page, query: string) => page.evaluate(async words => {
  const { basePath } = await (await fetch('/auth/status')).json() as { basePath: string };
  const response = await fetch(`${basePath}v1/search?q=${encodeURIComponent(words)}`, { credentials: 'same-origin' });
  return await response.json() as { matches: Array<{ nativeSessionId: string; itemKey: string }>; complete: boolean; reach?: number };
}, query);

const inView = (page: Page, text: string) => page.evaluate(needle => {
  const timeline = document.querySelector('[data-testid="timeline"]');
  const entry = [...document.querySelectorAll<HTMLElement>('.agent-timeline-entry')].find(node => node.textContent?.includes(needle));
  if (!timeline || !entry) return false;
  const outer = timeline.getBoundingClientRect(), inner = entry.getBoundingClientRect();
  return inner.bottom > outer.top && inner.top < outer.bottom;
}, text);

/** Whether the entry with `text` is the one the timeline marks as revealed (`data-inspected`), and the only one. */
const highlighted = (page: Page, text: string) => page.evaluate(needle => {
  const marked = [...document.querySelectorAll<HTMLElement>('.agent-timeline-entry[data-inspected="true"]')];
  return marked.length === 1 && !!marked[0]!.textContent?.includes(needle);
}, text);

it('E47: what a terminal writes to a session nobody opened is searchable in seconds, old history is not read, and the chat opens from its journal at the word', async () => {
  const { context, page } = await openPage(browser, stack.sessionUrl('other'));
  try {
    await waitForEntries(page, 2);
    // The watcher began when the Controller connected: search says so, and history written before it is not read.
    await expect.poll(async () => (await relaySearch(page, 'release plan')).reach, { timeout: 20_000 }).toBeGreaterThan(stackReadyAt - 60_000);
    const reach = (await relaySearch(page, 'release plan')).reach!;
    expect(reach).toBeLessThanOrEqual(Date.now());
    expect((await relaySearch(page, 'pelican')).matches).toEqual([]);

    const written = performance.now();
    stack.provider.terminalWrite('dormant', { role: 'user', text: 'Did the heron landing get approved?', key: 'dormant:t1' },
      { role: 'assistant', text: 'Heron landing approved for the south pier', key: 'dormant:t2' });
    await expect.poll(async () => (await relaySearch(page, 'heron')).matches.map(match => match.nativeSessionId), { timeout: 20_000, interval: 100 }).toEqual(['dormant', 'dormant']);
    const searchableMs = performance.now() - written;
    expect(stack.provider.session('dormant')).toBeUndefined();

    await page.getByRole('button', { name: 'Search', exact: true }).first().click();
    await page.getByRole('combobox').fill('south pier');
    const result = page.getByRole('group', { name: 'Messages', exact: true }).getByRole('option').first();
    await result.waitFor({ timeout: 10_000 });
    expect(await result.locator('.lab-command-title').textContent()).toBe('Dormant');
    expect(await page.locator('.lab-command-empty').textContent()).toContain('Searched back to');
    const chosen = performance.now();
    await result.click();
    await page.locator('.agent-timeline-entry').first().waitFor({ timeout: 20_000 });
    const firstRowsMs = performance.now() - chosen;
    await expect.poll(() => inView(page, 'Heron landing approved'), { timeout: 30_000 }).toBe(true);
    await expect.poll(() => highlighted(page, 'Heron landing approved'), { timeout: 10_000 }).toBe(true);
    const atMatchMs = performance.now() - chosen;
    process.stderr.write(`E47 (${process.env.E2E_BROWSER ?? 'chromium'}, ${ROWS} old rows never read): a written word searchable in ${searchableMs.toFixed(0)} ms (listing and poll every 200 ms); opened from the journal: first rows ${firstRowsMs.toFixed(0)} ms, at the match ${atMatchMs.toFixed(0)} ms\n`);
  } finally { await context.close(); }
}, 120_000);
