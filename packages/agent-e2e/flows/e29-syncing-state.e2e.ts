// E29, a conversation opened from the device's copy while newer turns wait on the Relay. One page sends turns; the other device reopens the
// conversation with its stored rows and the Relay's first page held back: the header says Syncing, the stored turns are on screen, the composer is
// usable; when the page arrives the newer turns show and the header says its state again. Desktop and a phone viewport; `E2E_BROWSER=webkit` runs both in WebKit.
import type { Browser } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { team } from './bot-team.js';
import { launchBrowser, openPage, openPageIn, type PageOptions } from './browser.js';
import { send, showsText } from './page.js';

let stack: Stack; let browser: Browser;
beforeAll(async () => {
  stack = await startStack({ teams: true, sessions: {
    chief: { title: 'Chief', history: [{ role: 'user', text: 'Plan the release.' }, { role: 'assistant', text: 'Chief is ready.' }] },
    tracker: { title: 'Tracker', history: [{ role: 'user', text: 'Track the build.' }, { role: 'assistant', text: 'Tracker is ready.' }] },
  } });
  browser = await launchBrowser();
});
afterAll(async () => { await browser?.close(); await stack?.close(); });

const variants: Array<[string, PageOptions]> = [
  ['desktop 1280x800', { viewport: { width: 1280, height: 800 } }],
  ['phone 390x844', { viewport: { width: 390, height: 844 }, mobile: true }],
];

describe.each(variants)('E29 at %s', (_name, view) => {
  // Each variant sends a turn of its own, so the stored copy of one never holds the other's.
  const news = `Sent from the other page at ${_name}`;
  it('E29: a conversation opened from the device copy says Syncing until the Relay catches it up with turns another page sent', async () => {
    // This device has read Chief once, so its conversation is stored.
    const { context, page: first } = await openPage(browser, stack.sessionUrl('chief'), { ...view, serviceWorkers: 'block' });
    await team(stack, context);
    await first.goto(stack.origin + '/?mode=bot', { waitUntil: 'domcontentloaded' });
    await first.locator('.lab-bot-row:visible', { hasText: 'Chief' }).first().click();
    await showsText(first, 'Chief is ready.');
    await first.evaluate(() => new Promise<void>(done => setTimeout(done, 2500)));
    await first.close();
    // Another page sends turns the device has not read.
    const other = await openPage(browser, stack.sessionUrl('chief'));
    await showsText(other.page, 'Chief is ready.');
    await send(other.page, news);
    await showsText(other.page, `Echo: ${news}`);
    await other.context.close();
    // The device reopens with the Relay's first page held back.
    const { page, sockets } = await openPageIn(context, stack.origin + '/?mode=bot', { ...view, hold: true });
    const conversation = page.locator('.lab-bot-conversation');
    const shows = async (text: string) => (await conversation.locator('[data-entry-key]', { hasText: text }).count()) > 0;
    // Open Chief from the list (a phone shows the list first).
    await page.locator('.lab-bot-row:visible').first().waitFor();
    await expect.poll(async () => { if (!await shows('Chief is ready.')) await page.locator('.lab-bot-row:visible').first().click({ timeout: 1500 }).catch(() => undefined); return shows('Chief is ready.'); }, { timeout: 20_000, intervals: [1500] }).toBe(true);
    const sentence = conversation.locator('.lab-assistant-sentence');
    await expect.poll(() => sentence.textContent()).toBe('Syncing…');
    expect(await shows(`Echo: ${news}`)).toBe(false);
    // The composer stays usable.
    const input = page.locator('.lab-bot-conversation [data-testid="prompt-input"]').first();
    await input.click(); await page.keyboard.type('Typed while syncing');
    await expect.poll(() => input.evaluate(n => n.textContent || (n as HTMLTextAreaElement).value)).toBe('Typed while syncing');
    await sockets.release();
    await expect.poll(() => shows(`Echo: ${news}`), { timeout: 20_000 }).toBe(true);
    await expect.poll(() => sentence.textContent()).not.toBe('Syncing…');
    await context.close();
  }, 120_000);
});
