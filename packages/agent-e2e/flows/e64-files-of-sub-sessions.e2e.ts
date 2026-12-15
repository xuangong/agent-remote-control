// E64, a file a sub-session produced, opened from its result in the bot's chat (item 122, message-links L12): the page is the built
// Workbench with its own service worker in control, in Bot mode. The bot works in a git repository; its sub-session, as the owner's did,
// adds a worktree of that repository beside it (`git worktree add ../astra`) and renders an image there, outside the bot's own working
// directory. The result card in the bot's chat names the image; a tap opens it in the viewer. A file outside every folder of the
// conversation is still refused, a secret beside the image is never served, the viewer says which folders apply and offers no Retry, and the owner's "Allow this folder" opens it.
// Desktop and phone; `E2E_BROWSER=webkit` runs both in WebKit.
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Browser, Locator, Page } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { launchBrowser, openPage, type PageOptions } from './browser.js';
import { hasTools, inputs, team } from './bot-team.js';

const fixtures = resolve(import.meta.dirname, '../../agent-remote-lab/e2e/fixtures');

const variants: Array<[string, PageOptions]> = [
  ['desktop 1280x800', { viewport: { width: 1280, height: 800 } }],
  ['phone 390x844', { viewport: { width: 390, height: 844 }, mobile: true }],
];

describe.each(variants)('E64 at %s', (_name, view) => {
  let browser: Browser; let stack: Stack; let image = ''; let unrelated = ''; let secret = '';
  beforeAll(async () => {
    stack = await startStack({ teams: true, tools: true,
      turns: text => text.includes('Render the smile.') ? [{ reply: `[settings](${secret}) · [reference.jpg](${image}) · [notes](${unrelated})` }] : undefined,
      sessions: { chief: { title: 'Chief', history: [{ role: 'user', text: 'Render the smile study.' }, { role: 'assistant', text: 'Chief is ready.' }] } } });
    // The bot's working directory is a repository; the sub-session's worktree sits beside it, where the bot's own directory does not reach.
    const git = (...args: string[]) => execFileSync('git', ['-C', stack.workspace, '-c', 'user.email=e2e@example.com', '-c', 'user.name=e2e', ...args], { stdio: 'ignore' });
    await writeFile(join(stack.workspace, 'README.md'), 'Smile study\n');
    git('init', '-q'); git('add', '.'); git('commit', '-qm', 'start');
    const astra = join(stack.state, 'astra');
    git('worktree', 'add', '-q', '--detach', astra);
    image = join(astra, 'reference.jpg');
    await copyFile(join(fixtures, 'media-preview.jpg'), image);
    // A placeholder secret beside the image, named at run time: inside the conversation's folders, and still never served.
    secret = join(astra, ['.', 'env'].join(''));
    await writeFile(secret, `placeholder ${Date.now()}`);
    // Short paths: the bot reads the first 300 characters of a sub-session's result, and the card shows what the bot read.
    await mkdir(join(stack.state, 'u'));
    unrelated = join(stack.state, 'u', 'n.txt');
    await writeFile(unrelated, 'Not part of this conversation.\n');
    browser = await launchBrowser();
  });
  afterAll(async () => { await browser?.close(); await stack?.close(); });

  it('E64: an image a sub-session rendered in its own worktree opens from its result in the bot\'s chat; an unrelated file says why it is refused until the owner allows its folder', async () => {
    const phone = !!view.mobile;
    const { context, page } = await openPage(browser, stack.sessionUrl('chief'), view);
    try {
      await team(stack, context);
      await hasTools(stack, 'chief');
      await stack.provider.useTool('chief', 'create_sub_session', { name: 'Astra smile', prompt: 'Render the smile.' });
      await expect.poll(() => inputs(stack, 'chief').map(input => input.kind), { timeout: 30_000 }).toContain('done');

      // The app's own worker installs on the first visit and takes the page from the next start, as on the installed app.
      await page.goto(stack.origin + '/?mode=bot', { waitUntil: 'domcontentloaded' });
      await page.evaluate(async () => { await navigator.serviceWorker.ready; });
      await page.reload({ waitUntil: 'domcontentloaded' });
      expect(await page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
      await page.locator('.lab-bot-row:visible', { hasText: 'Chief' }).first().click();
      const chat = page.locator('.lab-bot-conversation:visible');
      const tap = async (target: Locator) => { if (phone) await target.tap(); else await target.click(); };
      const viewer = page.getByRole('dialog', { name: 'File preview' });
      const close = viewer.getByRole('button', { name: 'Close file preview', exact: true });

      // The result card names the image; a tap opens it, read from the sub-session's worktree.
      const card = chat.locator('article.agent-task-input[data-task-kind="done"]').last();
      await card.waitFor({ timeout: 30_000 });
      await tap(card.getByRole('button', { name: 'reference.jpg', exact: true }));
      await expect.poll(() => shown(page), { timeout: 10_000 }).toMatchObject({ image: true });
      await tap(page.locator('dialog.agent-image-preview[open] .agent-image-preview-close'));
      await expect.poll(() => page.locator('dialog[open]').count()).toBe(0);

      // A place the computer never shares is refused even inside the worktree, with nothing to allow or retry.
      await tap(card.getByRole('button', { name: 'settings', exact: true }));
      await expect.poll(async () => (await shown(page)).said ?? '', { timeout: 10_000 }).toContain('never shares');
      expect(await viewer.locator('[role="alert"] button').count()).toBe(0);
      await tap(close);
      await expect.poll(() => page.locator('dialog[open]').count()).toBe(0);

      // A file in no folder of the conversation is refused, and the viewer names the folders that apply.
      await tap(card.getByRole('button', { name: 'notes', exact: true }));
      await expect.poll(async () => (await shown(page)).said ?? '', { timeout: 10_000 }).toContain('outside the folders of this conversation');
      expect((await shown(page)).said).toContain(join(stack.state, 'astra'));
      // Reading it again would not change that, so the viewer offers no Retry: the owner may allow its folder, and then it opens.
      expect(await viewer.getByRole('button', { name: 'Retry', exact: true }).count()).toBe(0);
      await tap(viewer.getByRole('button', { name: 'Allow this folder', exact: true }));
      await expect.poll(async () => (await viewer.textContent()) ?? '', { timeout: 10_000 }).toContain('Not part of this conversation.');
      await tap(close);
      await expect.poll(() => page.locator('dialog[open]').count()).toBe(0);
    } finally { await context.close(); }
  });
});

/** What the open viewer shows: a loaded picture in the image viewer, or what the file viewer says instead. */
const shown = (page: Page) => page.evaluate(() => {
  const viewer = document.querySelector('dialog.agent-file-preview[open]');
  const picture = document.querySelector<HTMLImageElement>('dialog.agent-image-preview[open] img');
  return { image: !!picture && picture.complete && picture.naturalWidth > 0,
    said: viewer?.querySelector('[role="alert"], .agent-file-message')?.textContent?.replace(/\s+/g, ' ').trim() ?? null };
});
