// E52, a message sent at the moment a bot goes to sleep (history-backfill.md W13, bot-presence.md P12). The page shows Chief, which answers a
// message; the owner lets it sleep and the page sends at once, or a few hundred milliseconds later, over many rounds. Each message shows
// in the conversation at once, is never refused, is delivered once and answered, and the composer never says the agent takes no
// messages. The Controller's transcript watcher runs as on a real Host (the scripted adapter follows its transcripts), at a pace that
// makes it append what the runtime wrote last just as it is released. The flow prints, per round, the time from Enter to the bubble and
// to the reply, and whether the message opened the runtime again (`reopened`). Desktop viewport; `E2E_BROWSER=webkit` runs it in WebKit.
import type { BrowserContext, Browser, Page } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { team } from './bot-team.js';
import { launchBrowser, openPage } from './browser.js';
import { showsText } from './page.js';

/** How long after the release each round sends, one round each. */
const DELAYS_MS = [0, 0, 50, 150, 300, 600, 1_000, 0, 250, 0] as const;
let stack: Stack; let browser: Browser;
beforeAll(async () => {
  stack = await startStack({ teams: true, nativeTimeline: true, watcherLimits: { pollMs: 150, listMs: 150 }, sessions: {
    chief: { title: 'Chief', history: [{ role: 'user', text: 'Plan the release.' }, { role: 'assistant', text: 'Chief is ready.' }] },
    tracker: { title: 'Tracker', history: [{ role: 'user', text: 'Track the build.' }, { role: 'assistant', text: 'Tracker is ready.' }] },
  } });
  browser = await launchBrowser();
});
afterAll(async () => { await browser?.close(); await stack?.close(); });

async function basePath(context: BrowserContext): Promise<string> {
  return stack.origin + ((await (await context.request.get(stack.origin + '/auth/status')).json()) as { basePath: string }).basePath;
}
async function chiefId(context: BrowserContext): Promise<string> {
  const { groups } = await (await context.request.get(await basePath(context) + 'v1/windows')).json() as { groups: Array<{ bots?: { members: Record<string, { botId?: string; name?: string }> } }> };
  return groups.flatMap(group => Object.values(group.bots?.members ?? {})).find(member => member.name === 'Chief')!.botId!;
}
async function presenceOf(context: BrowserContext, botId: string): Promise<string | undefined> {
  return ((await (await context.request.get(`${await basePath(context)}v1/remote/bots/${botId}/presence`)).json()) as { current?: { state: string } }).current?.state;
}
async function release(context: BrowserContext, botId: string): Promise<void> {
  const response = await context.request.post(`${await basePath(context)}v1/remote/bots/${botId}/presence/actions`, { headers: { origin: stack.origin }, data: { action: 'release' } });
  expect(response.status(), await response.text()).toBe(200);
}

/**
 * Types `text` and presses Enter, and resolves with the milliseconds from Enter until the bubble shows, until the reply shows, and every
 * word the page said meanwhile that a refused or stuck send says. Measured in the page, from mutations, so no polling adds to them.
 */
async function sendAndTime(page: Page, text: string, reply: string): Promise<{ bubbleMs: number; replyMs: number; refusals: string[] }> {
  const input = page.locator('.lab-bot-conversation [data-testid="prompt-input"]').first();
  await input.focus();
  await page.keyboard.insertText(text);
  await page.evaluate(({ text, reply }) => {
    const conversation = document.querySelector('.lab-bot-conversation')!;
    const refusals = new Set<string>();
    const bad = /Not sent|does not take messages|Waiting for (?!network)|Waiting to send|没发出去|不接收消息/;
    // The message shows once the conversation holds it outside the composer: in the timeline, or pending below it.
    const composer = conversation.querySelector<HTMLElement>('[data-testid="prompt-input"]');
    const count = (haystack: string, needle: string) => haystack.split(needle).length - 1;
    const bubble = () => count((conversation as HTMLElement).innerText.replaceAll(reply, ''), text) > count(composer?.innerText ?? '', text);
    const answered = () => !!conversation.textContent?.includes(reply);
    const start = performance.now();
    let bubbleMs = -1;
    (window as unknown as { e52: Promise<unknown> }).e52 = new Promise<{ bubbleMs: number; replyMs: number; refusals: string[] }>(done => {
      const check = () => {
        const words = (conversation as HTMLElement).innerText.match(bad);
        if (words) refusals.add(words[0]);
        if (bubbleMs < 0 && bubble()) bubbleMs = performance.now() - start;
        if (bubbleMs >= 0 && answered()) { observer.disconnect(); clearTimeout(limit); done({ bubbleMs, replyMs: performance.now() - start, refusals: [...refusals] }); }
      };
      const observer = new MutationObserver(check);
      observer.observe(conversation, { subtree: true, childList: true, characterData: true, attributes: true });
      const limit = setTimeout(() => { observer.disconnect(); done({ bubbleMs, replyMs: -1, refusals: [...refusals] }); }, 30_000);
    });
  }, { text, reply });
  await page.keyboard.press('Enter');
  return await page.evaluate(() => (window as unknown as { e52: Promise<{ bubbleMs: number; replyMs: number; refusals: string[] }> }).e52);
}

