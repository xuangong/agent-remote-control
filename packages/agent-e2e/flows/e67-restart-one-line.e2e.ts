// E67, a Controller restart leaves one quiet line and the bot carries on from what the person saw (IM audit N26, N27). The Controller and its
// CLI are killed while a bot's reply streams, so the reply never reaches the native history. After the restart, what the person read of the
// reply is part of what the runtime is given: asked to continue, the bot continues the cut reply instead of denying it; each device shows its
// recovery reply exactly once. The conversation shows one restart line in the person's local time, as soon as the Controller is back and before the
// person writes again; no internal notice (the main session's busy note); no line for the standing instructions the bot is first given with the
// restart's notice; and the bot stops working as soon as its runtime is idle. Desktop and phone; `E2E_BROWSER=webkit` runs it in WebKit.
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { hasTools, inputs, team } from './bot-team.js';
import { launchBrowser, openPageIn } from './browser.js';
import { botRow, holdsText, showsText } from './page.js';

const STORY = 'Tell the lighthouse story.';
const REPLY = 'The keeper climbed the stairs at dusk and lit the lamp, and the ships came home. QUARTZ';
/** What the person sees of the reply when the Controller is killed: the scripted CLI streams its first half, then waits. */
const SEEN = REPLY.slice(0, Math.ceil(REPLY.length / 2));
const CONTINUE = 'Please continue the story.';
const PERSON_ZONE = 'Asia/Shanghai';
/** How long after the page takes input again the restart's line may take: the restart is known once the Controller is back. */
const RESTART_LINE_MS = 1_500;
/** The answers of a bot that was given what the person saw of its reply, and of one that was not. */
const CONTINUED = 'Continuing where the restart cut me off: the ships came home.';
const DENIED = 'I did not write that story.';
const RESTART_KNOWN = 'The restart cut my story short.';
const RESTART_DENIED = 'Nothing needs to be rerun.';

/**
 * Whether the runtime has been given what the person saw of the cut reply, in any input since the restart. A scripted CLI keeps no context:
 * it answers from what it was sent, as a real one answers from its history.
 */
let given = false;
/** Every input the scripted CLIs took, across restarts (a restarted CLI starts a fresh record of what it was sent). */
const received: string[] = [];
let stack: Stack; let browser: Browser;
const contexts: Partial<Record<'desktop' | 'phone', BrowserContext>> = {};
beforeAll(async () => {
  stack = await startStack({ teams: true, tools: true, steer: true,
    turns: text => {
      received.push(text);
      if (text.includes(STORY)) return [{ reply: REPLY, streamMs: 60_000 }];
      given ||= text.includes(SEEN);
      if (text.includes('[Controller restarted · ')) return [{ reply: given ? RESTART_KNOWN : RESTART_DENIED }];
      if (text.includes(CONTINUE)) return [{ reply: given ? CONTINUED : DENIED }];
      return undefined;
    },
    sessions: {
      chief: { title: 'Chief', history: [{ role: 'user', text: 'Plan the release.' }, { role: 'assistant', text: 'Chief is ready.' }] },
      tracker: { title: 'Tracker', history: [{ role: 'user', text: 'Track the build.' }, { role: 'assistant', text: 'Tracker is ready.' }] },
    } });
  browser = await launchBrowser();
  contexts.desktop = await browser.newContext({ viewport: { width: 1280, height: 800 }, timezoneId: PERSON_ZONE });
  await team(stack, contexts.desktop);
  contexts.phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, timezoneId: PERSON_ZONE });
}, 60_000);
afterAll(async () => { await browser?.close(); await stack?.close(); });

const restartLines = (page: Page) => page.locator('.lab-bot-conversation details[data-item-change="restarted"] > summary');
/** A line for the bot's standing instructions; a bot without a mission is first given them with the restart's notice. */
const standingLines = (page: Page) => page.locator('.lab-bot-conversation [data-standing-version]');

async function checkRecovery(page: Page): Promise<void> {
  const reply = page.locator('.lab-bot-conversation:visible .agent-message-assistant:visible', { hasText: RESTART_KNOWN });
  await expect.poll(() => conversationText(page), { timeout: 10_000, message: 'the chat renders the recovery reply' }).toContain(RESTART_KNOWN);
  expect(await reply.count(), 'one visible assistant reply to the restart').toBe(1);
  const text = await conversationText(page);
  expect(text.split(RESTART_KNOWN).length - 1, 'one copy of the recovery reply in the chat').toBe(1);
  expect(await restartLines(page).count()).toBe(1);
  expect(await restartLines(page).isVisible()).toBe(true);
  expect(await standingLines(page).count()).toBe(0);
  expect(text).not.toMatch(/Standing instructions updated|main session busy|Busy in main session|cut-reply/i);
}

async function openChat(context: BrowserContext, name: string, greeting: string): Promise<Page> {
  const { page } = await openPageIn(context, stack.origin + '/?mode=bot');
  await botRow(page, name).first().click();
  await holdsText(page, greeting);
  return page;
}
const conversationText = (page: Page) => page.locator('.lab-bot-conversation:visible').first().innerText();
/** Whether the conversation shows the bot at work: its "writing" line or the Stop button. */
const working = (page: Page) => page.evaluate(() => {
  const shown = (node: Element) => (node as HTMLElement).offsetParent !== null;
  const conversation = [...document.querySelectorAll('.lab-bot-conversation')].find(shown);
  return [...conversation?.querySelectorAll('.agent-turn-status, [data-testid="cancel-submit"]') ?? []].some(shown);
});

