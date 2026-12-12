// E46 (message search, gap D1 of the IM audit): search finds a word written 20 minutes ago in a chat of 600 rows, from another chat,
// and choosing the match opens that chat at the message, loading the older history it needs. The flow prints the latency of the
// Relay's search, of the palette's result and of the open at the match.
import type { Browser, Page } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { row, SCRIPTED_PROVIDER, startStack, type HistoryEntry, type Stack } from '@orchardworks/agent-e2e/stack';
import { launchBrowser, openPage } from './browser.js';
import { waitForEntries } from './page.js';

const ROWS = 600;
const WORD_ROW = 450;
const MINUTE = 60_000;
const now = Date.now();
let stack: Stack; let browser: Browser;

/**
 * 600 rows; row 450 says the word and was written 20 minutes ago, the rows after it 8 s apart. The journal holds the newest 200 rows a
 * Controller offers when the chat opens, so row 450 is indexed; the page's first screen does not hold it, so the open loads older rows.
 */
function longHistory(): HistoryEntry[] {
  return Array.from({ length: ROWS }, (_, at) => {
    const text = at === WORD_ROW ? 'We met Shannon at the station before the build' : `Row ${at} about the release plan`;
    const observation = row(SCRIPTED_PROVIDER, 'history', `long:r${at}`, { role: at % 2 ? 'assistant' : 'user', text }, at + 1);
    return { observation: { ...observation, occurredAt: now - 20 * MINUTE + (at - WORD_ROW) * 8_000 } };
  });
}

beforeAll(async () => {
  stack = await startStack({ sessions: { long: { title: 'Long', history: longHistory() },
    other: { title: 'Other', history: [{ role: 'user', text: 'Hello other' }, { role: 'assistant', text: 'Hi there' }] } } });
  browser = await launchBrowser();
});
afterAll(async () => { await browser?.close(); await stack?.close(); });

/** The Relay's answer to a search, asked from the page with its sign-in. */
const relaySearch = (page: Page, query: string) => page.evaluate(async words => {
  const { basePath } = await (await fetch('/auth/status')).json() as { basePath: string };
  const response = await fetch(`${basePath}v1/search?q=${encodeURIComponent(words)}`, { credentials: 'same-origin' });
  return await response.json() as { matches: Array<{ nativeSessionId: string; itemKey: string; at: number; snippet: { text: string } }>; complete: boolean };
}, query);

/** Whether the entry with `text` is in the timeline's visible area. */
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

it('E46: search finds a word written 20 minutes ago in a chat of 600 rows, and opens that chat at the message', async () => {
  const { context, page } = await openPage(browser, stack.sessionUrl('long'));
  try {
    // The chat was used: its journal holds its newest rows. Its first screen holds fewer, and not the word.
    await waitForEntries(page, 1);
    const firstRows = await page.locator('.agent-timeline-entry').count();
    expect(await page.locator('.agent-timeline-entry', { hasText: 'Shannon' }).count()).toBe(0);
    let relayMs = 0;
    await expect.poll(async () => {
      const started = performance.now();
      const answer = await relaySearch(page, 'shannon');
      relayMs = performance.now() - started;
      return answer.matches.map(match => match.nativeSessionId);
    }, { timeout: 30_000 }).toEqual(['long']);
    const [match] = (await relaySearch(page, 'shannon station')).matches;
    expect(match!.snippet.text).toContain('Shannon at the station');
    expect(Math.round((Date.now() - match!.at) / MINUTE)).toBe(20);

    // From another chat, the palette finds the word and opens the long chat at it.
    await page.goto(stack.sessionUrl('other'));
    await waitForEntries(page, 2);
    expect(await inView(page, 'Shannon')).toBe(false);
    await page.getByRole('button', { name: 'Search', exact: true }).first().click();
    const typed = performance.now();
    await page.getByRole('combobox').fill('Shannon');
    const result = page.getByRole('group', { name: 'Messages', exact: true }).getByRole('option').first();
    await result.waitFor({ timeout: 10_000 });
    const resultMs = performance.now() - typed;
    expect(await result.locator('.lab-command-title').textContent()).toBe('Long');
    expect(await result.locator('mark').first().textContent()).toBe('Shannon');
    const chosen = performance.now();
    await result.click();
    await expect.poll(() => inView(page, 'We met Shannon at the station'), { timeout: 20_000 }).toBe(true);
    // The chat marks the message the search found.
    await expect.poll(() => highlighted(page, 'We met Shannon at the station'), { timeout: 10_000 }).toBe(true);
    const openMs = performance.now() - chosen;
    process.stderr.write(`E46 latency (${process.env.E2E_BROWSER ?? 'chromium'}, chat of ${ROWS} rows, ${firstRows} on its first screen, the match ${ROWS - WORD_ROW} rows from the end): Relay search ${relayMs.toFixed(0)} ms, palette result after typing ${resultMs.toFixed(0)} ms (200 ms of it the typing pause), open at the match ${openMs.toFixed(0)} ms\n`);
  } finally { await context.close(); }
}, 90_000);
