// E52, a message sent at the moment a bot goes to sleep (history-backfill.md W13, bot-presence.md P12). The page shows Chief, which answers a
// message; the owner lets it sleep and the page sends at once, or a few hundred milliseconds later, over many rounds. Each message shows
// in the conversation at once, is never refused, is delivered once and answered, and the composer never says the agent takes no
// messages. The Controller's transcript watcher runs as on a real Host (the scripted adapter follows its transcripts), at a pace that
// makes it append what the runtime wrote last just as it is released. The flow prints, per round, the time from Enter to the bubble and
// to the reply, and whether the message opened the runtime again (`reopened`). E52b opens the slept bot in a new page, whose open starts the
// runtime again (a cold resume, so the Relay says the Controller is preparing it), and sends while it prepares: the owner's own bubble shows
// in the conversation at once, not beside the composer until the runtime is up (client-presentation.md C8, im-standard audit N2).
// E52c sends into a wake that fails, or hangs past the open's deadline: the bubble stays, says Not sent with Retry, and a retry delivers it
// once, also after the hung wake ends. "The bubble" is the owner's own message row in the conversation's timeline. Desktop viewport; `E2E_BROWSER=webkit` runs it in WebKit.
import type { BrowserContext, Browser, Page } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { team } from './bot-team.js';
import { launchBrowser, openPage, openPageIn } from './browser.js';
import { holdsText, showsText } from './page.js';

/** How long after the release each round sends, one round each. */
const DELAYS_MS = [0, 0, 50, 150, 300, 600, 1_000, 0, 250, 0] as const;
/** E52b: how long after the release each round opens the bot in a new page, and how long the cold resume of that open takes. */
const REOPEN_DELAYS_MS = [0, 200, 500, 1_000, 2_000, 0, 300, 800, 1_500, 0] as const;
const COLD_RESUME_MS = 3_000;
/** E52c: a wake that hangs this long, past the open's deadline. */
const HUNG_WAKE_MS = 75_000;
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
async function sendAndTime(page: Page, text: string, reply: string): Promise<{ bubbleMs: number; replyMs: number; refusals: string[]; held: boolean }> {
  const input = page.locator('.lab-bot-conversation [data-testid="prompt-input"]').first();
  await input.focus();
  await page.keyboard.insertText(text);
  await page.evaluate(({ text, reply }) => {
    const conversation = document.querySelector('.lab-bot-conversation')!;
    const refusals = new Set<string>();
    const bad = /Not sent|does not take messages|Waiting for (?!network)|Waiting to send|没发出去|不接收消息/;
    // The message shows once the timeline holds it as the owner's own message; a chip that waits beside the composer is not the bubble.
    const bubble = () => [...conversation.querySelectorAll<HTMLElement>('.agent-message-user')].some(row => row.offsetParent !== null && row.innerText.includes(text));
    let held = false;
    const answered = () => !!conversation.textContent?.includes(reply);
    const start = performance.now();
    let bubbleMs = -1;
    (window as unknown as { e52: Promise<unknown> }).e52 = new Promise<{ bubbleMs: number; replyMs: number; refusals: string[]; held: boolean }>(done => {
      const check = () => {
        const words = (conversation as HTMLElement).innerText.match(bad);
        if (words) refusals.add(words[0]);
        if (bubbleMs < 0 && bubble()) bubbleMs = performance.now() - start;
        // Whether the message ever waited beside the composer after its bubble should have shown (a frame of the queue on the key press is not).
        if (performance.now() - start > 100 && [...conversation.querySelectorAll<HTMLElement>('[data-testid="pending-send"]')].some(chip => chip.innerText.includes(text))) held = true;
        if (bubbleMs >= 0 && answered()) { observer.disconnect(); clearTimeout(limit); done({ bubbleMs, replyMs: performance.now() - start, refusals: [...refusals], held }); }
      };
      const observer = new MutationObserver(check);
      observer.observe(conversation, { subtree: true, childList: true, characterData: true, attributes: true });
      const limit = setTimeout(() => { observer.disconnect(); done({ bubbleMs, replyMs: -1, refusals: [...refusals], held }); }, 30_000);
    });
  }, { text, reply });
  await page.keyboard.press('Enter');
  return await page.evaluate(() => (window as unknown as { e52: Promise<{ bubbleMs: number; replyMs: number; refusals: string[]; held: boolean }> }).e52);
}

/** How many of the owner's own bubbles, and how many replies, hold `text`: a duplicate shows as two. */
const ownBubbles = (page: Page, text: string) => page.locator('.lab-bot-conversation .agent-message-user', { hasText: text }).count();
const replies = (page: Page, text: string) => page.locator('.lab-bot-conversation .agent-message-assistant', { hasText: text }).count();

