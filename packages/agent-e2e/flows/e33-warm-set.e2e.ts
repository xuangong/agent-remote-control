// E33, the Host side kept ready ahead of the person. Two bots are opened once, so the Relay knows them. The Controller restarts with a slow native resume: it resumes the bots
// itself, without a page, and the page that opens one later finds it resident (no second resume, no wait). Then warming is turned off and the Controller restarts again: the page
// that opens a bot reads its history from the Relay's journal at once, sees the bot Online (its presence, never a runtime state: the open wakes it) while the native resume runs, types, and the
// message is delivered when the runtime is ready.
// Timings are printed (`E33 timings`). Desktop viewport; `E2E_BROWSER=webkit` runs it in WebKit.
import type { Browser } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { team } from './bot-team.js';
import { launchBrowser, openPage, openPageIn } from './browser.js';
import { send, showsText } from './page.js';

const RESUME_MS = 4_000;
let stack: Stack; let browser: Browser;
beforeAll(async () => {
  stack = await startStack({ teams: true, sessions: {
    chief: { title: 'Chief', history: [{ role: 'user', text: 'Plan the release.' }, { role: 'assistant', text: 'Chief is ready.' }] },
    tracker: { title: 'Tracker', history: [{ role: 'user', text: 'Track the build.' }, { role: 'assistant', text: 'Tracker is ready.' }] },
  } });
  browser = await launchBrowser();
});
afterAll(async () => { await browser?.close(); await stack?.close(); });

const sleep = (ms: number) => new Promise<void>(done => setTimeout(done, ms));
const timings: Record<string, number> = {};

async function restartController() {
  await stack.stopController();
  await stack.startController();
}

