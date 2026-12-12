// E47 (history backfill, history-backfill.md): a session nobody opened since the Controller started has 600 rows of native history.
// While the Host is idle the Controller publishes it into its journal without starting the session's runtime; search then finds a
// word from its oldest rows, and the palette opens the chat at that word straight from the journal. The flow prints how long the
// backfill took and how fast the chat opened.
import type { Browser, Page } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { row, SCRIPTED_PROVIDER, startStack, type HistoryEntry, type Stack } from '@orchardworks/agent-e2e/stack';
import { launchBrowser, openPage } from './browser.js';
import { chooseProcessMode, waitForEntries } from './page.js';

const ROWS = 600;
const WORD_ROW = 5;
/** Row 6 is a command with its output: the backfill publishes it without its detail, and the page asks the computer for it when opened. */
const TOOL_ROW = 6;
const now = Date.now();
let stack: Stack; let browser: Browser;
/** When the Controller was connected: the backfill starts then, once the Host has been idle. */
let stackReadyAt = 0;

/** 600 rows a minute apart, the oldest first; row 5 says the word. */
function dormantHistory(): HistoryEntry[] {
  return Array.from({ length: ROWS }, (_, at) => {
    const text = at === WORD_ROW ? 'Pelican crossing approved for the north gate' : `Row ${at} about the release plan`;
    const observation = row(SCRIPTED_PROVIDER, 'history', `dormant:r${at}`, { role: at % 2 ? 'assistant' : 'user', text }, at + 1);
    const occurredAt = now - (ROWS - at) * 60_000;
    if (at !== TOOL_ROW || observation.event.type !== 'timeline') return { observation: { ...observation, occurredAt } };
    return { observation: { ...observation, occurredAt, event: { ...observation.event, item: { type: 'tool_call', callId: 'survey', name: 'Bash', status: 'completed', error: null,
      detail: { type: 'shell', command: 'cat gate-survey.txt' }, result: { content: [{ type: 'text', text: 'Survey: 17 crossings counted' }] } } } } };
  });
}

beforeAll(async () => {
  stack = await startStack({ nativeTimeline: true, backfillLimits: { idleMs: 500, stepIntervalMs: 50, pollMs: 200 }, sessions: {
    dormant: { title: 'Dormant', history: dormantHistory() },
    other: { title: 'Other', history: [{ role: 'user', text: 'Hello other' }, { role: 'assistant', text: 'Hi there' }] },
  } });
  stackReadyAt = performance.now();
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

it('E47: a session never opened is backfilled while the Host is idle, search finds its oldest rows, and it opens from the journal at the match', async () => {
  const { context, page } = await openPage(browser, stack.sessionUrl('other'));
  try {
    await waitForEntries(page, 2);
    await expect.poll(async () => (await relaySearch(page, 'pelican')).matches.map(match => match.nativeSessionId), { timeout: 60_000, interval: 250 }).toEqual(['dormant']);
    // The match is older than the newest 200 rows a Controller offers when a chat opens: only the backfill put it in the index.
    expect(ROWS - WORD_ROW).toBeGreaterThan(200);
    expect((await relaySearch(page, 'pelican')).matches.map(match => match.itemKey)).toEqual([`dormant:r${WORD_ROW}`]);
    const backfillMs = performance.now() - stackReadyAt;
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
    // The chat marks the message the search found.
    await expect.poll(() => highlighted(page, 'Pelican crossing approved'), { timeout: 10_000 }).toBe(true);
    const atMatchMs = performance.now() - chosen;
    // The command came without its output; opening it asks the computer, which is online, for the output.
    await chooseProcessMode(page, 'Full');
    const command = page.locator('.agent-timeline-entry', { hasText: 'cat gate-survey.txt' }).first();
    await command.waitFor({ timeout: 20_000 });
    expect(await page.evaluate(() => document.body.textContent?.includes('Survey: 17 crossings counted'))).toBe(false);
    await command.locator('button.agent-tool-toggle').click();
    await command.getByText('Survey: 17 crossings counted').waitFor({ timeout: 20_000 });
    process.stderr.write(`E47 (${process.env.E2E_BROWSER ?? 'chromium'}, ${ROWS} rows never opened): backfilled and searchable within ${backfillMs.toFixed(0)} ms of the Controller connecting (idle wait 500 ms); opened: first rows ${firstRowsMs.toFixed(0)} ms, at the match ${atMatchMs.toFixed(0)} ms\n`);
  } finally { await context.close(); }
}, 120_000);
