// Component projects: webkit-desktop, webkit-mobile
import { expect, test, type Locator, type Page } from '@playwright/test';

// Item 106: a tap inside a message never leaves the app unusable. Media the agent linked opens in an in-app viewer with a close
// control and plays; a file that cannot load says so in the viewer with a retry; a web link opens outside the app. Checked in Bot
// mode, where Window mode's preview outlet is hidden, and in Window mode's own workspace.

const layouts = [{ name: 'Bot mode', query: '?mode=bot&section=notes&bot=chief' }, { name: 'Window mode', query: '?layout=window' }];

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

async function tap(page: Page, target: Locator) {
  await target.scrollIntoViewIfNeeded();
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
  test(`${layout.name}: every link in the message keeps the app usable, plays or shows its media and names a broken one`, async ({ page, context }) => {
    const errors: string[] = [];
    // WebKit reports a resize loop when any file preview opens beside a desktop conversation, media or not. It predates this flow
    // and leaves the page working; every other error counts.
    page.on('pageerror', error => { if (error.message !== 'ResizeObserver loop completed with undelivered notifications.') errors.push(error.message); });
    await open(page, layout.query);
    const address = page.url();

    // The video plays in the viewer.
    await tap(page, page.getByRole('button', { name: '▶ Watch the film', exact: true }));
    let dialog = await viewer(page);
    const video = dialog.locator('video');
    await expect(video).toHaveAttribute('aria-label', 'Video: clip.mp4');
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
