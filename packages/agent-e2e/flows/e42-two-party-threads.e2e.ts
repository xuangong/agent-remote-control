// E42, two-party threads through the real page, Relay and Controller (`conversation-column.md` V15, V16; `bot-messages.md` B9, B10). Chief asks
// Tracker and Tracker answers with reply_to. The Relay keeps what each said and serves the pair's thread with its receipts. Chief's conversation shows
// the exchange as marker lines, never as frames, and a marker opens the read-only thread with both messages, oldest first.
// Desktop viewport; `E2E_BROWSER=webkit` runs it in WebKit.
import type { Browser, BrowserContext } from '@playwright/test';
import type { BotThread } from '@orchardworks/agent-remote-protocol';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { hasTools, inputs, team } from './bot-team.js';
import { launchBrowser, openPage } from './browser.js';
import { showsText } from './page.js';

let stack: Stack; let browser: Browser;
beforeAll(async () => {
  // Chief forwards Tracker's answer in its own words, as a bot does; the scripted session would otherwise echo the frame back as its answer.
  stack = await startStack({ teams: true, tools: true, turns: text => text.includes('[Message from Tracker') ? [{ reply: 'Tracker says the build is green.' }] : undefined,
    sessions: { chief: { title: 'Chief', history: [{ role: 'user', text: 'Plan the release.' }, { role: 'assistant', text: 'Chief is ready.' }] },
      tracker: { title: 'Tracker', history: [{ role: 'user', text: 'Track the build.' }, { role: 'assistant', text: 'Tracker is ready.' }] } } });
  browser = await launchBrowser();
});
afterAll(async () => { await browser?.close(); await stack?.close(); });

async function basePath(context: BrowserContext): Promise<string> {
  return stack.origin + ((await (await context.request.get(stack.origin + '/auth/status')).json()) as { basePath: string }).basePath;
}
async function botIds(context: BrowserContext): Promise<Record<string, string>> {
  const { groups } = await (await context.request.get(await basePath(context) + 'v1/windows')).json() as { groups: Array<{ bots?: { members: Record<string, { botId?: string; name?: string }> } }> };
  return Object.fromEntries(groups.flatMap(group => Object.values(group.bots?.members ?? {})).flatMap(member => member.botId && member.name ? [[member.name, member.botId]] : []));
}

it('E42: the Relay serves the thread of two bots with its receipts, and the bot\'s conversation shows it as marker lines that open the read-only thread', async () => {
  // The workbench opens the group's sessions, so the Controller reads them as bots and gives them their tools; Bot mode comes after.
  const { context, page } = await openPage(browser, stack.origin + '/', { viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
  await team(stack, context);
  await hasTools(stack, 'chief');
  await hasTools(stack, 'tracker');
  const ids = await botIds(context);
  const chief = ids.Chief!, tracker = ids.Tracker!;

  const asked = await stack.provider.useTool('chief', 'message', { to: 'Tracker', text: 'Is the build green?', operationId: 'e42-ask' }) as { messageId: string };
  await expect.poll(() => inputs(stack, 'tracker').some((input: { kind: string; body?: string }) => input.kind === 'assistant' && input.body === 'Is the build green?'), { timeout: 20_000 }).toBe(true);
  await stack.provider.useTool('tracker', 'message', { to: 'Chief', text: 'Green since 10:02.', reply_to: asked.messageId, operationId: 'e42-answer' });
  await expect.poll(() => inputs(stack, 'chief').some((input: { kind: string; body?: string }) => input.kind === 'assistant' && input.body === 'Green since 10:02.'), { timeout: 20_000 }).toBe(true);

  // The Relay's read: both directions, oldest first, the answer naming the question, the question answered.
  const read = async () => (await (await context.request.get(`${await basePath(context)}v1/remote/bots/${chief}/messages?with=${tracker}`)).json()) as BotThread;
  await expect.poll(async () => (await read()).messages.map(message => [message.from === chief ? 'chief' : 'tracker', message.text]), { timeout: 20_000 })
    .toEqual([['chief', 'Is the build green?'], ['tracker', 'Green since 10:02.']]);
  const thread = await read();
  expect(thread.messages[1]).toMatchObject({ replyTo: asked.messageId });
  expect(thread.messages[0]).toMatchObject({ answered: true });
  expect((await context.request.get(`${await basePath(context)}v1/remote/bots/${chief}/messages?before=yesterday`)).status()).toBe(400);

  // Chief's conversation: the exchange is marker lines, the frame is not on screen.
  await page.goto(stack.origin + '/?mode=bot', { waitUntil: 'domcontentloaded' });
  await page.locator('.lab-bot-row:visible', { hasText: 'Chief' }).first().click();
  await showsText(page, 'Chief is ready.');
  const markers = page.locator('.lab-bot-conversation .agent-exchange-markers .orchard-marker-line');
  await expect.poll(async () => (await markers.allTextContents()).map(text => text.replace(/\s+/g, ' ').trim()), { timeout: 20_000 })
    .toEqual(expect.arrayContaining([expect.stringContaining('Message to Tracker'), expect.stringContaining('Message from Tracker')]));
  expect(await page.locator('.lab-bot-conversation').getByText('This is a message from another bot').count()).toBe(0);

  // The marker opens the read-only thread.
  await markers.filter({ hasText: 'Message from Tracker' }).first().click();
  const pane = page.locator('.agent-thread');
  await pane.waitFor({ state: 'visible' });
  expect(await pane.locator('.agent-thread-read-only').textContent()).toContain('Read-only');
  await expect.poll(() => pane.locator('.agent-thread-text').allTextContents(), { timeout: 20_000 }).toEqual(['Is the build green?', 'Green since 10:02.']);
  expect(await pane.locator('textarea, [contenteditable="true"]').count()).toBe(0);
  await context.close();
});