describe('E52 send at the release moment', () => {
  it('E52: a message sent as the bot goes to sleep shows at once, is never refused, and is delivered once and answered', async () => {
    const { context, page } = await openPage(browser, stack.origin + '/?mode=bot', { viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
    await team(stack, context);
    const chief = await chiefId(context);
    await page.goto(stack.origin + '/?mode=bot', { waitUntil: 'domcontentloaded' });
    await page.locator('.lab-bot-row:visible', { hasText: 'Chief' }).first().click();
    await showsText(page, 'Chief is ready.');

    const rounds: Array<{ round: number; delayMs: number; reopened: boolean; bubbleMs: number; replyMs: number; refusals: string[] }> = [];
    for (const [round, delayMs] of DELAYS_MS.entries()) {
      // Chief is awake and answers, so its transcript ends with what it wrote just now.
      const warmup = `Warm up ${round}.`;
      const warmed = await sendAndTime(page, warmup, `Echo: ${warmup}`);
      expect(warmed.replyMs, `round ${round}: the warm-up was answered`).toBeGreaterThan(0);
      await expect.poll(() => presenceOf(context, chief), { timeout: 10_000 }).toBe('online');
      // The owner lets it sleep; the page sends at that moment, or a little later.
      const opens = stack.provider.opens('chief');
      await release(context, chief);
      if (delayMs > 0) await page.waitForTimeout(delayMs);
      const text = `Right after the nap ${round}.`;
      const timed = await sendAndTime(page, text, `Echo: ${text}`);
      const reopened = stack.provider.opens('chief') > opens;
      rounds.push({ round, delayMs, reopened, ...timed });
      process.stderr.write(`E52 round ${JSON.stringify({ browser: process.env.E2E_BROWSER ?? 'chromium', round, delayMs, reopened, ...timed })}\n`);
      expect(timed.refusals, `round ${round}: nothing refused or held the message`).toEqual([]);
      expect(timed.bubbleMs, `round ${round}: the bubble showed at once`).toBeGreaterThanOrEqual(0);
      expect(timed.bubbleMs, `round ${round}: the bubble showed at once`).toBeLessThan(1_000);
      expect(timed.replyMs, `round ${round}: the message was answered`).toBeGreaterThan(0);
      expect((stack.provider.session('chief')?.sent ?? []).filter(sent => sent === text), `round ${round}: delivered once`).toHaveLength(1);
    }
    // The release reached the runtime: in the rounds that sent after it closed, the message opened it again.
    expect(rounds.filter(round => round.reopened).length).toBeGreaterThan(0);
    const sorted = (values: number[]) => [...values].sort((a, b) => a - b);
    const median = (values: number[]) => sorted(values)[Math.floor(values.length / 2)]!;
    process.stderr.write(`E52 summary ${JSON.stringify({ browser: process.env.E2E_BROWSER ?? 'chromium', rounds: rounds.length, reopened: rounds.filter(round => round.reopened).length,
      bubbleMedianMs: Math.round(median(rounds.map(round => round.bubbleMs))), bubbleMaxMs: Math.round(Math.max(...rounds.map(round => round.bubbleMs))),
      replyMedianMs: Math.round(median(rounds.map(round => round.replyMs))), replyMaxMs: Math.round(Math.max(...rounds.map(round => round.replyMs))) })}\n`);
    await context.close();
  }, 240_000);
});
