// E60, a Host video in a bot's chat on the installed app (item 114, message-links L3 and L8): the page is the built Workbench with
// its own service worker in control, as on the second start of the app on an iPhone. A tap on the bot's link opens the viewer over
// the chat it was tapped in, a 100 MB film starts within a few seconds streamed through the worker, an 8 MB clip plays the same way,
// and closing the viewer gives the page back: Back to the chats on a phone, the composer on a desktop.
// Desktop and phone; `E2E_BROWSER=webkit` runs both in WebKit.
import { copyFile, mkdtemp, readFile, realpath, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Browser, Locator, Page } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { launchBrowser, openPage, type PageOptions } from './browser.js';
import { team } from './bot-team.js';
import { composerOf } from './page.js';

const MiB = 1024 * 1024;
const fixtures = resolve(import.meta.dirname, '../../agent-remote-lab/e2e/fixtures');
/** Playwright's Chromium builds play WebM without H.264; WebKit plays the iPhone's MP4. */
const webm = process.env.E2E_BROWSER !== 'webkit';
const film = webm ? 'film.webm' : 'film.mp4', clip = webm ? 'clip.webm' : 'clip.mp4';

/**
 * A playable video grown to `size` bytes by an element its players skip at its end, a long film without the encoding: an MP4 `free`
 * box, or a WebM Void element inside its Segment, which grows to hold it as a long film's Segment holds all its bytes.
 */
async function paddedVideo(path: string, size: number) {
  const source = await readFile(join(fixtures, webm ? 'media-clip.webm' : 'media-clip.mp4'));
  let tail: Buffer;
  if (webm) {
    const segment = source.indexOf(Buffer.from([0x18, 0x53, 0x80, 0x67]));
    if (segment < 0 || source[segment + 4] !== 0x01) throw new Error('The WebM clip needs a Segment with an eight-byte size.');
    source.writeBigUInt64BE(BigInt(size - segment - 12), segment + 4);
    source[segment + 4] = 0x01;
    tail = Buffer.alloc(9);
    tail[0] = 0xec;
    tail.writeBigUInt64BE(BigInt(size - source.byteLength - 9), 1);
    tail[1] = 0x01;
  } else {
    tail = Buffer.alloc(8);
    tail.writeUInt32BE(size - source.byteLength, 0);
    tail.write('free', 4, 'latin1');
  }
  await writeFile(path, Buffer.concat([source, tail]));
  await truncate(path, size);
}

let browser: Browser; let stack: Stack; let workspace: string;
beforeAll(async () => {
  workspace = await realpath(await mkdtemp(join(tmpdir(), 'arc-e2e-media-')));
  await paddedVideo(join(workspace, film), 100 * MiB);
  await paddedVideo(join(workspace, clip), 8 * MiB);
  await copyFile(join(fixtures, 'media-preview.jpg'), join(workspace, 'preview.jpg'));
  // The Host reads files inside the session's workspace, where the agent made them.
  stack = await startStack({ teams: true, cwd: workspace, sessions: {
    chief: { title: 'Chief', history: [
      { role: 'user', text: 'Make a short film of the story.' },
      { role: 'assistant', text: `The film is ready: [Watch the film](${workspace}/${film}) · [Short clip](./${clip}) · [See a frame](./preview.jpg)` },
    ] },
    tracker: { title: 'Tracker', history: [{ role: 'user', text: 'Track the build.' }, { role: 'assistant', text: 'Tracker is ready.' }] },
  } });
  browser = await launchBrowser();
});
afterAll(async () => { await browser?.close(); await stack?.close(); if (workspace) await rm(workspace, { recursive: true, force: true }); });

const variants: Array<[string, PageOptions]> = [
  ['desktop 1280x800', { viewport: { width: 1280, height: 800 } }],
  ['phone 390x844', { viewport: { width: 390, height: 844 }, mobile: true }],
];

