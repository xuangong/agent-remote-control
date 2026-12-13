// E52b, a message sent while a new page wakes a bot let sleep (client-presentation.md C8, im-standard audit N2). The owner lets Chief sleep;
// a little later a new page opens it, and that open resumes the runtime slowly, so the Relay says the Controller is preparing it; the page
// sends while it prepares. Over many rounds the owner's own bubble shows in the conversation at once: the composer never draws the message
// as a chip beside it, and the message leaves the page before the runtime is ready. It is delivered once and answered, and after the reply
// there is still one bubble and one reply. "The bubble" is the owner's own message row in the timeline (send-at-release.ts). Desktop
// viewport; `E2E_BROWSER=webkit` runs it in WebKit.
import type { Browser, Page } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { team } from './bot-team.js';
import { launchBrowser, openPage, openPageIn } from './browser.js';
import { holdsText } from './page.js';
import { SEND_AT_RELEASE_SESSIONS, chiefId, ownBubbles, presenceOf, recordSends, release, replies, sendAndTime, sentAt, settled } from './send-at-release.js';

/** How long after the release each round opens the bot in a new page, and how long the cold resume of that open takes. */
const REOPEN_DELAYS_MS = [0, 200, 500, 1_000, 2_000, 0, 300, 800, 1_500, 0] as const;
const COLD_RESUME_MS = 1_500;
let stack: Stack; let browser: Browser;
beforeAll(async () => {
  stack = await startStack({ teams: true, nativeTimeline: true, watcherLimits: { pollMs: 150, listMs: 150 }, sessions: SEND_AT_RELEASE_SESSIONS });
  browser = await launchBrowser();
});
afterAll(async () => { await browser?.close(); await stack?.close(); });

/** The conversation says the runtime is starting: the Relay told the page the Controller prepares it. */
const startingShown = (page: Page) => page.waitForFunction(() => /\bStarting\b/.test((document.querySelector('.lab-bot-conversation') as HTMLElement | null)?.innerText ?? ''), undefined, { timeout: 10_000, polling: 'raf' });

describe('E52b send while the bot wakes', () => {
  it('E52b: a message sent while a new page opens the slept bot and its runtime prepares shows its bubble at once and is delivered once', async () => {
    const { context, page: first } = await openPage(browser, stack.origin + '/?mode=bot', { viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
    await team(stack, context);
    await recordSends(context);
    const chief = await chiefId(stack, context);
    await first.close();
    let page: Page | undefined;
    const openChief = async () => {
      await page?.close();
      ({ page } = await openPageIn(context, stack.origin + '/?mode=bot', { viewport: { width: 1280, height: 800 } }));
      await page.locator('.lab-bot-row:visible', { hasText: 'Chief' }).first().click();
      // The conversation is there: its first rows may be out of view after many rounds.
      await holdsText(page, 'Chief is ready.');
      return page;
    };
    const rounds: Array<{ round: number; delayMs: number; bubbleMs: number; replyMs: number; refusals: string[]; held: boolean }> = [];
    for (const [round, delayMs] of REOPEN_DELAYS_MS.entries()) {
      // Chief is awake: a warm-up turn in a page of its own.
      const warmup = `Warm up b${round}.`;
      const warmed = await sendAndTime(await openChief(), warmup, `Echo: ${warmup}`);
      expect(warmed.replyMs, `round ${round}: the warm-up was answered`).toBeGreaterThan(0);
      await expect.poll(() => presenceOf(stack, context, chief), { timeout: 10_000 }).toBe('online');
      // The owner lets it sleep; a little later a new page opens it, and that open resumes the runtime slowly.
      await release(stack, context, chief);
      await expect.poll(() => presenceOf(stack, context, chief), { timeout: 10_000 }).not.toBe('online');
      if (delayMs > 0) await new Promise(resolve => setTimeout(resolve, delayMs));
      stack.provider.slowResume(COLD_RESUME_MS);
      const opens = stack.provider.opens('chief');
      const shown = await openChief();
      // The owner sends once the open has started the runtime again, while it is still resuming.
      await expect.poll(() => stack.provider.opens('chief'), { timeout: 10_000 }).toBeGreaterThan(opens);
      // The runtime is ready when its resume ends.
      const runtimeReady = stack.provider.resumesEnded().then(() => Date.now());
      await startingShown(shown);
      const text = `Sent while it wakes ${round}.`;
      const timed = await sendAndTime(shown, text, `Echo: ${text}`);
      stack.provider.slowResume(0);
      rounds.push({ round, delayMs, ...timed });
      const left = await sentAt(shown, text), ready = await runtimeReady;
      process.stderr.write(`E52b round ${JSON.stringify({ browser: process.env.E2E_BROWSER ?? 'chromium', round, delayMs, ...timed, leftBeforeReadyMs: left === undefined ? null : ready - left })}\n`);
      expect(timed.refusals, `round ${round}: nothing refused or held the message`).toEqual([]);
      expect(timed.held, `round ${round}: the message never waited beside the composer`).toBe(false);
      expect(left, `round ${round}: the page sent the message`).toBeDefined();
      expect(left!, `round ${round}: the message left the page before the runtime was ready`).toBeLessThan(ready);
      expect(timed.bubbleMs, `round ${round}: the bubble showed at once`).toBeGreaterThanOrEqual(0);
      expect(timed.bubbleMs, `round ${round}: the bubble showed at once`).toBeLessThan(1_000);
      expect(timed.replyMs, `round ${round}: the message was answered`).toBeGreaterThan(0);
      expect((stack.provider.session('chief')?.sent ?? []).filter(sent => sent === text), `round ${round}: delivered once`).toHaveLength(1);
      // After the reply, once the page has settled the send: still one bubble and one reply, and nothing sent again.
      await settled(shown, text, `Echo: ${text}`);
      expect(await ownBubbles(shown, text), `round ${round}: one bubble after the reply`).toBe(1);
      expect(await replies(shown, `Echo: ${text}`), `round ${round}: one reply`).toBe(1);
      expect((stack.provider.session('chief')?.sent ?? []).filter(sent => sent === text), `round ${round}: still delivered once`).toHaveLength(1);
    }
    const sorted = (values: number[]) => [...values].sort((a, b) => a - b);
    const median = (values: number[]) => sorted(values)[Math.floor(values.length / 2)]!;
    process.stderr.write(`E52b summary ${JSON.stringify({ browser: process.env.E2E_BROWSER ?? 'chromium', rounds: rounds.length,
      bubbleMedianMs: Math.round(median(rounds.map(round => round.bubbleMs))), bubbleMaxMs: Math.round(Math.max(...rounds.map(round => round.bubbleMs))),
      replyMedianMs: Math.round(median(rounds.map(round => round.replyMs))), replyMaxMs: Math.round(Math.max(...rounds.map(round => round.replyMs))) })}\n`);
    await context.close();
  }, 400_000);
});
