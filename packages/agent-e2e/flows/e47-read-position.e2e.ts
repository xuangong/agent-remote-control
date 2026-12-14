// E47, the read position of a chat on two devices of one account (conversation-column.md V18), through the real page, Relay and
// Controller. The owner has read Chief on a desktop and keeps a phone on the Chats list. A message the owner sends from the command
// line, the stand-in for a third device, never marks Chief unread on either device while Chief works; Chief's reply does. The phone
// opens Chief at the latest message with a "New messages" divider above the reply, and the desktop's row is read again at once.
// E47b (V18, V20): a reply that arrives while its chat is on the phone's screen stays read on both devices however soon the owner leaves;
// a dormant chat lists its last message and time on a second phone that never saw it, opening it there reads it on every device, and the
// owner's own message that wakes the bot marks nothing while it works. The catalog lists no state for sessions it does not hold, as
// Claude Code's does, so a dormant bot is known only by what its Controller remembers. E47c (V20): a desktop tab's title starts with the
// number of unread chats as one turns unread, and drops it once that chat is opened. E47d (V18): a chat read earlier on a device stays mounted
// when the reader moves on, and coming back to it after a reply is a new opening with its own divider, on the desktop and on the phone.
// E47e (V26): a chat opened at its divider, more unread than a screen holds, and the owner sends: their message shows at the latest, and
// "Back to latest" neither stays nor counts it, on the desktop and on the phone. E47f (V26): a message the owner sends from the phone
// moves nothing on the desktop, where they read further back, and its "Back to latest" counts only Chief's reply.
// Desktop and a phone viewport; `E2E_BROWSER=webkit` runs both in WebKit.
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { team } from './bot-team.js';
import { launchBrowser, openPage, openPageIn } from './browser.js';
import { holdsText, showsText } from './page.js';

async function send(page: Page, text: string): Promise<void> {
  await page.locator('.lab-bot-conversation [data-testid="prompt-input"]').first().click();
  await page.keyboard.type(text);
  await page.locator('.lab-bot-conversation [data-testid="prompt-submit"]').first().click();
}

