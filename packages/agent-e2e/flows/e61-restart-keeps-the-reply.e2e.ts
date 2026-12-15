// E61, a Controller killed while a bot's reply streams loses nothing and doubles nothing (IM audit N20, N21; item 115). The Controller and the
// CLI it started die together, as a killed Controller's process group does, so the reply never reaches the native history: the reread after the
// restart does not hold it. What the person already read of it stays in the conversation, a line in their local time says the Controller
// restarted, and their next message, sent while the Controller is away or as soon as the page takes input again, shows once on this device
// and on the person's other one, reaches the runtime once and never reads as unconfirmed; the restart reaches the bot even when that message's
// turn runs before the Controller has read which sessions are bots.
// Desktop and phone; `E2E_BROWSER=webkit` runs it in WebKit.
import { randomUUID } from 'node:crypto';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createWindowView } from '@orchardworks/agent-remote-protocol';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { hasTools, inputs } from './bot-team.js';
import { launchBrowser, openPageIn, resetWindows } from './browser.js';
import { botRow, holdsText, showsText } from './page.js';
import { ownBubbles, sendAndTime, settled } from './send-at-release.js';

const STORY = 'Tell the lighthouse story.';
const PARTIAL = 'The keeper climbed the stairs';
const PERSON_ZONE = 'Asia/Shanghai';
const RESUME_MS = 2_500;
/**
 * How long the answer to a message sent while the Controller is away streams: its turn, which starts as soon as the Controller is back, still runs
 * when the Controller has read which sessions are bots, and the restart of the bot must still be reported then.
 */
const HELD_REPLY_MS = 4_000;

/** One bot for each layout and each moment of the send, so every case starts from a conversation no restart touched. */
const BOTS = {
  'desktop-down': { name: 'Chief', greeting: 'Chief is ready.' },
  'desktop-back': { name: 'Tracker', greeting: 'Tracker is ready.' },
  'phone-down': { name: 'Keeper', greeting: 'Keeper is ready.' },
  'phone-back': { name: 'Warden', greeting: 'Warden is ready.' },
} as const;
type Case = keyof typeof BOTS;

let stack: Stack; let browser: Browser;
const contexts: Partial<Record<'desktop' | 'phone', BrowserContext>> = {};
beforeAll(async () => {
  stack = await startStack({ teams: true, tools: true, steer: true,
    turns: text => text.includes(STORY) ? [{ reply: `${PARTIAL} at dusk and lit the lamp, and the ships came home. QUARTZ`, streamMs: 60_000 }]
      : text.includes('[Controller restarted · ') ? [{ reply: 'Looked at what the restart ended.' }]
      : /AFTER \w+ down\./.test(text) ? [{ reply: `Echo: ${text}`, streamMs: HELD_REPLY_MS }] : undefined,
    sessions: Object.fromEntries(Object.entries(BOTS).map(([session, bot]) => [session, { title: bot.name, history: [{ role: 'user' as const, text: 'Keep the light.' }, { role: 'assistant' as const, text: bot.greeting }] }])) });
  browser = await launchBrowser();
  contexts.desktop = await browser.newContext({ viewport: { width: 1280, height: 800 }, timezoneId: PERSON_ZONE });
  await group(contexts.desktop);
  contexts.phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, timezoneId: PERSON_ZONE });
}, 60_000);
afterAll(async () => { await browser?.close(); await stack?.close(); });

/** One group of the account with the four bots, from a Window that holds nothing else. */
async function group(context: BrowserContext): Promise<void> {
  await resetWindows(context, stack.origin);
  const status = await (await context.request.get(stack.origin + '/auth/status')).json() as { basePath: string };
  const sessions = Object.entries(BOTS);
  const response = await context.request.post(stack.origin + status.basePath + 'v1/windows', { headers: { origin: stack.origin }, data: { operationId: randomUUID(), issuedAt: Date.now(),
    window: { schemaVersion: 3, id: randomUUID(), title: 'Lighthouse', revision: 0, selectedPrimaryViewId: sessions[0]![0], selectedViewId: sessions[0]![0],
      views: sessions.map(([session, bot]) => createWindowView(session, { hostId: stack.hostId, providerId: stack.provider.providerId, nativeSessionId: session, title: bot.name }, 'primary')) },
    bots: { rank: 'm', members: Object.fromEntries(sessions.map(([session, bot]) => [session, { name: bot.name }])) } } });
  if (!response.ok()) throw new Error(`The group could not be created (${response.status()}).`);
}