describe('E52 send at the release moment', () => {
  it('E52: a message sent as the bot goes to sleep shows at once, is never refused, and is delivered once and answered', async () => {
    const { context, page } = await openPage(browser, stack.origin + '/?mode=bot', { viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
    await team(stack, context);
    const chief = await chiefId(context);
    await page.goto(stack.origin + '/?mode=bot', { waitUntil: 'domcontentloaded' });
    await page.locator('.lab-bot-row:visible', { hasText: 'Chief' }).first().click();
    await showsText(page, 'Chief is ready.');

    const rounds: Array<{ round: number; delayMs: number; reopened: boolean; bubbleMs: number; replyMs: number; refusals: string[]; held: boolean }> = [];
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
      expect(timed.held, `round ${round}: the message never waited beside the composer`).toBe(false);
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

  it('E52b: a message sent while a new page opens the slept bot and its runtime prepares shows its bubble at once and is delivered once', async () => {
    const { context, page: first } = await openPage(browser, stack.origin + '/?mode=bot', { viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
    await team(stack, context);
    const chief = await chiefId(context);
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
      await expect.poll(() => presenceOf(context, chief), { timeout: 10_000 }).toBe('online');
      // The owner lets it sleep; a little later a new page opens it, and that open resumes the runtime slowly.
      await release(context, chief);
      await expect.poll(() => presenceOf(context, chief), { timeout: 10_000 }).not.toBe('online');
      if (delayMs > 0) await new Promise(resolve => setTimeout(resolve, delayMs));
      stack.provider.slowResume(COLD_RESUME_MS);
      const opens = stack.provider.opens('chief');
      const shown = await openChief();
      // The owner sends once the open has started the runtime again, while it is still resuming.
      await expect.poll(() => stack.provider.opens('chief'), { timeout: 10_000 }).toBeGreaterThan(opens);
      await shown.waitForTimeout(600);
      const text = `Sent while it wakes ${round}.`;
      const timed = await sendAndTime(shown, text, `Echo: ${text}`);
      stack.provider.slowResume(0);
      rounds.push({ round, delayMs, ...timed });
      process.stderr.write(`E52b round ${JSON.stringify({ browser: process.env.E2E_BROWSER ?? 'chromium', round, delayMs, ...timed })}\n`);
      expect(timed.refusals, `round ${round}: nothing refused or held the message`).toEqual([]);
      expect(timed.held, `round ${round}: the message never waited beside the composer`).toBe(false);
      expect(timed.bubbleMs, `round ${round}: the bubble showed at once`).toBeGreaterThanOrEqual(0);
      expect(timed.bubbleMs, `round ${round}: the bubble showed at once`).toBeLessThan(1_000);
      expect(timed.replyMs, `round ${round}: the message was answered`).toBeGreaterThan(0);
      expect((stack.provider.session('chief')?.sent ?? []).filter(sent => sent === text), `round ${round}: delivered once`).toHaveLength(1);
      // After the reply, and once the page has settled: still one bubble and one reply, and nothing sent again.
      await shown.waitForTimeout(1_000);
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

  it.each([['fails', 'fail'], ['hangs', 'hang']] as const)('E52c: a message sent into a wake that %s shows at once, ends visibly Not sent with Retry, and a retry delivers it once', async (how, fault) => {
    const { context, page } = await openPage(browser, stack.origin + '/?mode=bot', { viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
    await team(stack, context);
    const chief = await chiefId(context);
    await page.goto(stack.origin + '/?mode=bot', { waitUntil: 'domcontentloaded' });
    await page.locator('.lab-bot-row:visible', { hasText: 'Chief' }).first().click();
    await holdsText(page, 'Chief is ready.');
    const warmup = `Warm up c ${fault}.`;
    expect((await sendAndTime(page, warmup, `Echo: ${warmup}`)).replyMs, 'the warm-up was answered').toBeGreaterThan(0);
    await expect.poll(() => presenceOf(context, chief), { timeout: 10_000 }).toBe('online');
    await release(context, chief);
    await expect.poll(() => presenceOf(context, chief), { timeout: 10_000 }).not.toBe('online');
    const text = `Sent into a wake that ${how}.`;
    const row = page.locator('.lab-bot-conversation .agent-outgoing-message', { hasText: text });
    const retry = row.getByRole('button', { name: 'Retry message' });
    // The wake the message asks for fails at once, or hangs past the open's deadline and only ends later.
    const hangStarted = Date.now();
    if (fault === 'fail') stack.provider.failOpens('chief', 'native_unresponsive'); else stack.provider.slowResume(HUNG_WAKE_MS);
    try {
      const input = page.locator('.lab-bot-conversation [data-testid="prompt-input"]').first();
      await input.focus();
      await page.keyboard.insertText(text);
      await page.keyboard.press('Enter');
      await row.waitFor({ state: 'visible', timeout: 1_000 });
      // Not lost: the owner's bubble stays, says Not sent, and offers Retry.
      await expect.poll(() => row.getAttribute('data-delivery-state'), { timeout: 75_000, interval: 200 }).toBe('failed');
      expect(await row.innerText()).toMatch(/Not sent/);
      expect(await retry.isEnabled(), 'Retry is offered').toBe(true);
      expect(stack.provider.session('chief')?.sent.filter(sent => sent === text) ?? [], 'nothing reached the runtime').toHaveLength(0);
    } finally { stack.provider.failOpens('chief'); stack.provider.slowResume(0); }
    await retry.click();
    await showsText(page, `Echo: ${text}`, 30_000);
    // A hung wake that ends after the retry never delivers the first attempt as well.
    if (fault === 'hang') await page.waitForTimeout(Math.max(0, hangStarted + HUNG_WAKE_MS + 2_000 - Date.now()));
    else await page.waitForTimeout(1_000);
    // Counted in the session's native history: a wake that ends late opens a runtime of its own, whose `sent` starts empty.
    expect(stack.provider.history('chief').filter(entry => entry.role === 'user' && entry.text === text), 'delivered once').toHaveLength(1);
    expect(await ownBubbles(page, text), 'one bubble').toBe(1);
    expect(await replies(page, `Echo: ${text}`), 'one reply').toBe(1);
    await context.close();
  }, 150_000);
});