const REPLY = 'The build is green.';
/** A reply longer than a phone's or a desktop's screen. */
const REPORT = Array.from({ length: 40 }, (_, index) => `Section ${index + 1}: step ${index + 1} of the release passed with every check green.`).join('\n\n');
let stack: Stack; let browser: Browser;
beforeAll(async () => {
  // The catalog lists sessions it does not hold open with no state, as Claude Code's does: a dormant bot is known only by what its Controller remembers.
  stack = await startStack({ teams: true, catalogState: 'unknown',
    turns: text => text.includes('Write the notes.') ? [{ reply: 'Notes written.', streamMs: 1000 }]
      : text.includes('Write the report.') ? [{ reply: REPORT }]
      : text.includes('Write the summary.') ? [{ reply: REPORT.replaceAll('Section', 'Part') }]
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

it('E47: your own message from another device never marks a chat unread; the reply does, and the chat opens at a "New messages" divider', async () => {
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
    // Each device's row is read in one go, so a reply that lands between two reads is not taken for a dot before it.
    const rowNow = (page: Page) => page.evaluate(name => { const found = [...document.querySelectorAll<HTMLElement>('.lab-bot-row')].find(item => item.offsetParent !== null && item.getAttribute('aria-label') === name);
      return { text: found?.innerText ?? '', unread: found?.getAttribute('data-unread') === 'true' }; }, 'Chief');
    for (;;) {
      if (Date.now() - started > 20_000) throw new Error('The reply never reached the phone.');
      const [onPhone, onDesktop] = await Promise.all([rowNow(phone.page), rowNow(desktop.page)]);
      if (onPhone.unread && !onPhone.text.includes(REPLY)) marked.push(`phone at ${Date.now() - started} ms`);
      if (onDesktop.unread && !onDesktop.text.includes(REPLY)) marked.push(`desktop at ${Date.now() - started} ms`);
      if (onPhone.text.includes(REPLY)) break;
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

const dot = (page: Page, name: string) => row(page, name).locator('.orchard-presence-dot').getAttribute('data-presence');

it('E47b: a reply read while its chat is on screen stays read; a dormant chat lists its last message on a new device, opening it there reads it, and your own message that wakes it marks nothing', async () => {
  const desktop = await openPage(browser, stack.origin + '/?mode=bot', { viewport: { width: 1280, height: 800 } });
  await team(stack, desktop.context);
  const phoneContext = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  let laterContext: BrowserContext | undefined;
  try {
    const phone = await openPageIn(phoneContext, stack.origin + '/?mode=bot', { viewport: { width: 390, height: 844 }, mobile: true });
    await row(desktop.page, 'Chief').click();
    await showsText(desktop.page, 'Chief is ready.');
    // The phone shows Tracker when the owner asks it for notes from the command line: the reply arrives on screen, and the owner
    // goes back to the list as soon as it shows.
    await row(phone.page, 'Tracker').click();
    await showsText(phone.page, 'Tracker is ready.');
    const TRACKER = `${stack.hostId}/${stack.provider.providerId}/tracker`;
    expect((await stack.sessionCommand(['send', TRACKER, 'Write the notes.'])).code).toBe(0);
    await showsText(phone.page, 'Notes written.');
    await phone.page.locator('.lab-bot-back').first().click();
    await row(phone.page, 'Tracker').waitFor();
    // Read where it arrived: neither device ever shows Tracker unread for it.
    const marked: string[] = [];
    const started = Date.now();
    while (!(await row(desktop.page, 'Tracker').innerText()).includes('Notes written.') || Date.now() - started < 3_000) {
      if (Date.now() - started > 15_000) throw new Error('The reply never reached the desktop list.');
      for (const [name, page] of [['phone', phone.page], ['desktop', desktop.page]] as const) if (await unread(page, 'Tracker')) marked.push(`${name} at ${Date.now() - started} ms`);
      await phone.page.waitForTimeout(100);
    }
    expect(marked).toEqual([]);

    // The owner asks Tracker to check the build on the desktop and moves to Chief before it answers: its reply is unread.
    await row(desktop.page, 'Tracker').click();
    await showsText(desktop.page, 'Notes written.');
    await send(desktop.page, 'Check the build.');
    await expect.poll(() => stack.provider.session('tracker')?.sent.some(text => text.includes('Check the build.')) ?? false, { timeout: 10_000 }).toBe(true);
    await row(desktop.page, 'Chief').click();
    await showsText(desktop.page, 'Chief is ready.');
    await expect.poll(() => row(desktop.page, 'Tracker').innerText(), { timeout: 20_000 }).toContain(REPLY);
    await expect.poll(() => unread(desktop.page, 'Tracker'), { timeout: 10_000 }).toBe(true);
    // Tracker sleeps: the Host keeps no bot warm and its Controller starts again, so Tracker's runtime is closed and its Host no longer lists it as open.
    const base = stack.origin + ((await (await desktop.context.request.get(stack.origin + '/auth/status')).json()) as { basePath: string }).basePath;
    expect((await desktop.context.request.put(`${base}v1/remote/hosts/${stack.hostId}/warm`, { headers: { origin: stack.origin }, data: { limit: 0 } })).ok()).toBe(true);
    await stack.stopController();
    // Its next open takes 8 s, as a cold native resume does: whatever opens it, the chat is dormant meanwhile.
    stack.provider.slowResume(8_000);
    await stack.startController();
    await expect.poll(() => dot(desktop.page, 'Tracker'), { timeout: 15_000 }).toBe('dormant');

    // A second phone that never saw Tracker lists the dormant chat with its last message and time, unread, as its history has it.
    laterContext = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const later = await openPageIn(laterContext, stack.origin + '/?mode=bot', { viewport: { width: 390, height: 844 }, mobile: true });
    await expect.poll(() => row(later.page, 'Tracker').innerText(), { timeout: 3_000 }).toContain(REPLY);
    expect(await dot(later.page, 'Tracker')).toBe('dormant');
    expect(await row(later.page, 'Tracker').locator('.lab-bot-time').count()).toBe(1);
    expect(await unread(later.page, 'Tracker')).toBe(true);
    // Opened there while it sleeps, Tracker is read on every device.
    await row(later.page, 'Tracker').click();
    await showsText(later.page, REPLY);
    await expect.poll(() => unread(desktop.page, 'Tracker'), { timeout: 10_000 }).toBe(false);
    await expect.poll(() => unread(phone.page, 'Tracker'), { timeout: 10_000 }).toBe(false);
    await later.page.locator('.lab-bot-back').first().click();
    await row(later.page, 'Chief').waitFor();

    stack.provider.slowResume(0);
    // The owner's own message from the command line wakes Tracker: no device marks it unread while it works, until its reply.
    expect((await stack.sessionCommand(['send', TRACKER, 'Check the build.'])).code).toBe(0);
    const ownSend: string[] = [];
    const sent = Date.now();
    while (Date.now() - sent < 2_800) {
      for (const [name, page] of [['later', later.page], ['desktop', desktop.page], ['phone', phone.page]] as const) if (await unread(page, 'Tracker')) ownSend.push(`${name} at ${Date.now() - sent} ms`);
      await later.page.waitForTimeout(100);
    }
    expect(ownSend).toEqual([]);
    await expect.poll(() => unread(later.page, 'Tracker'), { timeout: 15_000 }).toBe(true);
  } finally { await laterContext?.close(); await phoneContext.close(); await desktop.context.close(); }
}, 60_000);

it('E47c: a browser tab\'s title starts with the number of unread chats, and drops it once the chat is read', async () => {
  const desktop = await openPage(browser, stack.origin + '/?mode=bot', { viewport: { width: 1280, height: 800 } });
  await team(stack, desktop.context);
  try {
    const title = () => desktop.page.title();
    // What earlier flows left unread is read first: Tracker, then Chief.
    await row(desktop.page, 'Tracker').click();
    await showsText(desktop.page, 'Tracker is ready.');
    await row(desktop.page, 'Chief').click();
    await showsText(desktop.page, 'Chief is ready.');
    await expect.poll(title, { timeout: 10_000 }).toBe('Chief · Orchard');
    // Tracker replies while the tab shows Chief: one unread chat, before the name.
    expect((await stack.sessionCommand(['send', `${stack.hostId}/${stack.provider.providerId}/tracker`, 'Check the build.'])).code).toBe(0);
    await expect.poll(() => unread(desktop.page, 'Tracker'), { timeout: 20_000 }).toBe(true);
    await expect.poll(title, { timeout: 10_000 }).toBe('(1) Chief · Orchard');
    // A reply in the chat on screen is read at once: the count stays.
    expect((await stack.sessionCommand(['send', CHIEF(), 'Write the notes.'])).code).toBe(0);
    await showsText(desktop.page, 'Notes written.');
    await desktop.page.waitForTimeout(1_000);
    expect(await title()).toBe('(1) Chief · Orchard');
    // Opening Tracker reads it: nothing is unread, and the title is the name alone.
    await row(desktop.page, 'Tracker').click();
    await showsText(desktop.page, REPLY);
    await expect.poll(title, { timeout: 10_000 }).toBe('Tracker · Orchard');
    await expect.poll(() => unread(desktop.page, 'Tracker'), { timeout: 10_000 }).toBe(false);
  } finally { await desktop.context.close(); }
});

/** The text of the first message below the conversation's "New messages" divider on screen, or undefined without one. */
const belowDivider = (page: Page) => page.evaluate(() => {
  const divider = [...document.querySelectorAll<HTMLElement>('.lab-bot-conversation [data-unread-divider]')].find(node => node.offsetParent !== null);
  if (!divider) return undefined;
  const scope = divider.closest('.lab-bot-conversation')!;
  return [...scope.querySelectorAll('.agent-timeline-entry')].find(row => divider.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING)?.textContent?.trim();
});

it('E47d: a chat read earlier on this device and left mounted opens at a "New messages" divider before the reply that came since, on a desktop and on a phone', async () => {
  const desktop = await openPage(browser, stack.origin + '/?mode=bot', { viewport: { width: 1280, height: 800 } });
  await team(stack, desktop.context);
  const phoneContext = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const phone = await openPageIn(phoneContext, stack.origin + '/?mode=bot', { viewport: { width: 390, height: 844 }, mobile: true });
    // Both devices read Chief and move on: the desktop to Tracker, the phone back to its list. Each keeps Chief's conversation mounted.
    await row(desktop.page, 'Chief').click();
    await showsText(desktop.page, 'Chief is ready.');
    await row(desktop.page, 'Tracker').click();
    await expect.poll(() => desktop.page.title(), { timeout: 10_000 }).toContain('Tracker · Orchard');
    await row(phone.page, 'Chief').click();
    await showsText(phone.page, 'Chief is ready.');
    await phone.page.locator('.lab-bot-back').first().click();
    await row(phone.page, 'Tracker').waitFor();
    await expect.poll(() => unread(desktop.page, 'Chief'), { timeout: 10_000 }).toBe(false);

    // The owner asks Chief from the command line; the reply is unread on both devices.
    expect((await stack.sessionCommand(['send', CHIEF(), 'Check the build.'])).code).toBe(0);
    await expect.poll(() => unread(desktop.page, 'Chief'), { timeout: 20_000 }).toBe(true);
    await expect.poll(() => unread(phone.page, 'Chief'), { timeout: 10_000 }).toBe(true);
    // The desktop comes back to Chief: the divider stands before the reply, below the owner's own message.
    await row(desktop.page, 'Chief').click();
    await expect.poll(() => belowDivider(desktop.page), { timeout: 10_000 }).toContain(REPLY);
    expect(await desktop.page.locator('.lab-bot-conversation [data-unread-divider]:visible').count()).toBe(1);
    await row(desktop.page, 'Tracker').click();
    await expect.poll(() => desktop.page.title(), { timeout: 10_000 }).toContain('Tracker · Orchard');
    await expect.poll(() => unread(phone.page, 'Chief'), { timeout: 10_000 }).toBe(false);

    // Again, and the phone comes back to Chief: the divider stands before the new reply.
    expect((await stack.sessionCommand(['send', CHIEF(), 'Write the notes.'])).code).toBe(0);
    await expect.poll(() => unread(phone.page, 'Chief'), { timeout: 20_000 }).toBe(true);
    await row(phone.page, 'Chief').click();
    await expect.poll(() => belowDivider(phone.page), { timeout: 10_000 }).toContain('Notes written.');
    expect(await phone.page.locator('.lab-bot-conversation [data-unread-divider]:visible').count()).toBe(1);
  } finally { await phoneContext.close(); await desktop.context.close(); }
}, 60_000);

/** Where the conversation on screen stands: its distance from the latest, the "Back to latest" pill, and whether a message is wholly on screen. */
const standing = (page: Page, text: string) => page.evaluate(text => {
  const timeline = [...document.querySelectorAll<HTMLElement>('.lab-bot-conversation [data-testid="timeline"]')].find(node => node.offsetParent !== null)!;
  const bounds = timeline.getBoundingClientRect();
  const pill = [...document.querySelectorAll<HTMLElement>('.lab-bot-conversation .lab-back-to-latest')].find(node => node.offsetParent !== null);
  const found = [...timeline.querySelectorAll<HTMLElement>('p, div')].filter(node => node.textContent?.trim() === text).at(-1)?.getBoundingClientRect();
  return { fromLatest: Math.round(-timeline.scrollTop), pill: pill ? pill.innerText.replace(/\s+/g, ' ').trim() : null,
    shown: !!found && found.height > 0 && found.top >= bounds.top && found.bottom <= bounds.bottom + 1 };
}, text);

it('E47e: sent from a chat opened at its "New messages" divider, your message shows at the latest and "Back to latest" never counts it, on a desktop and on a phone', async () => {
  const desktop = await openPage(browser, stack.origin + '/?mode=bot', { viewport: { width: 1280, height: 800 } });
  await team(stack, desktop.context);
  const phoneContext = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const phone = await openPageIn(phoneContext, stack.origin + '/?mode=bot', { viewport: { width: 390, height: 844 }, mobile: true });
    await row(phone.page, 'Chief').waitFor();
    await row(desktop.page, 'Tracker').click();
    await expect.poll(() => desktop.page.title(), { timeout: 10_000 }).toContain('Tracker · Orchard');
    for (const [device, page, own] of [['desktop', desktop.page, 'Thanks, ship it.'], ['phone', phone.page, 'Thanks, tag it.']] as const) {
      // Chief writes a report longer than the screen while no device shows it: unread.
      expect((await stack.sessionCommand(['send', CHIEF(), 'Write the report.'])).code).toBe(0);
      await expect.poll(() => unread(page, 'Chief'), { timeout: 20_000 }).toBe(true);
      // Opened, Chief lands on the divider with the report below it and "Back to latest" offered.
      await row(page, 'Chief').click();
      await expect.poll(() => belowDivider(page), { timeout: 10_000 }).toContain('Section 1:');
      await expect.poll(async () => (await standing(page, own)).pill, { timeout: 10_000 }).not.toBeNull();
      // The owner answers from there: their message shows at the latest, with no pill and nothing counted.
      await page.locator('.lab-bot-conversation [data-testid="prompt-input"]:visible').first().click();
      await page.keyboard.type(own);
      await page.locator('.lab-bot-conversation [data-testid="prompt-submit"]:visible').first().click();
      await expect.poll(() => standing(page, own), { timeout: 5_000 }).toMatchObject({ shown: true, pill: null });
      expect((await standing(page, own)).fromLatest, device).toBeLessThanOrEqual(64);
      // Chief's answer to it follows at the latest too.
      await expect.poll(() => stack.provider.session('chief')?.sent.some(text => text.includes(own)) ?? false, { timeout: 10_000 }).toBe(true);
      await page.waitForTimeout(1_000);
      expect(await standing(page, own), device).toMatchObject({ pill: null });
      // Each device leaves Chief before the next report.
      if (device === 'desktop') await row(page, 'Tracker').click();
    }
  } finally { await phoneContext.close(); await desktop.context.close(); }
}, 60_000);

/** The top of the first row on screen in the conversation that shows `text`, from the top of its timeline. */
const visibleRowTop = (page: Page, text: string) => page.evaluate(text => {
  const timeline = [...document.querySelectorAll<HTMLElement>('.lab-bot-conversation [data-testid="timeline"]')].find(node => node.offsetParent !== null)!;
  const entry = [...timeline.querySelectorAll<HTMLElement>('.agent-timeline-entry')].find(node => (node.textContent ?? '').includes(text));
  return entry ? Math.round(entry.getBoundingClientRect().top - timeline.getBoundingClientRect().top) : undefined;
}, text);

it('E47f: your message sent from the phone moves nothing on the desktop, where you read further back, and "Back to latest" counts only the reply', async () => {
  const desktop = await openPage(browser, stack.origin + '/?mode=bot', { viewport: { width: 1280, height: 800 } });
  await team(stack, desktop.context);
  const phoneContext = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const phone = await openPageIn(phoneContext, stack.origin + '/?mode=bot', { viewport: { width: 390, height: 844 }, mobile: true });
    // Chief writes a report while both devices show it; the desktop reads back up into it.
    await row(desktop.page, 'Chief').click();
    await row(phone.page, 'Chief').click();
    expect((await stack.sessionCommand(['send', CHIEF(), 'Write the summary.'])).code).toBe(0);
    await holdsText(desktop.page, 'Part 40:');
    await holdsText(phone.page, 'Part 40:');
    const timeline = desktop.page.locator('.lab-bot-conversation [data-testid="timeline"]:visible').first();
    await timeline.hover();
    await expect.poll(async () => {
      const top = await visibleRowTop(desktop.page, 'Part 20:');
      if (top === undefined || top < 100) await desktop.page.mouse.wheel(0, -400);
      return top !== undefined && top >= 100 && top <= 500;
    }, { timeout: 15_000, interval: 300 }).toBe(true);
    await desktop.page.waitForTimeout(500);
    const before = (await visibleRowTop(desktop.page, 'Part 20:'))!;
    await expect.poll(async () => (await standing(desktop.page, 'x')).pill, { timeout: 5_000 }).toBe('Back to latest ↓');
    // The owner answers from the phone; Chief replies.
    const own = 'Thanks from the phone.';
    await phone.page.locator('.lab-bot-conversation [data-testid="prompt-input"]:visible').first().click();
    await phone.page.keyboard.type(own);
    await phone.page.locator('.lab-bot-conversation [data-testid="prompt-submit"]:visible').first().click();
    await holdsText(desktop.page, `Echo: ${own}`);
    // The desktop reader kept their line, and the pill counts Chief's reply, not the owner's message.
    expect(Math.abs((await visibleRowTop(desktop.page, 'Part 20:'))! - before)).toBeLessThanOrEqual(2);
    await expect.poll(async () => (await standing(desktop.page, 'x')).pill, { timeout: 5_000 }).toBe('Back to latest ↓ 1');
  } finally { await phoneContext.close(); await desktop.context.close(); }
}, 60_000);