describe('E33 the Host side is kept ready', () => {
  it('E33: after a Controller restart the bots are resumed without a page, and the page open that follows is warm', async () => {
    const { context, page } = await openPage(browser, stack.sessionUrl('chief'), { viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
    await team(stack, context);
    await page.goto(stack.origin + '/?mode=bot', { waitUntil: 'domcontentloaded' });
    for (const name of ['Chief', 'Tracker']) {
      await page.locator('.lab-bot-row:visible', { hasText: name }).first().click();
      await showsText(page, `${name} is ready.`);
    }
    // The Relay keeps what the page read, then no page shows either bot.
    await sleep(2500);
    await page.close();
    const before = { chief: stack.provider.opens('chief'), tracker: stack.provider.opens('tracker') };
    stack.provider.slowResume(RESUME_MS);
    const restarted = Date.now();
    await restartController();
    // Nobody opens anything: the Controller resumes the bots itself, both together (the concurrency cap is 2).
    await expect.poll(() => stack.provider.opens('chief') > before.chief && stack.provider.opens('tracker') > before.tracker, { timeout: 30_000 }).toBe(true);
    timings.resumeStartedAfterRestartMs = Date.now() - restarted;
    await expect.poll(() => !!stack.provider.session('chief') && !!stack.provider.session('tracker'), { timeout: 30_000 }).toBe(true);
    // The native resume takes RESUME_MS; the bots are resident once it ends, with nobody having asked.
    await sleep(RESUME_MS + 500);
    timings.residentAfterRestartMs = Date.now() - restarted;
    const opens = { chief: stack.provider.opens('chief'), tracker: stack.provider.opens('tracker') };
    // The page opens Chief: history at once, the runtime already there, no second resume.
    const { page: opened } = await openPageIn(context, stack.origin + '/?mode=bot', { viewport: { width: 1280, height: 800 } });
    const began = Date.now();
    await opened.locator('.lab-bot-row:visible', { hasText: 'Chief' }).first().click();
    await showsText(opened, 'Chief is ready.');
    const sentence = opened.locator('.lab-bot-conversation .lab-assistant-sentence');
    await expect.poll(async () => (await sentence.textContent()) ?? '').not.toMatch(/Syncing|Preparing/);
    timings.warmOpenToHistoryMs = Date.now() - began;
    expect(stack.provider.opens('chief')).toBe(opens.chief);
    expect(timings.warmOpenToHistoryMs).toBeLessThan(RESUME_MS);
    await context.close();
  }, 180_000);

  it('E33: with warming off a cold open shows history before the resume ends, and delivers a message typed meanwhile', async () => {
    const { context, page: first } = await openPage(browser, stack.sessionUrl('chief'), { viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
    await team(stack, context);
    const status = await (await context.request.get(stack.origin + '/auth/status')).json() as { basePath: string };
    const turnedOff = await context.request.put(`${stack.origin}${status.basePath}v1/remote/hosts/${stack.hostId}/warm`, { headers: { origin: stack.origin }, data: { limit: 0 } });
    expect(turnedOff.ok()).toBe(true);
    await first.close();
    stack.provider.slowResume(0);
    await restartController();
    stack.provider.slowResume(RESUME_MS);
    await sleep(1500);
    // Off means off: the Controller resumed nothing on its own.
    const opensBefore = stack.provider.opens('chief');
    const away = stack.provider.session('chief');
    // Every word the bot's header says, from the first frame: the header speaks of the bot's presence, never of its runtime starting.
    await context.addInitScript(() => {
      const said: string[] = [];
      const look = () => { const words = document.querySelector('.lab-bot-conversation .lab-assistant-sentence')?.textContent?.trim(); if (words && said.at(-1) !== words) said.push(words); };
      new MutationObserver(look).observe(document, { subtree: true, childList: true, characterData: true });
      (window as unknown as { headerSaid: string[] }).headerSaid = said;
    });
    const { page } = await openPageIn(context, stack.origin + '/?mode=bot', { viewport: { width: 1280, height: 800 } });
    const began = Date.now();
    await page.locator('.lab-bot-row:visible', { hasText: 'Chief' }).first().click();
    await showsText(page, 'Chief is ready.');
    timings.coldOpenToHistoryMs = Date.now() - began;
    const sentence = page.locator('.lab-bot-conversation .lab-assistant-sentence');
    // While the native resume runs, the open is waking the bot: its header says Online from its presence, never Dormant (bot-presence P20).
    await expect.poll(async () => [await sentence.textContent(), await sentence.getAttribute('data-presence')], { timeout: 10_000 }).toEqual(['Online', 'online']);
    expect(stack.provider.session('chief')).toBe(away);
    // The native resume is still running; the page is usable now.
    expect(timings.coldOpenToHistoryMs).toBeLessThan(RESUME_MS);
    await page.locator('.lab-bot-conversation [data-testid="prompt-input"]').first().click();
    await page.keyboard.type('Typed while preparing');
    await page.locator('.lab-bot-conversation [data-testid="prompt-submit"]').first().click();
    await expect.poll(() => stack.provider.opens('chief')).toBeGreaterThan(opensBefore);
    expect(stack.provider.session('chief')?.sent ?? []).not.toContain('Typed while preparing');
    await showsText(page, 'Echo: Typed while preparing', RESUME_MS + 25_000);
    timings.coldMessageDeliveredMs = Date.now() - began;
    expect(timings.coldMessageDeliveredMs).toBeGreaterThanOrEqual(RESUME_MS - 500);
    await expect.poll(async () => (await sentence.textContent()) ?? '').not.toMatch(/Syncing|Preparing|Dormant/);
    expect(await sentence.getAttribute('data-presence')).not.toBeNull();
    const said = await page.evaluate(() => (window as unknown as { headerSaid: string[] }).headerSaid);
    expect(said.filter(words => /Preparing|正在准备/.test(words))).toEqual([]);
    process.stderr.write(`E33 timings ${JSON.stringify({ browser: process.env.E2E_BROWSER ?? 'chromium', ...timings, said, resumeMs: RESUME_MS })}\n`);
    await context.close();
  }, 180_000);
});