async function openChat(context: BrowserContext, name: string, greeting: string): Promise<Page> {
  const { page } = await openPageIn(context, stack.origin + '/?mode=bot');
  // Keeper's row is found by its name: Tracker's row, above it, may quote the story's "The keeper climbed the stairs".
  await botRow(page, name).click();
  await holdsText(page, greeting);
  return page;
}
const conversationText = (page: Page) => page.locator('.lab-bot-conversation:visible').first().innerText();

describe.each([{ layout: 'desktop' as const }, { layout: 'phone' as const }])('E61 on the $layout', ({ layout }) => {
  // A phone's keyboard Enter makes a new line: the send button sends there.
  const submit = (page: Page) => layout === 'phone' ? page.locator('.lab-bot-conversation [data-testid="prompt-submit"]:visible').first().click() : page.keyboard.press('Enter');
  /**
   * Kills the Controller and its CLI while the story streams and starts it again; the person sends `text` while it is away (`down`) or as soon as
   * the page takes input again (`back`). Then checks that nothing was lost or doubled.
   */
  const killMidReplyAndSend = async (when: 'down' | 'back') => {
    const session: Case = `${layout}-${when}`, { name, greeting } = BOTS[session];
    const page = await openChat(contexts[layout]!, name, greeting);
    // The person's other device has the same chat open throughout.
    const other = await openChat(contexts[layout === 'desktop' ? 'phone' : 'desktop']!, name, greeting);
    await hasTools(stack, session);
    const input = page.locator('.lab-bot-conversation [data-testid="prompt-input"]').first();
    await input.focus();
    await page.keyboard.insertText(STORY);
    await submit(page);
    await showsText(page, PARTIAL);
    // The reply has streamed a while, as in the audit, where the chat's row already quoted it: the Relay's journal holds every row shown.
    await expect.poll(() => stack.journalItems(session), { timeout: 10_000 }).toBe(stack.provider.history(session).length);

    // The Controller is killed, and its CLI with it: the reply's words reach no transcript.
    const restartsBefore = inputs(stack, session).filter(each => each.kind === 'restarted').length;
    stack.provider.cliKilled(session);
    await stack.killController();
    const text = `Reply with AFTER ${layout} ${when}.`;
    let sending: ReturnType<typeof sendAndTime> | undefined;
    if (when === 'down') {
      await expect.poll(() => input.isEditable(), { timeout: 15_000 }).toBe(true);
      sending = sendAndTime(page, text, `Echo: ${text}`, submit);
      await page.waitForFunction(needle => [...document.querySelectorAll<HTMLElement>('.lab-bot-conversation .agent-message-user')].some(row => row.offsetParent !== null && row.innerText.includes(needle)), text);
    }
    // A CLI resumes its session in seconds, as Claude Code does: the page takes input again before the session's history was read again.
    if (when === 'back') stack.provider.slowResume(RESUME_MS);
    // The message that waited at the Relay runs as soon as the Controller is back, before the Controller has read which sessions are bots.
    const readBots = when === 'down' ? await stack.holdBotsRead() : undefined;
    await stack.startController();
    if (readBots) {
      await expect.poll(() => (stack.provider.session(session)?.sent ?? []).includes(text) && stack.provider.session(session)?.isRunning(), { timeout: 15_000 }).toBe(true);
      readBots();
    }
    if (when === 'back') {
      await expect.poll(() => input.isEditable(), { timeout: 15_000 }).toBe(true);
      sending = sendAndTime(page, text, `Echo: ${text}`, submit);
    }
    const timed = await sending!;
    process.stderr.write(`E61 ${JSON.stringify({ browser: process.env.E2E_BROWSER ?? 'chromium', layout, when, ...timed })}\n`);
    expect(timed.replyMs, 'the message was answered').toBeGreaterThan(0);
    // Its echo settles the sent copy; a copy its echo did not settle stays beside it, and is counted below.
    await settled(page, text, `Echo: ${text}`).catch(() => undefined);
    // The restart reached the bot, and its own turn about it has ended: nothing else is still to come.
    await expect.poll(() => inputs(stack, session).filter(each => each.kind === 'restarted').length, { timeout: 20_000, message: 'the bot is told of the restart' }).toBe(restartsBefore + 1);
    await expect.poll(() => stack.provider.session(session)?.isRunning(), { timeout: 10_000 }).toBe(false);
    await holdsText(page, 'Looked at what the restart ended.');

    // One copy of the message, delivered once, and none left saying its delivery is in doubt.
    expect(await ownBubbles(page, text), 'the message shows once').toBe(1);
    expect(await page.locator('.lab-bot-conversation .agent-outgoing-message', { hasText: text }).count(), 'no sent copy waits beside its echo').toBe(0);
    expect((stack.provider.session(session)?.sent ?? []).filter(sent => sent === text), 'the runtime received the message once').toHaveLength(1);
    expect(await page.locator('.lab-bot-conversation [data-delivery-state="unconfirmed"], .lab-bot-conversation [data-delivery-state="failed"]').count(), 'no copy reads as unconfirmed or failed').toBe(0);
    expect(await conversationText(page)).not.toContain('Delivery not confirmed');

    // What the person read of the reply is still there, before the restart's line, which gives their local time unfolded.
    expect(await conversationText(page), 'the reply written before the kill stays').toContain(PARTIAL);
    const restartLine = page.locator('.lab-bot-conversation details[data-item-change="restarted"] > summary:visible').last();
    await expect.poll(() => restartLine.count(), { timeout: 5_000 }).toBeGreaterThan(0);
    const clocks = [0, 60_000, 120_000].map(ago => new Intl.DateTimeFormat('en-GB', { timeZone: PERSON_ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(Date.now() - ago));
    expect(clocks.map(clock => `Controller restarted · Today ${clock} · work ended`)).toContain(await restartLine.textContent());
    const order = await page.evaluate(partial => {
      const conversation = [...document.querySelectorAll<HTMLElement>('.lab-bot-conversation')].find(node => node.offsetParent !== null)!;
      const rows = [...conversation.querySelectorAll<HTMLElement>('.agent-message-assistant, details[data-item-change="restarted"]')];
      return { reply: rows.findIndex(row => row.innerText.includes(partial)), restart: rows.map(row => row.matches('details')).lastIndexOf(true) };
    }, PARTIAL);
    expect(order.reply, 'the kept reply comes before the restart line').toBeLessThan(order.restart);

    // The other device shows the same: the message once, the reply kept and the restart's line.
    await holdsText(other, `Echo: ${text}`);
    await holdsText(other, 'Looked at what the restart ended.');
    expect(await ownBubbles(other, text), 'the other device shows the message once').toBe(1);
    expect(await other.locator('.lab-bot-conversation .agent-outgoing-message').count(), 'the other device holds no sent copy').toBe(0);
    expect(await conversationText(other), 'the other device keeps the reply written before the kill').toContain(PARTIAL);
    expect(await other.locator('.lab-bot-conversation details[data-item-change="restarted"] > summary:visible').count(), 'the other device shows the restart line').toBeGreaterThan(0);
    await page.close();
    await other.close();
  };
  it(`E61 (${layout}): a message sent while the killed Controller is away shows and is delivered once, and the reply written before the kill stays`, () => killMidReplyAndSend('down'), 45_000);
  it(`E61 (${layout}): a message sent as soon as the restarted Controller takes input shows and is delivered once, and the restart line gives local time`, () => killMidReplyAndSend('back').finally(() => stack.provider.slowResume(0)), 45_000);
});
