// E65, the files a sub-session produced, shown in its own chat while the chat syncs (item 125, message-links L15): the page is the built
// Workbench with its own service worker in control, in Bot mode. The bot's sub-session works in a worktree beside the bot's repository, as
// the owner's did, and writes `neck/index.html` with a stylesheet and a picture beside it, and a render it embeds in its answer. The chat
// is opened again from the device's copy while the Relay's first page is held back, with the Host online: the inline render never says it
// is unavailable and shows once the page arrives, and the HTML page tapped while the chat syncs opens in the sandboxed file frame with its
// stylesheet and picture. With the Controller stopped, a file not yet read says that the Host, by its name, is offline; never "not cached".
// Desktop and phone; `E2E_BROWSER=webkit` runs both in WebKit.
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Browser, Frame, Locator, Page } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { launchBrowser, openPage, openPageIn, type PageOptions } from './browser.js';
import { hasTools, inputs, team } from './bot-team.js';

const fixtures = resolve(import.meta.dirname, '../../agent-remote-lab/e2e/fixtures');

const variants: Array<[string, PageOptions]> = [
  ['desktop 1280x800', { viewport: { width: 1280, height: 800 } }],
  ['phone 390x844', { viewport: { width: 390, height: 844 }, mobile: true }],
];

describe.each(variants)('E65 at %s', (_name, view) => {
  let browser: Browser; let stack: Stack; let neck = ''; let chatUrl = '';
  beforeAll(async () => {
    stack = await startStack({ teams: true, tools: true,
      turns: text => text.includes('Render the neck.') ? [{ reply: `The neck study is done.\n\n![render](${join(neck, 'render.jpg')})\n\n`
        + `[index.html](file://${join(neck, 'index.html')}) · [notes.html](file://${join(neck, 'notes.html')})` }] : undefined,
      sessions: { chief: { title: 'Chief', history: [{ role: 'user', text: 'Render the neck study.' }, { role: 'assistant', text: 'Chief is ready.' }] } } });
    // The sub-session's worktree sits beside the bot's repository, where the bot's own directory does not reach.
    const git = (...args: string[]) => execFileSync('git', ['-C', stack.workspace, '-c', 'user.email=e2e@example.com', '-c', 'user.name=e2e', ...args], { stdio: 'ignore' });
    await writeFile(join(stack.workspace, 'README.md'), 'Neck study\n');
    git('init', '-q'); git('add', '.'); git('commit', '-qm', 'start');
    const astra = join(stack.state, 'astra');
    git('worktree', 'add', '-q', '--detach', astra);
    neck = join(astra, 'neck');
    await mkdir(neck);
    await copyFile(join(fixtures, 'media-preview.jpg'), join(neck, 'render.jpg'));
    await writeFile(join(neck, 'style.css'), 'h1 { color: rgb(0, 128, 0); }\n');
    await writeFile(join(neck, 'index.html'), '<!doctype html><html><head><link rel="stylesheet" href="style.css"></head>'
      + '<body><h1>Neck study</h1><img id="render" src="render.jpg" alt="render"></body></html>\n');
    await writeFile(join(neck, 'notes.html'), '<!doctype html><p>Notes</p>\n');
    browser = await launchBrowser();
  });
  afterAll(async () => { await browser?.close(); await stack?.close(); });

  it('E65: a sub-session\'s inline render and HTML page show while its chat syncs, with the Host online', async () => {
    const phone = !!view.mobile;
    const { context, page: first } = await openPage(browser, stack.sessionUrl('chief'), view);
    try {
      await team(stack, context);
      await hasTools(stack, 'chief');
      await stack.provider.useTool('chief', 'create_sub_session', { name: 'Astra neck', prompt: 'Render the neck.' });
      await expect.poll(() => inputs(stack, 'chief').map(input => input.kind), { timeout: 30_000 }).toContain('done');
      const worker = stack.provider.known().filter(id => id.includes('-new-')).at(-1)!;
      chatUrl = `${stack.origin}/?mode=bot&host=${stack.hostId}&provider=scripted&session=${encodeURIComponent(worker)}`;

      // The app's own worker installs on the first visit and takes the page from the next start, as on the installed app.
      await first.goto(chatUrl, { waitUntil: 'domcontentloaded' });
      await first.evaluate(async () => { await navigator.serviceWorker.ready; });
      await first.reload({ waitUntil: 'domcontentloaded' });
      // This device reads the sub-session's chat once, so the chat is stored on it.
      await inlineImage(first).locator('[data-image-state="loaded"]').waitFor({ timeout: 20_000 });
      await first.waitForTimeout(2_500);
      await first.close();

      // The chat opens again from the device's copy while the Relay's first page is held back; the Host stays online.
      const { page, sockets } = await openPageIn(context, chatUrl, { ...view, hold: true });
      expect(await page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
      const chat = page.locator('.lab-bot-conversation:visible');
      await expect.poll(async () => (await chat.textContent()) ?? '', { timeout: 20_000 }).toContain('Syncing…');
      await chat.getByText('The neck study is done.').waitFor();
      // While the chat syncs the inline render waits; it never says it is unavailable.
      for (let look = 0; look < 6; look += 1) {
        expect(await failures(page)).toEqual([]);
        await page.waitForTimeout(250);
      }
      // The HTML page tapped now opens once the chat's reads are answered.
      const tap = async (target: Locator) => { if (phone) await target.tap(); else await target.click(); };
      await tap(chat.getByRole('button', { name: 'index.html', exact: true }).last());
      await sockets.release();
      await expect.poll(() => rendered(page), { timeout: 15_000 }).toEqual({ heading: 'Neck study', color: 'rgb(0, 128, 0)', picture: true });
      const viewer = page.getByRole('dialog', { name: 'File preview' });
      await tap(viewer.getByRole('button', { name: 'Close file preview', exact: true }));
      await expect.poll(() => page.locator('dialog[open]').count()).toBe(0);
      await inlineImage(page).locator('[data-image-state="loaded"]').waitFor({ timeout: 10_000 });
      expect(await failures(page)).toEqual([]);

    } finally { await context.close(); }
  });

  it('E65: with its Host unreachable, a file not yet read names the Host and offers Retry; nothing speaks of a cache', async () => {
    const phone = !!view.mobile;
    await stack.stopController();
    const { context, page } = await openPage(browser, chatUrl, view);
    try {
      const chat = page.locator('.lab-bot-conversation:visible');
      const viewer = page.getByRole('dialog', { name: 'File preview' });
      const tap = async (target: Locator) => { if (phone) await target.tap(); else await target.click(); };
      await expect.poll(async () => (await chat.textContent()) ?? '', { timeout: 20_000 }).toContain('offline');
      await tap(chat.getByRole('button', { name: 'notes.html', exact: true }).last());
      const alert = viewer.locator('[role="alert"]');
      await expect.poll(async () => (await alert.textContent().catch(() => '')) ?? '', { timeout: 15_000 }).toContain(`${stack.hostName} is offline`);
      expect(await alert.textContent()).not.toMatch(/cached/i);
      expect(await viewer.getByRole('button', { name: 'Retry', exact: true }).count()).toBe(1);
    } finally { await context.close(); }
  });
});

/** The inline render in the sub-session's answer. */
const inlineImage = (page: Page) => page.locator('.lab-bot-conversation:visible .agent-timeline-entry', { hasText: 'The neck study is done.' }).last();

/** What the chat says about images it could not show. */
const failures = (page: Page) => page.evaluate(() => [...document.querySelectorAll('.lab-bot-conversation .agent-markdown-image[data-image-state="failed"], .lab-bot-conversation .agent-markdown-image-error')]
  .map(node => node.textContent ?? ''));

/** What the file frame shows: its heading, the heading's colour from the stylesheet, and whether the picture loaded; or what the viewer says. */
async function rendered(page: Page): Promise<{ heading?: string; color?: string; picture?: boolean; said?: string }> {
  const said = await page.evaluate(() => document.querySelector('dialog.agent-file-preview[open] [role="alert"]')?.textContent ?? '');
  if (said) return { said };
  const frames: Frame[] = page.frames().filter(frame => frame !== page.mainFrame());
  for (const frame of frames) {
    const shown = await frame.evaluate(() => {
      const heading = document.querySelector('h1'), picture = document.querySelector<HTMLImageElement>('#render');
      return heading ? { heading: heading.textContent ?? '', color: getComputedStyle(heading).color, picture: !!picture && picture.complete && picture.naturalWidth > 0 } : undefined;
    }).catch(() => undefined);
    if (shown) return shown;
  }
  return {};
}
