// E66, a file read never waits for the session's runtime (item 125, IM audit N25, message-links L16): the page is the built Workbench
// with its own service worker in control, in Bot mode. Chief's runtime has been let go (warming off, the Controller restarted) and its
// next resume takes 8 s, as a cold Claude resume can. The chat opens from the Relay at once; the page tapped right away opens the file
// Chief wrote while the resume still runs, in well under a second, and so does a picture beside it. Desktop and phone;
// `E2E_BROWSER=webkit` runs both in WebKit.
import { copyFile, mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { launchBrowser, openPage, openPageIn, type PageOptions } from './browser.js';
import { team } from './bot-team.js';
import { botRow, showsText } from './page.js';

const fixtures = resolve(import.meta.dirname, '../../agent-remote-lab/e2e/fixtures');
const RESUME_MS = 8_000;
/** A read the page makes beside the resume: well under a second from the tap to the file on screen. */
const READ_BUDGET_MS = 1_000;

const variants: Array<[string, PageOptions]> = [
  ['desktop 1280x800', { viewport: { width: 1280, height: 800 } }],
  ['phone 390x844', { viewport: { width: 390, height: 844 }, mobile: true }],
];

describe.each(variants)('E66 at %s', (_name, view) => {
  let browser: Browser; let stack: Stack;
  beforeAll(async () => {
    const workspace = await realpath(await mkdtemp(join(tmpdir(), 'arc-e2e-early-read-')));
    await mkdir(join(workspace, 'neck'));
    await writeFile(join(workspace, 'neck', 'notes.md'), '# Neck study\n\nThe render is done.\n');
    await copyFile(join(fixtures, 'media-preview.jpg'), join(workspace, 'neck', 'render.jpg'));
    stack = await startStack({ teams: true, cwd: workspace, sessions: {
      chief: { title: 'Chief', history: [{ role: 'user', text: 'Write up the neck study.' },
        { role: 'assistant', text: `Chief is ready: [notes.md](file://${join(workspace, 'neck', 'notes.md')}) · [render.jpg](${join(workspace, 'neck', 'render.jpg')})` }] },
    } });
    browser = await launchBrowser();
  });
  afterAll(async () => { await browser?.close(); await stack?.close(); });

  /** Chief's runtime is let go and stays so: no warm set, a Controller that starts again, and a slow resume for the next open. */
  async function letRuntimeGo(context: BrowserContext): Promise<void> {
    const status = await (await context.request.get(stack.origin + '/auth/status')).json() as { basePath: string };
    const off = await context.request.put(`${stack.origin}${status.basePath}v1/remote/hosts/${stack.hostId}/warm`, { headers: { origin: stack.origin }, data: { limit: 0 } });
    expect(off.ok()).toBe(true);
    await stack.stopController();
    await stack.startController();
    stack.provider.slowResume(RESUME_MS);
  }

  it('E66: a file tapped while the session\'s runtime resumes opens in well under a second, a picture too', async () => {
    const phone = !!view.mobile;
    const { context, page: first } = await openPage(browser, stack.sessionUrl('chief'), view);
    try {
      await team(stack, context);
      // The app's own worker installs on the first visit and takes the page from the next start; this device reads Chief once.
      await first.goto(stack.origin + '/?mode=bot', { waitUntil: 'domcontentloaded' });
      await first.evaluate(async () => { await navigator.serviceWorker.ready; });
      await first.reload({ waitUntil: 'domcontentloaded' });
      await botRow(first, 'Chief').first().click();
      await showsText(first, 'Chief is ready');
      await first.waitForTimeout(2_500);
      await first.close();
      await letRuntimeGo(context);
      await new Promise(done => setTimeout(done, 1_500));
      const away = stack.provider.session('chief');
      const resumed = () => stack.provider.session('chief') !== away;

      const { page } = await openPageIn(context, stack.origin + '/?mode=bot', view);
      expect(await page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
      await botRow(page, 'Chief').first().click();
      const chat = page.locator('.lab-bot-conversation:visible');
      const link = (name: string) => chat.getByRole('button', { name, exact: true }).last();
      await link('notes.md').waitFor({ timeout: 5_000 });
      const tap = async (name: string) => { if (phone) await link(name).tap(); else await link(name).click(); };

      const notesAt = Date.now();
      // Count the phone slide in the read budget. Let it finish on the next frame before Playwright
      // checks the moving link, so its actionability retries cannot add a 500 ms pause after the slide.
      if (phone) await page.waitForFunction(() => !document.querySelector('.lab-bot-workspace[data-navigation="push"]'), undefined, { timeout: READ_BUDGET_MS });
      await tap('notes.md');
      await expect.poll(() => shown(page), { timeout: 5_000, interval: 50 }).toContain('The render is done.');
      const notesMs = Date.now() - notesAt;
      // The resume was still running: the read did not wait for it.
      expect(resumed()).toBe(false);
      await page.getByRole('button', { name: 'Close file preview', exact: true }).click();
      await expect.poll(() => page.locator('dialog[open]').count()).toBe(0);

      const pictureAt = Date.now();
      await tap('render.jpg');
      await expect.poll(() => picture(page), { timeout: 5_000, interval: 50 }).toBe(true);
      const pictureMs = Date.now() - pictureAt;
      expect(resumed()).toBe(false);
      process.stderr.write(`E66 timings ${JSON.stringify({ browser: process.env.E2E_BROWSER ?? 'chromium', view: _name, notesMs, pictureMs, resumeMs: RESUME_MS })}\n`);
      expect(notesMs).toBeLessThan(READ_BUDGET_MS);
      expect(pictureMs).toBeLessThan(READ_BUDGET_MS);
      // The runtime comes back in its own time and the chat goes on.
      await expect.poll(resumed, { timeout: RESUME_MS + 10_000 }).toBe(true);
    } finally { await context.close(); }
  }, 60_000);
});

/** What the file viewer shows. */
const shown = (page: Page) => page.evaluate(() => document.querySelector('dialog.agent-file-preview[open] .agent-file-body')?.textContent ?? '');
/** Whether the image viewer shows a loaded picture. */
const picture = (page: Page) => page.evaluate(() => {
  const image = document.querySelector<HTMLImageElement>('dialog.agent-image-preview[open] img');
  return !!image && image.complete && image.naturalWidth > 0;
});
