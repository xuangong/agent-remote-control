// E47 (history backfill, history-backfill.md): a session nobody opened since the Controller started has 600 rows of native history.
// While the Host is idle the Controller publishes it into its journal without starting the session's runtime; search then finds a
// word from its oldest rows, and the palette opens the chat at that word straight from the journal. The flow prints how long the
// backfill took and how fast the chat opened.
import type { Browser, Page } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { row, SCRIPTED_PROVIDER, startStack, type HistoryEntry, type Stack } from '@orchardworks/agent-e2e/stack';
import { launchBrowser, openPage } from './browser.js';
import { waitForEntries } from './page.js';

const ROWS = 600;
const WORD_ROW = 5;
const now = Date.now();
let stack: Stack; let browser: Browser;

/** 600 rows a minute apart, the oldest first; row 5 says the word. */
function dormantHistory(): HistoryEntry[] {
  return Array.from({ length: ROWS }, (_, at) => {
    const text = at === WORD_ROW ? 'Pelican crossing approved for the north gate' : `Row ${at} about the release plan`;
    const observation = row(SCRIPTED_PROVIDER, 'history', `dormant:r${at}`, { role: at % 2 ? 'assistant' : 'user', text }, at + 1);
    return { observation: { ...observation, occurredAt: now - (ROWS - at) * 60_000 } };
  });
}

beforeAll(async () => {
  stack = await startStack({ nativeTimeline: true, backfillLimits: { idleMs: 500, stepIntervalMs: 50, pollMs: 200 }, sessions: {
    dormant: { title: 'Dormant', history: dormantHistory() },
    other: { title: 'Other', history: [{ role: 'user', text: 'Hello other' }, { role: 'assistant', text: 'Hi there' }] },
  } });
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

it('E47: a session never opened is backfilled while the Host is idle, search finds its oldest rows, and it opens from the journal at the match', async () => {
  const { context, page } = await openPage(browser, stack.sessionUrl('other'));
  try {
    await waitForEntries(page, 2);
    const started = performance.now();
    await expect.poll(async () => (await relaySearch(page, 'pelican')).matches.map(match => match.nativeSessionId), { timeout: 60_000, interval: 250 }).toEqual(['dormant']);
    const backfillMs = performance.now() - started;
    // Every session is in: the answer no longer says how far search reached.
    await expect.poll(async () => (await relaySearch(page, 'pelican')).reach, { timeout: 30_000 }).toBeUndefined();
    expect(stack.provider.session('dormant')).toBeUndefined();

    await page.getByRole('button', { name: 'Search', exact: true }).first().click();
    await page.getByRole('combobox').fill('Pelican');
    const result = page.getByRole('group', { name: 'Messages', exact: true }).getByRole('option').first();
    await result.waitFor({ timeout: 10_000 });
    expect(await result.locator('.lab-command-title').textContent()).toBe('Dormant');
    const chosen = performance.now();
    await result.click();
    await page.locator('.agent-timeline-entry').first().waitFor({ timeout: 20_000 });
    const firstRowsMs = performance.now() - chosen;
    await expect.poll(() => inView(page, 'Pelican crossing approved'), { timeout: 30_000 }).toBe(true);
    const atMatchMs = performance.now() - chosen;
    process.stderr.write(`E47 (${process.env.E2E_BROWSER ?? 'chromium'}, ${ROWS} rows never opened): backfilled and searchable in ${backfillMs.toFixed(0)} ms; opened: first rows ${firstRowsMs.toFixed(0)} ms, at the match ${atMatchMs.toFixed(0)} ms\n`);
  } finally { await context.close(); }
}, 120_000);