describe.each([
  { layout: 'desktop' as const, bot: 'Chief', session: 'chief', greeting: 'Chief is ready.' },
  { layout: 'phone' as const, bot: 'Tracker', session: 'tracker', greeting: 'Tracker is ready.' },
])('E67 on the $layout', ({ layout, bot, session, greeting }) => {
  // A phone's keyboard Enter makes a new line: the send button sends there.
  const submit = (page: Page) => layout === 'phone' ? page.locator('.lab-bot-conversation [data-testid="prompt-submit"]:visible').first().click() : page.keyboard.press('Enter');
  it(`E67 (${layout}): after the Controller is killed mid-reply, the bot continues what the person saw, one restart line shows, no busy notice, and working ends`, async () => {
    given = false;
    const page = await openChat(contexts[layout]!, bot, greeting);
    const other = await openChat(contexts[layout === 'desktop' ? 'phone' : 'desktop']!, bot, greeting);
    await hasTools(stack, session);
    const input = page.locator('.lab-bot-conversation [data-testid="prompt-input"]').first();
    await input.focus();
    await page.keyboard.insertText(STORY);
    await submit(page);
    await showsText(page, SEEN);
    await expect.poll(() => stack.journalItems(session), { timeout: 10_000 }).toBe(stack.provider.history(session).length);

    // The Controller is killed, and its CLI with it: the reply's words reach no transcript.
    const restartsBefore = inputs(stack, session).filter(each => each.kind === 'restarted').length;
    stack.provider.cliKilled(session);
    await stack.killController();
    await stack.startController();
    await expect.poll(() => input.isEditable(), { timeout: 15_000 }).toBe(true);
    // The restart's line shows as soon as the restart is known, before the person writes again.
    const editableAt = Date.now();
    await expect.poll(() => restartLines(page).count(), { timeout: RESTART_LINE_MS, message: 'the restart line shows before the next message' }).toBe(1);
    process.stderr.write(`E67 ${JSON.stringify({ browser: process.env.E2E_BROWSER ?? 'chromium', layout, restartLineAfterInputMs: Date.now() - editableAt })}\n`);

    // The recovery turn has its own reply. Wait for both devices to render it before sending anything else.
    await Promise.all([checkRecovery(page), checkRecovery(other)]);

    // The person asks the bot to go on.
    await input.focus();
    await page.keyboard.insertText(CONTINUE);
    await submit(page);
    await expect.poll(() => inputs(stack, session).filter(each => each.kind === 'restarted').length, { timeout: 20_000, message: 'the bot is told of the restart' }).toBe(restartsBefore + 1);
    await holdsText(page, CONTINUED);
    expect(given, 'the runtime was given what the person saw of the cut reply').toBe(true);

    // Working ends as soon as the runtime is idle.
    await expect.poll(() => stack.provider.session(session)?.isRunning(), { timeout: 10_000 }).toBe(false);
    await expect.poll(() => working(page), { timeout: 5_000, message: 'the conversation stops showing the bot at work' }).toBe(false);

    const text = await conversationText(page);
    expect(text, 'the reply the person read stays').toContain(SEEN);
    expect(text, 'the bot never denies the reply on screen').not.toContain(DENIED);
    expect(text).not.toContain(RESTART_DENIED);
    expect(text, 'no internal notice reaches the chat').not.toMatch(/main session busy|Busy in main session/i);
    expect(text, 'no note the Controller gave the runtime shows').not.toContain('cut-reply');
    expect(await page.locator('.lab-bot-conversation .agent-message-user', { hasText: CONTINUE }).count(), 'the person\'s message shows once').toBe(1);
    const user = await page.locator('.lab-bot-conversation .agent-message-user', { hasText: CONTINUE }).first().innerText();
    expect(user.trim(), 'the person\'s bubble holds only their words').toBe(CONTINUE);

    // One restart line, in the person's local time, after the reply it cut.
    await expect.poll(() => restartLines(page).count(), { timeout: 5_000 }).toBe(1);
    // The bot was first given its standing instructions with the restart's notice: nothing the person set changed, so no line says so.
    expect(received.some(input => input.includes('[Controller restarted · ') && input.includes('[Your standing instructions · ')), 'the instructions rode with the notice').toBe(true);
    expect(await standingLines(page).count(), 'no standing-instructions line').toBe(0);
    expect(text).not.toContain('Standing instructions updated');
    const clocks = [0, 60_000, 120_000].map(ago => new Intl.DateTimeFormat('en-GB', { timeZone: PERSON_ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(Date.now() - ago));
    expect(clocks.map(clock => `Controller restarted · Today ${clock} · work ended`)).toContain(await restartLines(page).first().textContent());
    await expect.poll(() => conversationText(other), { timeout: 10_000 }).toContain(CONTINUED);
    await Promise.all([checkRecovery(page), checkRecovery(other)]);
    await other.close();
    await page.close();
  }, 45_000);
});
