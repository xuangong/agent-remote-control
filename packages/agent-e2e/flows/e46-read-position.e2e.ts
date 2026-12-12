// E46, the read position of a chat on two devices of one account (conversation-column.md V18), through the real page, Relay and
// Controller. The owner has read Chief on a desktop and keeps a phone on the Chats list. A message the owner sends from the command
// line, the stand-in for a third device, never marks Chief unread on either device while Chief works; Chief's reply does. The phone
// opens Chief at the latest message with a "New messages" divider above the reply, and the desktop's row is read again at once.
// Desktop and a phone viewport; `E2E_BROWSER=webkit` runs both in WebKit.
import type { Browser, Page } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { team } from './bot-team.js';
import { launchBrowser, openPage, openPageIn } from './browser.js';
import { showsText } from './page.js';

async function send(page: Page, text: string): Promise<void> {
  await page.locator('.lab-bot-conversation [data-testid="prompt-input"]').first().click();
  await page.keyboard.type(text);
  await page.locator('.lab-bot-conversation [data-testid="prompt-submit"]').first().click();
}

const REPLY = 'The build is green.';
let stack: Stack; let browser: Browser;
beforeAll(async () => {
  stack = await startStack({ teams: true,
    turns: text => text.includes('Write the notes.') ? [{ reply: 'Notes written.', streamMs: 1000 }]
      : text.includes('Check the build.') ? [{ tool: 'Bash', input: 'npm run build', output: 'built', ms: 3000 }, { reply: REPLY }] : undefined,
    sessions: {
      chief: { title: 'Chief', history: [{ role: 'user', text: 'Plan the release.' }, { role: 'assistant', text: 'Chief is ready.' }] },
      tracker: { title: 'Tracker', history: [{ role: 'user', text: 'Track the build.' }, { role: 'assistant', text: 'Tracker is ready.' }] },
    } });
  browser = await launchBrowser();
});
afterAll(async () => { await browser?.close(); await stack?.close(); });

const CHIEF = () => `${stack.hostId}/${stack.provider.providerId}/chief`;
const row = (page: Page, name: string) => page.locator('.lab-bot-row:visible', { hasText: name }).first();
const unread = async (page: Page, name: string) => await row(page, name).getAttribute('data-unread') === 'true';

it('E46: your own message from another device never marks a chat unread; the reply does, and the chat opens at a "New messages" divider', async () => {
  const desktop = await openPage(browser, stack.origin + '/?mode=bot', { viewport: { width: 1280, height: 800 } });
  await team(stack, desktop.context);
  const phoneContext = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const phone = await openPageIn(phoneContext, stack.origin + '/?mode=bot', { viewport: { width: 390, height: 844 }, mobile: true });
    await row(phone.page, 'Chief').waitFor();
    // The desktop asks Chief for notes and reads the streamed reply as it arrives; the phone sees it read.
    await row(desktop.page, 'Chief').click();
    await showsText(desktop.page, 'Chief is ready.');
    await send(desktop.page, 'Write the notes.');
    await showsText(desktop.page, 'Notes written.');
    await expect.poll(() => row(phone.page, 'Chief').innerText(), { timeout: 10_000 }).toContain('Notes written.');
    await expect.poll(() => unread(phone.page, 'Chief')).toBe(false);
    // The desktop moves to Tracker, so no device has Chief on screen.
    await row(desktop.page, 'Tracker').click();
    await showsText(desktop.page, 'Tracker is ready.');
    // Chief's runtime closes, as a dormant bot's does; the next send reopens it from its transcript, which dates the streamed reply as it ended.
    const base = stack.origin + ((await (await desktop.context.request.get(stack.origin + '/auth/status')).json()) as { basePath: string }).basePath;
    const { groups } = await (await desktop.context.request.get(base + 'v1/windows')).json() as { groups: Array<{ bots?: { members: Record<string, { botId?: string; name?: string }> } }> };
    const chiefId = groups.flatMap(group => Object.values(group.bots?.members ?? {})).find(member => member.name === 'Chief')!.botId!;
    await expect.poll(async () => (await desktop.context.request.post(`${base}v1/remote/bots/${chiefId}/presence/actions`, { headers: { origin: stack.origin }, data: { action: 'release' } })).status(), { timeout: 15_000 }).toBe(200);
    await expect.poll(() => stack.provider.releases('chief'), { timeout: 15_000 }).toBeGreaterThan(0);
    expect(await unread(desktop.page, 'Chief')).toBe(false);

    // The owner's own message, from the command line: neither device marks Chief unread while it works.
    const sent = await stack.sessionCommand(['send', CHIEF(), 'Check the build.']);
    expect(sent.code).toBe(0);
    const marked: string[] = [];
    const started = Date.now();
    while (!(await row(phone.page, 'Chief').innerText()).includes(REPLY)) {
      if (Date.now() - started > 20_000) throw new Error('The reply never reached the phone.');
      if (await unread(phone.page, 'Chief')) marked.push(`phone at ${Date.now() - started} ms`);
      if (await unread(desktop.page, 'Chief')) marked.push(`desktop at ${Date.now() - started} ms`);
      await phone.page.waitForTimeout(100);
    }
    expect(marked).toEqual([]);

    // The reply is the other side's: unread on both devices until one of them shows it.
    await expect.poll(() => unread(phone.page, 'Chief'), { timeout: 10_000 }).toBe(true);
    await expect.poll(() => unread(desktop.page, 'Chief'), { timeout: 10_000 }).toBe(true);

    // The phone opens Chief: what is unread fits on the screen, so it lands at the latest message with the divider above the reply.
    await row(phone.page, 'Chief').click();
    const divider = phone.page.locator('.lab-bot-conversation [data-unread-divider]:visible');
    await expect.poll(() => divider.count(), { timeout: 10_000 }).toBe(1);
    expect(await divider.getAttribute('aria-label')).toBe('New messages');
    const order = await phone.page.evaluate(reply => {
      const divider = document.querySelector('.lab-bot-conversation [data-unread-divider]')!, rows = [...document.querySelectorAll('.lab-bot-conversation .agent-timeline-entry')];
      const after = rows.filter(row => divider.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).map(row => (row.textContent ?? '').trim());
      return { first: after[0], before: rows.filter(row => row.compareDocumentPosition(divider) & Node.DOCUMENT_POSITION_FOLLOWING).map(row => (row.textContent ?? '').trim()) };
    }, REPLY);
    expect(order.first).toContain(REPLY);
    expect(order.before.join('\n')).toContain('Check the build.');
    await expect.poll(() => phone.page.evaluate(reply => {
      const timeline = [...document.querySelectorAll<HTMLElement>('.lab-bot-conversation [data-testid="timeline"]')].find(node => node.offsetParent !== null)!.getBoundingClientRect();
      const message = [...document.querySelectorAll('.lab-bot-conversation .agent-timeline-entry')].find(row => row.textContent?.includes(reply))!.getBoundingClientRect();
      return message.top >= timeline.top && message.bottom <= timeline.bottom + 1;
    }, REPLY)).toBe(true);
    // Read on the phone, Chief is read on the desktop too.
    await expect.poll(() => unread(desktop.page, 'Chief'), { timeout: 10_000 }).toBe(false);
  } finally { await phoneContext.close(); await desktop.context.close(); }
});
