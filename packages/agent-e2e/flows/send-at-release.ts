// What the E52 flows share (a message sent around a bot's sleep): the bot's id and presence, the owner's "Let it sleep", a send timed from
// Enter to the bubble and to the reply, and the count of the owner's bubbles and replies once a send has settled.
import type { BrowserContext, Page } from '@playwright/test';
import { expect } from 'vitest';
import type { Stack } from '@orchardworks/agent-e2e/stack';

/** Chief, which answers a message, and Tracker: the sessions of the team the flows open. */
export const SEND_AT_RELEASE_SESSIONS = {
  chief: { title: 'Chief', history: [{ role: 'user' as const, text: 'Plan the release.' }, { role: 'assistant' as const, text: 'Chief is ready.' }] },
  tracker: { title: 'Tracker', history: [{ role: 'user' as const, text: 'Track the build.' }, { role: 'assistant' as const, text: 'Tracker is ready.' }] },
};

async function basePath(stack: Stack, context: BrowserContext): Promise<string> {
  return stack.origin + ((await (await context.request.get(stack.origin + '/auth/status')).json()) as { basePath: string }).basePath;
}
/** The id of the account's bot named `name`. */
export async function botIdOf(stack: Stack, context: BrowserContext, name: string): Promise<string> {
  const { groups } = await (await context.request.get(await basePath(stack, context) + 'v1/windows')).json() as { groups: Array<{ bots?: { members: Record<string, { botId?: string; name?: string }> } }> };
  return groups.flatMap(group => Object.values(group.bots?.members ?? {})).find(member => member.name === name)!.botId!;
}
export const chiefId = (stack: Stack, context: BrowserContext): Promise<string> => botIdOf(stack, context, 'Chief');
export async function presenceOf(stack: Stack, context: BrowserContext, botId: string): Promise<string | undefined> {
  return ((await (await context.request.get(`${await basePath(stack, context)}v1/remote/bots/${botId}/presence`)).json()) as { current?: { state: string } }).current?.state;
}
/** The owner's "Let it sleep". */
export async function release(stack: Stack, context: BrowserContext, botId: string): Promise<void> {
  const response = await context.request.post(`${await basePath(stack, context)}v1/remote/bots/${botId}/presence/actions`, { headers: { origin: stack.origin }, data: { action: 'release' } });
  expect(response.status(), await response.text()).toBe(200);
}

/**
 * Types `text` and presses Enter, and resolves with the milliseconds from Enter until the bubble shows, until the reply shows, and every
 * word the page said meanwhile that a refused or stuck send says. Measured in the page, from mutations, so no polling adds to them.
 */
export async function sendAndTime(page: Page, text: string, reply: string, submit: (page: Page) => Promise<void> = page => page.keyboard.press('Enter')): Promise<{ bubbleMs: number; replyMs: number; refusals: string[]; held: boolean }> {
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
        // Whether the composer ever put the message into the chip beside it, the place of a message held for the session: watched from
        // before Enter, on every change of the conversation, so no frame of it is missed.
        if ([...conversation.querySelectorAll<HTMLElement>('[data-testid="pending-send"]')].some(chip => chip.innerText.includes(text))) held = true;
        if (bubbleMs >= 0 && answered()) { observer.disconnect(); clearTimeout(limit); done({ bubbleMs, replyMs: performance.now() - start, refusals: [...refusals], held }); }
      };
      const observer = new MutationObserver(check);
      observer.observe(conversation, { subtree: true, childList: true, characterData: true, attributes: true });
      const limit = setTimeout(() => { observer.disconnect(); done({ bubbleMs, replyMs: -1, refusals: [...refusals], held }); }, 30_000);
    });
  }, { text, reply });
  await submit(page);
  return await page.evaluate(() => (window as unknown as { e52: Promise<{ bubbleMs: number; replyMs: number; refusals: string[]; held: boolean }> }).e52);
}

/** How many of the owner's own bubbles, and how many replies, hold `text`: a duplicate shows as two. */
export const ownBubbles = (page: Page, text: string) => page.locator('.lab-bot-conversation .agent-message-user', { hasText: text }).count();
export const replies = (page: Page, text: string) => page.locator('.lab-bot-conversation .agent-message-assistant', { hasText: text }).count();

/**
 * Waits until the send of `text` has settled: its bubble is the conversation's own row (the outgoing ledger consumed its echo) and its
 * reply shows. A duplicate after that would be a second bubble or reply in the same conversation.
 */
export async function settled(page: Page, text: string, reply: string): Promise<void> {
  await page.waitForFunction(({ text, reply }) => {
    const conversation = document.querySelector('.lab-bot-conversation');
    if (!conversation) return false;
    const pending = [...conversation.querySelectorAll<HTMLElement>('.agent-outgoing-message')].some(row => row.innerText.includes(text));
    return !pending && [...conversation.querySelectorAll<HTMLElement>('.agent-message-assistant')].some(row => row.innerText.includes(reply));
  }, { text, reply }, { timeout: 10_000, polling: 'raf' });
}

/** Records in each page of `context` when a `send_message` frame leaves it (`sentAt`), by the wall clock the flow also reads. */
export async function recordSends(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    const sent: Array<{ at: number; text: string }> = [];
    (window as unknown as { e52Sends: typeof sent }).e52Sends = sent;
    const original = WebSocket.prototype.send;
    WebSocket.prototype.send = function (this: WebSocket, data: string | ArrayBufferLike | Blob | ArrayBufferView) {
      if (typeof data === 'string' && data.includes('"type":"send_message"')) sent.push({ at: Date.now(), text: data });
      return original.call(this, data);
    };
  });
}
/** When the page's `send_message` frame carrying `text` left it, if it did. */
export async function sentAt(page: Page, text: string): Promise<number | undefined> {
  return page.evaluate(needle => (window as unknown as { e52Sends: Array<{ at: number; text: string }> }).e52Sends.find(frame => frame.text.includes(needle))?.at, JSON.stringify(text).slice(1, -1));
}
