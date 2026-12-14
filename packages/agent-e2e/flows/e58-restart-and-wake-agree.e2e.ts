// E58, a conversation's header and body agree around a restart and a wake, and the person's message never waits behind the bot's own turn
// (IM audit N13, N15; conversation-column V26, bot-presence P20, controller-session-core C42, timeline-turns C22). A bot streams a reply when its
// Controller is stopped and started again: the restart ends the reply's turn and wakes the bot with a turn of its own. Every frame from the
// stop to the answer of the person's next message, the header's presence and the conversation's "writing" line and Stop button say the same
// thing; the person's message, sent while the bot's restart turn runs, is answered in the time of an ordinary reply, not after that turn;
// the restart's line in the conversation gives the person's local time. Then the bot is let sleep and opened again while its runtime
// resumes slowly: the header never says Dormant. Desktop and phone; `E2E_BROWSER=webkit` runs it in WebKit.
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { hasTools, inputs, team } from './bot-team.js';
import { launchBrowser, openPageIn } from './browser.js';
import { holdsText, showsText } from './page.js';
import { botIdOf, presenceOf, release, sendAndTime } from './send-at-release.js';

/** The bot's own turn after the restart runs this long, as Claude Code's look at what the restart ended does (9–10 s in the audit). */
const RESTART_TURN_MS = 8_000;
/** An ordinary reply's time here; the restart turn's length is far beyond it. */
const ORDINARY_REPLY_MS = 3_000;
const COLD_RESUME_MS = 2_500;
const STORY = 'Tell the lighthouse story.';
const PERSON_ZONE = 'Asia/Shanghai';

let stack: Stack; let browser: Browser;
const contexts: Partial<Record<'desktop' | 'phone', BrowserContext>> = {};
beforeAll(async () => {
  stack = await startStack({ teams: true, tools: true, steer: true,
    turns: text => text.includes(STORY) ? [{ reply: 'The keeper climbed the stairs at dusk and lit the lamp. QUARTZ', streamMs: 60_000 }]
      : text.includes('[Controller restarted · ') ? [{ reply: 'Looked at what the restart ended.', streamMs: RESTART_TURN_MS }] : undefined,
    sessions: {
      chief: { title: 'Chief', history: [{ role: 'user', text: 'Plan the release.' }, { role: 'assistant', text: 'Chief is ready.' }] },
      tracker: { title: 'Tracker', history: [{ role: 'user', text: 'Track the build.' }, { role: 'assistant', text: 'Tracker is ready.' }] },
    } });
  browser = await launchBrowser();
  // The person lives eight hours from UTC, as CI's machines do not: a UTC time shown as local would read eight hours off.
  contexts.desktop = await browser.newContext({ viewport: { width: 1280, height: 800 }, timezoneId: PERSON_ZONE });
  await team(stack, contexts.desktop);
  contexts.phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, timezoneId: PERSON_ZONE });
  for (const context of Object.values(contexts)) await context!.addInitScript(watchAgreement);
});
afterAll(async () => { await browser?.close(); await stack?.close(); });

type Sample = { at: number; presence: string | null; words: string; working: boolean; stop: boolean };
/**
 * Runs in the page from its first frame: on every animation frame it reads the header's presence (`data-presence` of the top bar's line,
 * absent while the line says sync or connection words) and whether the conversation shows the "writing" line or the Stop button, and keeps
 * each change.
 */