describe.each(variants)('E60 at %s', (_name, view) => {
  it('E60: a Host video in a bot\'s chat plays through the service worker within seconds, and closing it gives the page back', async () => {
    const phone = !!view.mobile;
    const { context, page } = await openPage(browser, stack.origin + '/?mode=bot', view);
    try {
      await team(stack, context);
      // The app's own worker installs on the first visit and takes the page from the next start, as on the installed app.
      await page.evaluate(async () => { await navigator.serviceWorker.ready; });
      await page.reload({ waitUntil: 'domcontentloaded' });
      expect(await page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
      await page.locator('.lab-bot-row:visible', { hasText: 'Chief' }).first().click();
      const chat = page.locator('.lab-bot-conversation:visible');
      const tap = async (target: Locator) => { if (phone) await target.tap(); else await target.click(); };
      const viewer = page.getByRole('dialog', { name: 'File preview' });

      for (const [link, name, size] of [['Watch the film', film, 100 * MiB], ['Short clip', clip, 8 * MiB]] as const) {
        const opener = chat.getByRole('button', { name: link, exact: true }).last();
        const tapped = Date.now();
        await tap(opener);
        // The viewer shows over the bot's chat, not in Window mode's hidden workspace: on screen, covering a phone's width, and its close
        // control the topmost thing where it is, above the bot's panels, so a finger reaches it.
        await expect.poll(() => shownOnScreen(page), { timeout: 5_000 }).toBe(true);
        const close = viewer.getByRole('button', { name: 'Close file preview', exact: true });
        expect(await close.evaluate(button => { const box = button.getBoundingClientRect(); return button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)); })).toBe(true);
        if (phone) expect((await viewer.boundingBox())!.width).toBeGreaterThanOrEqual(view.viewport!.width - 1);
        // It plays at the stream address the worker answers, started within a few seconds of the tap from its first parts, whatever its
        // size. Until then the viewer's own words are read, so a refusal ("cannot be played on this device") is what the failure says.
        await expect.poll(() => playback(page), { timeout: 8_000 }).toMatchObject({
          src: expect.stringMatching(new RegExp(`^/__media-stream/[0-9a-f-]{36}/${name.replace('.', '\\.')}$`)), playing: true });
        expect(Date.now() - tapped, `${name} (${size / MiB} MiB) started`).toBeLessThan(8_000);
        // Closing gives back the link that opened it.
        await tap(close);
        await expect.poll(() => page.locator('dialog[open]').count()).toBe(0);
        await expect.poll(() => opener.evaluate(element => element === document.activeElement)).toBe(true);
      }

      // The page is the person's again.
      if (phone) {
        await page.locator('.lab-bot-back:visible').tap();
        await expect.poll(() => page.locator('.lab-bot-row:visible').count()).toBeGreaterThan(0);
        await page.locator('.lab-bot-row:visible', { hasText: 'Chief' }).first().tap();
      }
      const composer = composerOf(page);
      await composer.click();
      await page.keyboard.type('ok');
      await expect.poll(() => composer.textContent()).toBe('ok');
    } finally { await context.close(); }
  });
});

/** The viewer's video, started muted as a tap on its player would, or what the viewer says instead. */
const playback = (page: Page) => page.evaluate(() => {
  const viewer = document.querySelector('dialog.agent-file-preview[open]');
  const video = viewer?.querySelector('video');
  if (!video) return { said: viewer?.textContent?.replace(/\s+/g, ' ').trim() };
  if (video.paused && !video.dataset.e2eStarted) { video.dataset.e2eStarted = 'yes'; video.muted = true; void video.play().catch(() => {}); }
  return { src: video.getAttribute('src'), playing: video.currentTime > 0, error: video.error?.code ?? null,
    said: viewer!.querySelector('[role="alert"], .agent-file-message')?.textContent?.trim() ?? null };
});

/** The open viewer is on screen: it has a box, and nothing hides it or anything it sits in. */
const shownOnScreen = (page: Page) => page.evaluate(() => {
  const dialog = document.querySelector<HTMLDialogElement>('dialog.agent-file-preview[open]');
  if (!dialog) return false;
  const box = dialog.getBoundingClientRect();
  if (!box.width || !box.height) return false;
  for (let node: Element | null = dialog; node; node = node.parentElement) if (getComputedStyle(node).display === 'none' || node.closest('[inert]')) return false;
  return true;
});
