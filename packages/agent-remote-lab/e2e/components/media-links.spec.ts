// Component projects: webkit-desktop, webkit-mobile
import { expect, test, type Locator, type Page } from '@playwright/test';

// Item 106: a tap inside a message never leaves the app unusable. Media the agent linked opens in an in-app viewer with a close
// control and plays; a file that cannot load says so in the viewer with a retry; a web link opens outside the app. Checked in Window
// mode's workspace. Where a bot's chat opens its viewer needs the app's own composition, the surfaces that move a conversation between
// the modes, and is E60's, on the built Workbench.

const layouts = [{ name: 'Window mode', query: '' }];

/** Playwright's Chromium builds without H.264 and AAC (as on Linux) get WebM and Ogg; WebKit plays the iPhone's MP4 and M4A. */
const codecQuery = (browserName: string) => browserName === 'chromium' ? '?codec=webm' : '';
const clipName = (browserName: string) => browserName === 'chromium' ? 'clip.webm' : 'clip.mp4';

async function open(page: Page, query: string) {
  await page.route('https://example.com/**', route => route.fulfill({ contentType: 'text/html', body: '<title>Outside</title>Outside the app' }));
  await page.goto(`/e2e/fixtures/media-links.html${query}`);
  await expect(page.getByRole('button', { name: '▶ Watch the film', exact: true })).toBeVisible();
}

/** The app still answers: nothing modal is left open, the message's links are reachable and the composer takes typing. */
async function stillUsable(page: Page, address: string) {
  expect(page.url()).toBe(address);
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  const composer = page.getByRole('textbox', { name: 'Message', exact: true }).locator('visible=true').first();
  await composer.click();
  await page.keyboard.type('ok');
  await expect(composer).toContainText('ok');
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('Backspace');
  await expect(page.getByRole('button', { name: 'See a frame', exact: true })).toBeVisible();
}

/** Scrolls the conversation to `target` as a reader does: a wheel turn first stops it following its newest message. */
async function reveal(page: Page, target: Locator) {
  const timeline = page.getByTestId('timeline').locator('visible=true');
  if (await timeline.count() && await target.evaluate(element => !!element.closest('[data-testid="timeline"]'))) await timeline.first().dispatchEvent('wheel', { deltaY: -100 });
  await target.evaluate(element => element.scrollIntoView({ block: 'center' }));
}

async function tap(page: Page, target: Locator, { scroll = true } = {}) {
  if (scroll) await reveal(page, target);
  if (page.viewportSize()!.width <= 760) await target.tap(); else await target.click();
}

/** The file viewer, covering the screen on a phone and beside the conversation on a desktop, with its close control on screen. */
async function viewer(page: Page): Promise<Locator> {
  const dialog = page.getByRole('dialog', { name: 'File preview', exact: true });
  await expect(dialog).toBeVisible();
  const close = dialog.getByRole('button', { name: 'Close file preview', exact: true });
  await expect(close).toBeVisible();
  // The close control is the topmost thing at its own place: nothing covers it, so a finger reaches it.
  expect(await close.evaluate(button => { const box = button.getBoundingClientRect(); return button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)); })).toBe(true);
  if (page.viewportSize()!.width <= 760) expect((await dialog.boundingBox())!.width).toBeGreaterThanOrEqual(page.viewportSize()!.width - 1);
  return dialog;
}

async function closeViewer(page: Page, dialog: Locator) {
  await tap(page, dialog.getByRole('button', { name: 'Close file preview', exact: true }));
  await expect(dialog).toBeHidden();
}

