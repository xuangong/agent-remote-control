// Component projects: webkit-mobile-viewport, orchard-phone-webkit
import { expect, test, type Page } from '@playwright/test';
import { installLifecycle } from '@orchardworks/agent-e2e/lifecycle';
import { coveringControls } from './covering';

// The page added to the home screen (I4, Task 9), in iOS WebKit emulation: it opens standalone as Orchard, the browser's chrome and
// the ground take the chosen theme's ground from the tokens, and the conversation and its composer stay inside the viewport.
const GROUND = { light: '#f3efe9', dark: '#151517' } as const;
const rgb = (hex: string) => `rgb(${[1, 3, 5].map(index => parseInt(hex.slice(index, index + 2), 16)).join(', ')})`;

/** The page as an installed app (the lifecycle simulator's standalone page), with the device's stored appearance before the first paint. */
async function installed(page: Page, appearance?: 'light' | 'dark') {
  await page.addInitScript(stored => {
    if (stored) localStorage.setItem('agent-remote:appearance', stored); else localStorage.removeItem('agent-remote:appearance');
  }, appearance);
  return installLifecycle(page, { standalone: true });
}

const chrome = (page: Page) => page.evaluate(() => [...document.querySelectorAll('meta[name="theme-color"]')].map(meta => [meta.getAttribute('media'), meta.getAttribute('content')]));

test('opens standalone as Orchard, with the light ground as its launch colour', async ({ page, request }) => {
  const lifecycle = await installed(page);
  await page.goto('/');
  // WebKit deletes a site's storage after seven days without a visit unless the app asked to keep it: the installed app asks once at start,
  // as its entry runs and before it renders, so once the app has drawn the count is final however long the first load took.
  await page.locator('#root > *').first().waitFor();
  expect(await lifecycle.persistRequests()).toBe(1);
  await expect(page.locator('meta[name="apple-mobile-web-app-capable"]')).toHaveAttribute('content', 'yes');
  await expect(page.locator('meta[name="apple-mobile-web-app-title"]')).toHaveAttribute('content', 'Orchard');
  await expect(page.locator('meta[name="apple-mobile-web-app-status-bar-style"]')).toHaveAttribute('content', 'default');
  // iOS takes the 180 px square icon and rounds it itself.
  await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute('href', '/app/apple-touch-icon.png');
  await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute('sizes', '180x180');
  const icon = await request.get('/app/apple-touch-icon.png');
  expect(icon.ok()).toBe(true);
  const manifest = await (await request.get('/app/manifest.webmanifest')).json() as Record<string, unknown>;
  expect(manifest).toMatchObject({ id: '/', name: 'Orchard', short_name: 'Orchard', display: 'standalone', display_override: ['window-controls-overlay'],
    start_url: '/', scope: '/', background_color: GROUND.light, theme_color: GROUND.light });
});

for (const [appearance, scheme, light, dark] of [
  [undefined, 'light', GROUND.light, GROUND.dark], [undefined, 'dark', GROUND.light, GROUND.dark],
  ['light', 'dark', GROUND.light, GROUND.light], ['dark', 'light', GROUND.dark, GROUND.dark],
] as const) test(`follows the ${appearance ?? 'system'} appearance on a ${scheme} system: chrome and ground`, async ({ page }) => {
  await page.emulateMedia({ colorScheme: scheme });
  await installed(page, appearance);
  // The app's own page: its entry binds the stored appearance before the first render.
  await page.goto('/');
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
  expect(await chrome(page)).toEqual([['(prefers-color-scheme: light)', light], ['(prefers-color-scheme: dark)', dark]]);
  const shown = appearance ?? scheme;
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe(rgb(GROUND[shown]));
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor)).toBe(rgb(GROUND[shown]));
});

test('a page in a browser tab does not ask to keep its storage: the browser decides for a site there', async ({ page }) => {
  const lifecycle = await installLifecycle(page);
  await page.goto('/');
  await page.locator('#root > *').first().waitFor();
  expect(await lifecycle.persistRequests()).toBe(0);
});

test('keeps the conversation and the composer inside the viewport, with the keyboard up too', async ({ page }, info) => {
  const lifecycle = await installed(page);
  await page.goto('/e2e/fixtures/assistant-conversation.html?layout=bot&mode=bot&section=notes&bot=chief&pending=none');
  const capsule = page.locator('.agent-composer-capsule').first();
  await expect(capsule).toBeVisible();
  const viewport = page.viewportSize()!;
  const inside = async (height: number) => { const box = (await capsule.boundingBox())!; return box.y >= 0 && box.y + box.height <= height + 0.5 && box.x >= 0 && box.x + box.width <= viewport.width + 0.5; };
  expect(await inside(viewport.height)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(await coveringControls(page)).toEqual([]);
  await page.screenshot({ path: info.outputPath('installed-conversation.png') });
  await capsule.getByTestId('prompt-input').click();
  await page.setViewportSize({ width: viewport.width, height: Math.round(viewport.height * 0.55) });
  await expect.poll(() => inside(Math.round(viewport.height * 0.55))).toBe(true);
  await page.screenshot({ path: info.outputPath('installed-keyboard.png') });
  // The person switches apps with the keyboard up and returns ten minutes later, then leaves through the back-forward cache and comes back:
  // the composer is where it was, inside the visible area, and the page does not scroll sideways.
  await page.keyboard.type('Draft kept by the installed app');
  await lifecycle.suspend();
  await lifecycle.resume({ afterMs: 600_000 });
  await lifecycle.enterBackForwardCache();
  await lifecycle.restoreFromBackForwardCache({ afterMs: 30_000 });
  await expect(capsule.getByTestId('prompt-input')).toHaveText('Draft kept by the installed app');
  await expect.poll(() => inside(Math.round(viewport.height * 0.55))).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

for (const scheme of ['light', 'dark'] as const) {
  test(`draws a wordless launch screen in the ${scheme} system theme before the app starts, and gives way once the app draws`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    // The app's entry script is held back: what shows is the page alone, as on a first visit over a slow link.
    let release: (() => void) | undefined;
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route(url => url.pathname === '/src/main.tsx', async route => { await held; await route.continue(); });
    await page.goto('/', { waitUntil: 'commit' });
    const launch = page.locator('#launch');
    await expect(launch).toBeVisible();
    await expect(launch.locator('svg')).toBeVisible();
    expect(await page.evaluate(() => document.body.innerText.trim())).toBe('');
    expect(await page.evaluate(() => getComputedStyle(document.getElementById('launch')!).backgroundColor)).toBe(rgb(GROUND[scheme]));
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor)).toBe(rgb(GROUND[scheme]));
    release?.();
    // The launch screen gives way by its own style rule the moment the app draws into #root: wait for that draw, however long the entry takes.
    await page.locator('#root > :not(.gateway-workspace-shell)').first().waitFor({ state: 'attached' });
    expect(await launch.isHidden()).toBe(true);
  });
}
