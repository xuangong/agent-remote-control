// E34, a message sent at the very start of an open. The page opens a bot and sends the moment its composer exists, before the page has taken control of the session: the message waits
// for control (bounded) and is delivered once, instead of failing with "not sent". Run with a cold session (slow resume) and a warm one, on a desktop viewport.
import type { Browser } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { team } from './bot-team.js';
import { launchBrowser, openPage, openPageIn } from './browser.js';
import { showsText } from './page.js';

let stack: Stack; let browser: Browser;
beforeAll(async () => {
  stack = await startStack({ teams: true, sessions: {
    chief: { title: 'Chief', history: [{ role: 'user', text: 'Plan the release.' }, { role: 'assistant', text: 'Chief is ready.' }] },
    tracker: { title: 'Tracker', history: [{ role: 'user', text: 'Track the build.' }, { role: 'assistant', text: 'Tracker is ready.' }] },
  } });
  browser = await launchBrowser();
});
afterAll(async () => { await browser?.close(); await stack?.close(); });

describe.each([['warm', 0], ['cold', 2_000]] as const)('E34 early send, %s runtime', (_name, resumeMs) => {
  it('E34: a message sent before the page has control is delivered once and is not refused', async () => {
    const { context, page: first } = await openPage(browser, stack.sessionUrl('chief'), { viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
    await team(stack, context);
    await first.goto(stack.origin + '/?mode=bot', { waitUntil: 'domcontentloaded' });
    await first.locator('.lab-bot-row:visible', { hasText: 'Chief' }).first().click();
    await showsText(first, 'Chief is ready.');
    await first.evaluate(() => new Promise<void>(done => setTimeout(done, 2500)));
    await first.close();
    stack.provider.slowResume(resumeMs);
    const { page } = await openPageIn(context, stack.origin + '/?mode=bot', { viewport: { width: 1280, height: 800 } });
    const text = `Early ${_name} message`;
    await page.locator('.lab-bot-row:visible', { hasText: 'Chief' }).first().click();
    const input = page.locator('.lab-bot-conversation [data-testid="prompt-input"]').first();
    // As early as the composer exists: no wait for a settled page, no wait for an enabled button.
    await input.waitFor({ state: 'attached' });
    await input.focus();
    await page.keyboard.insertText(text);
    await page.keyboard.press('Enter');
    await showsText(page, `Echo: ${text}`, 30_000);
    expect(await page.evaluate(() => document.body.innerText)).not.toMatch(/Not sent|没发出去|Retry|重试/);
    expect((stack.provider.session('chief')?.sent ?? []).filter(sent => sent === text)).toHaveLength(1);
    stack.provider.slowResume(0);
    await context.close();
  }, 120_000);
});