for (const layout of layouts) {
  test(`${layout.name}: every link in the message keeps the app usable, plays or shows its media and names a broken one`, async ({ page, context, browserName }) => {
    const errors: string[] = [];
    // WebKit reports a resize loop when any file preview opens beside a desktop conversation, media or not. It predates this flow
    // and leaves the page working; every other error counts.
    page.on('pageerror', error => { if (error.message !== 'ResizeObserver loop completed with undelivered notifications.') errors.push(error.message); });
    await open(page, layout.query + codecQuery(browserName));
    const address = page.url();

    // The video plays in the viewer.
    await tap(page, page.getByRole('button', { name: '▶ Watch the film', exact: true }));
    let dialog = await viewer(page);
    const video = dialog.locator('video');
    await expect(video).toHaveAttribute('aria-label', `Video: ${clipName(browserName)}`);
    await expect.poll(() => video.evaluate(element => (element as HTMLVideoElement).readyState)).toBeGreaterThanOrEqual(1);
    expect(await video.evaluate(element => Math.round((element as HTMLVideoElement).duration))).toBe(2);
    await video.evaluate(element => { (element as HTMLVideoElement).muted = true; return (element as HTMLVideoElement).play(); });
    await expect.poll(() => video.evaluate(element => (element as HTMLVideoElement).currentTime)).toBeGreaterThan(0);
    await closeViewer(page, dialog);
    await stillUsable(page, address);

    // The audio plays in the viewer.
    await tap(page, page.getByRole('button', { name: 'Hear the tone', exact: true }));
    dialog = await viewer(page);
    const audio = dialog.locator('audio');
    await expect.poll(() => audio.evaluate(element => (element as HTMLAudioElement).readyState)).toBeGreaterThanOrEqual(1);
    expect(await audio.evaluate(element => Math.round((element as HTMLAudioElement).duration))).toBe(1);
    await closeViewer(page, dialog);
    await stillUsable(page, address);

    // The picture link and the picture in the message open the image viewer.
    for (const opener of [page.getByRole('button', { name: 'See a frame', exact: true }), page.getByRole('button', { name: 'Open image: Frame preview', exact: true })]) {
      await tap(page, opener);
      const image = page.getByRole('dialog', { name: 'Image preview', exact: true });
      await expect(image).toBeVisible();
      await expect.poll(() => image.getByRole('img').evaluate(element => (element as HTMLImageElement).naturalWidth)).toBe(320);
      await tap(page, image.getByRole('button', { name: 'Close image preview', exact: true }));
      await expect(image).toBeHidden();
      await stillUsable(page, address);
    }

    // A clip that is gone says so in the viewer, with a retry, and the viewer still closes.
    await tap(page, page.getByRole('button', { name: 'Old cut', exact: true }));
    dialog = await viewer(page);
    await expect(dialog.getByRole('alert')).toContainText('does not exist');
    const reads = () => page.evaluate(() => (window as unknown as { mediaReads: string[] }).mediaReads.filter(path => path === './gone.mp4').length);
    const before = await reads();
    await tap(page, dialog.getByRole('button', { name: 'Retry', exact: true }));
    await expect.poll(reads).toBe(before + 1);
    await expect(dialog.getByRole('alert')).toContainText('does not exist');
    await closeViewer(page, dialog);
    await stillUsable(page, address);

    // A web link opens outside the app, and the app stays where it was.
    const web = page.getByRole('link', { name: 'Web page', exact: true });
    await expect(web).toHaveAttribute('target', '_blank');
    const [outside] = await Promise.all([context.waitForEvent('page'), tap(page, web)]);
    await outside.waitForLoadState();
    expect(outside.url()).toBe('https://example.com/');
    await outside.close();
    await stillUsable(page, address);
    expect(errors).toEqual([]);
  });
}

for (const layout of layouts) {
  test(`${layout.name}: closing a viewer gives back the link that opened it and the place in the conversation`, async ({ page, browserName }) => {
    await open(page, layout.query + codecQuery(browserName));
    const timeline = page.getByTestId('timeline').locator('visible=true').first();
    const openers = [
      { opener: page.getByRole('button', { name: '▶ Watch the film', exact: true }), viewer: page.getByRole('dialog', { name: 'File preview', exact: true }), close: 'Close file preview' },
      { opener: page.getByRole('button', { name: 'See a frame', exact: true }), viewer: page.getByRole('dialog', { name: 'Image preview', exact: true }), close: 'Close image preview' },
      { opener: page.getByRole('button', { name: 'Open image: Frame preview', exact: true }), viewer: page.getByRole('dialog', { name: 'Image preview', exact: true }), close: 'Close image preview' },
    ];
    for (const [index, { opener, viewer, close }] of openers.entries()) {
      // The message sits in the middle of a conversation that scrolls both ways.
      // The reader scrolled there (a wheel turn stops the conversation following its newest message).
      await timeline.dispatchEvent('wheel', { deltaY: -100 });
      await timeline.evaluate((element, target) => {
        const box = element.getBoundingClientRect();
        element.scrollTop += target!.getBoundingClientRect().top - (box.top + box.height / 2);
      }, await opener.elementHandle());
      // The timeline lays out newest first from its foot, so a place above the newest message has a negative scrollTop.
      const before = await timeline.evaluate(element => element.scrollTop);
      expect(before).toBeLessThan(-50);
      expect(before).toBeGreaterThan(-(await timeline.evaluate(element => element.scrollHeight - element.clientHeight)) + 50);
      await tap(page, opener, { scroll: false });
      await expect(viewer).toBeVisible();
      await tap(page, viewer.getByRole('button', { name: close, exact: true }), { scroll: false });
      await expect(viewer).toBeHidden();
      await expect(opener, `opener ${index} takes focus back`).toBeFocused();
      // Within a pixel: WebKit rounds a scroll position it restores.
      await expect.poll(() => timeline.evaluate(element => element.scrollTop).then(after => Math.abs(after - before))).toBeLessThanOrEqual(1);
      expect(await opener.isVisible()).toBe(true);
    }
  });
}