function watchAgreement(): void {
  const samples: Sample[] = [];
  (window as unknown as { e58: Sample[] }).e58 = samples;
  const shown = (node: Element | null | undefined): boolean => !!node && (node as HTMLElement).offsetParent !== null;
  let last = '';
  const look = () => {
    const conversation = [...document.querySelectorAll('.lab-bot-conversation')].find(shown);
    const line = [...document.querySelectorAll('.lab-assistant-sentence')].find(shown) as HTMLElement | undefined;
    const sample = { presence: line?.getAttribute('data-presence') ?? null, words: line?.innerText ?? '',
      working: [...conversation?.querySelectorAll('.agent-turn-status') ?? []].some(shown),
      stop: [...conversation?.querySelectorAll('[data-testid="cancel-submit"]') ?? []].some(shown) };
    const key = JSON.stringify(sample);
    if (key !== last) { last = key; samples.push({ at: Math.round(performance.now()), ...sample }); }
    requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
}
const samples = (page: Page): Promise<Sample[]> => page.evaluate(() => (window as unknown as { e58: Sample[] }).e58);
const now = (page: Page): Promise<number> => page.evaluate(() => Math.round(performance.now()));
/** Frames where the header says one thing and the conversation another: working in one and not in the other. */
const disagreements = (log: readonly Sample[], from: number) => log.filter(sample => sample.at >= from && sample.presence !== null && (sample.working || sample.stop) !== (sample.presence === 'working'));

async function openChat(context: BrowserContext, name: string, greeting: string): Promise<Page> {
  const { page } = await openPageIn(context, stack.origin + '/?mode=bot');
  await page.locator('.lab-bot-row:visible', { hasText: name }).first().click();
  await holdsText(page, greeting);
  return page;
}

describe.each([
  { layout: 'desktop' as const, bot: 'Chief', session: 'chief', greeting: 'Chief is ready.' },
  { layout: 'phone' as const, bot: 'Tracker', session: 'tracker', greeting: 'Tracker is ready.' },
])('E58 on the $layout', ({ layout, bot, session, greeting }) => {
  // A phone's keyboard Enter makes a new line: the send button sends there.
  const submit = (page: Page) => layout === 'phone' ? page.locator('.lab-bot-conversation [data-testid="prompt-submit"]:visible').first().click() : page.keyboard.press('Enter');
  it(`E58 (${layout}): after the Controller restarts mid-reply the header and the conversation agree, the next message is answered in ordinary time, and the restart shows local time`, async () => {
    const page = await openChat(contexts[layout]!, bot, greeting);
    await hasTools(stack, session);
    const input = page.locator('.lab-bot-conversation [data-testid="prompt-input"]').first();
    await input.focus();
    await page.keyboard.insertText(STORY);
    await submit(page);
    await showsText(page, 'The keeper climbed');
    const stoppedAt = await now(page);
    const restartsBefore = inputs(stack, session).filter(each => each.kind === 'restarted').length;
    await stack.stopController();
    await stack.startController();
    // The restart ended the story's turn: the bot is woken with a turn of its own, which runs a while.
    await expect.poll(() => inputs(stack, session).filter(each => each.kind === 'restarted').length, { timeout: 20_000 }).toBe(restartsBefore + 1);
    await expect.poll(() => stack.provider.session(session)?.isRunning(), { timeout: 10_000 }).toBe(true);
    // The person sees the bot at work on its own, and writes to it.
    await page.waitForFunction(() => [...document.querySelectorAll('.lab-assistant-sentence')].some(line => (line as HTMLElement).offsetParent !== null && line.getAttribute('data-presence') === 'working'), undefined, { timeout: 10_000 });
    await expect.poll(() => input.isEditable(), { timeout: 10_000 }).toBe(true);

    const text = `Reply with AFTER ${layout}.`;
    const timed = await sendAndTime(page, text, `Echo: ${text}`, submit);
    process.stderr.write(`E58 ${JSON.stringify({ browser: process.env.E2E_BROWSER ?? 'chromium', layout, ...timed })}\n`);
    expect(timed.bubbleMs, 'the bubble shows at once').toBeGreaterThanOrEqual(0);
    expect(timed.replyMs, 'the message was answered').toBeGreaterThan(0);
    expect(timed.replyMs, 'the message did not wait behind the bot\'s restart turn').toBeLessThan(ORDINARY_REPLY_MS);
    expect((stack.provider.session(session)?.sent ?? []).filter(sent => sent === text), 'delivered once').toHaveLength(1);

    // Every frame from the stop to the answer, the header and the conversation said the same.
    const disagreeing = disagreements(await samples(page), stoppedAt);
    // The restart's line gives the person's local time, never the Relay's UTC stamp. It is folded with the other background events.
    await page.evaluate(() => [...document.querySelectorAll<HTMLButtonElement>('.lab-bot-conversation .orchard-disclosure-button')].filter(button => button.textContent?.includes('background event')).at(-1)?.click());
    const restartLine = await page.locator('.lab-bot-conversation details[data-item-change="restarted"] > summary:visible').last().textContent();
    // The Controller started again within the last minute or two, by the clock of the person's zone (never the test machine's, which may be UTC).
    const clocks = [0, 60_000, 120_000].map(ago => new Intl.DateTimeFormat('en-GB', { timeZone: PERSON_ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(Date.now() - ago));
    expect(restartLine).not.toMatch(/\d{4}-\d\d-\d\dT\d\d:\d\dZ/);
    expect(clocks.map(clock => `Controller restarted · Today ${clock} · work ended`)).toContain(restartLine);

    expect(disagreeing, 'the header and the conversation never disagree').toEqual([]);
    await page.close();
  });

  it(`E58 (${layout}): an assistant let sleep and opened again while its runtime resumes never says Dormant in its header`, async () => {
    const context = contexts[layout]!;
    const botId = await botIdOf(stack, context, bot);
    await expect.poll(() => presenceOf(stack, context, botId), { timeout: 20_000 }).toBe('online');
    await release(stack, context, botId);
    await expect.poll(() => presenceOf(stack, context, botId), { timeout: 10_000 }).toBe('dormant');
    stack.provider.slowResume(COLD_RESUME_MS);
    const opens = stack.provider.opens(session);
    const page = await openChat(context, bot, greeting);
    await expect.poll(() => stack.provider.opens(session), { timeout: 10_000 }).toBeGreaterThan(opens);
    await stack.provider.resumesEnded();
    stack.provider.slowResume(0);
    await expect.poll(() => presenceOf(stack, context, botId), { timeout: 10_000 }).toBe('online');
    await page.waitForFunction(() => [...document.querySelectorAll('.lab-assistant-sentence')].some(line => (line as HTMLElement).offsetParent !== null && line.getAttribute('data-presence') === 'online'), undefined, { timeout: 10_000 });
    const log = await samples(page);
    process.stderr.write(`E58 wake ${JSON.stringify({ browser: process.env.E2E_BROWSER ?? 'chromium', layout, header: log.map(sample => `${sample.at} ${sample.presence}`) })}\n`);
    expect(log.filter(sample => sample.presence === 'dormant'), 'the header never says Dormant while the open wakes the assistant').toEqual([]);
    expect(disagreements(log, 0), 'the header and the conversation never disagree').toEqual([]);
    await page.close();
  });
});
