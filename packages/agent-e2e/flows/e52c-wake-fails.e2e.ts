// E52c, a message sent into a wake that fails, or hangs past the open's deadline (client-presentation.md C8). The owner lets Chief sleep and
// sends; the open the message asks for fails at once, or hangs past the resume deadline the adapter declares (short here, so the flow
// does not wait the real 30 s twice) and only ends later. The bubble shows at once, stays, says Not sent with Retry, and nothing reaches
// the runtime; a retry delivers it once and it is answered once, also after the hung wake has ended. Desktop viewport; `E2E_BROWSER=webkit`
// runs it in WebKit.
import type { Browser } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { team } from './bot-team.js';
import { launchBrowser, openPage } from './browser.js';
import { holdsText, showsText } from './page.js';
import { SEND_AT_RELEASE_SESSIONS, chiefId, ownBubbles, presenceOf, release, replies, sendAndTime, settled } from './send-at-release.js';

/** The resume deadline the scripted adapter declares, and a wake that hangs past it. */
const RESUME_DEADLINE_MS = 1_500;
const HUNG_WAKE_MS = 4_000;
let stack: Stack; let browser: Browser;
beforeAll(async () => {
  stack = await startStack({ teams: true, nativeTimeline: true, watcherLimits: { pollMs: 150, listMs: 150 }, resumeDeadlineMs: RESUME_DEADLINE_MS, sessions: SEND_AT_RELEASE_SESSIONS });
  browser = await launchBrowser();
});
afterAll(async () => { await browser?.close(); await stack?.close(); });

describe('E52c send into a wake that fails', () => {
  it.each([['fails', 'fail'], ['hangs', 'hang']] as const)('E52c: a message sent into a wake that %s shows at once, ends visibly Not sent with Retry, and a retry delivers it once', async (how, fault) => {
    const { context, page } = await openPage(browser, stack.origin + '/?mode=bot', { viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
    await team(stack, context);
    const chief = await chiefId(stack, context);
    await page.goto(stack.origin + '/?mode=bot', { waitUntil: 'domcontentloaded' });
    await page.locator('.lab-bot-row:visible', { hasText: 'Chief' }).first().click();
    await holdsText(page, 'Chief is ready.');
    const warmup = `Warm up c ${fault}.`;
    expect((await sendAndTime(page, warmup, `Echo: ${warmup}`)).replyMs, 'the warm-up was answered').toBeGreaterThan(0);
    await expect.poll(() => presenceOf(stack, context, chief), { timeout: 10_000 }).toBe('online');
    await release(stack, context, chief);
    await expect.poll(() => presenceOf(stack, context, chief), { timeout: 10_000 }).not.toBe('online');
    const text = `Sent into a wake that ${how}.`;
    const row = page.locator('.lab-bot-conversation .agent-outgoing-message', { hasText: text });
    const retry = row.getByRole('button', { name: 'Retry message' });
    // The wake the message asks for fails at once, or hangs past the open's deadline and only ends later.
    const releasedBefore = stack.provider.releases('chief'), opensBefore = stack.provider.opens('chief');
    if (fault === 'fail') stack.provider.failOpens('chief', 'native_unresponsive'); else stack.provider.slowResume(HUNG_WAKE_MS);
    try {
      const input = page.locator('.lab-bot-conversation [data-testid="prompt-input"]').first();
      await input.focus();
      await page.keyboard.insertText(text);
      await page.keyboard.press('Enter');
      await row.waitFor({ state: 'visible', timeout: 1_000 });
      // Not lost: the owner's bubble stays, says Not sent, and offers Retry.
      await expect.poll(() => row.getAttribute('data-delivery-state'), { timeout: 20_000, interval: 100 }).toBe('failed');
      expect(await row.innerText()).toMatch(/Not sent/);
      expect(await retry.isEnabled(), 'Retry is offered').toBe(true);
      expect(stack.provider.session('chief')?.sent.filter(sent => sent === text) ?? [], 'nothing reached the runtime').toHaveLength(0);
    } finally { stack.provider.failOpens('chief'); stack.provider.slowResume(0); }
    // The opens the hung wake made (the Controller may try again once the first is given up), each a runtime handed over late.
    const hungOpens = stack.provider.opens('chief') - opensBefore;
    await retry.click();
    await showsText(page, `Echo: ${text}`, 30_000);
    await settled(page, text, `Echo: ${text}`);
    // The runtime the retry opened and delivered to.
    const delivering = stack.provider.session('chief');
    if (fault === 'hang') {
      // A hung wake that ends after the retry never delivers the first attempt as well. The counts are read once it has really ended:
      // its resumes returned, and the Controller, which gave each up at the deadline, disposed every runtime they handed over late.
      await stack.provider.resumesEnded();
      expect(hungOpens, 'the hung wake opened the runtime').toBeGreaterThan(0);
      await expect.poll(() => stack.provider.releases('chief'), { timeout: 10_000, interval: 50 }).toBe(releasedBefore + hungOpens);
    }
    expect(delivering?.sent.filter(sent => sent === text), 'delivered once').toHaveLength(1);
    // One native record: the late runtime of a hung wake has a `sent` of its own, so the session's native history is what counts.
    expect(stack.provider.history('chief').filter(entry => entry.role === 'user' && entry.text === text), 'one native record').toHaveLength(1);
    expect(await ownBubbles(page, text), 'one bubble').toBe(1);
    expect(await replies(page, `Echo: ${text}`), 'one reply').toBe(1);
    await context.close();
  }, 60_000);
});
