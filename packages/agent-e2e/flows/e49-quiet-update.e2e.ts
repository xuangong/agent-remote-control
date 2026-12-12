// E49, an open app moves to a new build (IM R7, app-shell component): a build deployed while the page is open is not swapped in under
// the person, and the page restarts onto it at a quiet moment: when the person leaves it, or after five minutes without input. The
// restarted page is the new build, on the same conversation, the same message at the same offset, the same draft and the same layout.
// `E2E_BROWSER=webkit` runs it in WebKit.
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Browser, Page } from '@playwright/test';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startStack, type Stack } from '@orchardworks/agent-e2e/stack';
import { launchBrowser, openPage, type PageOptions } from './browser.js';
import { composerOf, holdsText, numberedHistory, rowOffset, showsInput, showsText, timelineScroll } from './page.js';

let stack: Stack; let browser: Browser; let web: string; let build = 1;
const padding = ' ' + 'padding '.repeat(40);
beforeAll(async () => {
  // A copy of the built Workbench, so the flow can deploy new builds into it.
  web = await mkdtemp(join(tmpdir(), 'arc-e2e-web-'));
  await cp(resolve(import.meta.dirname, '../../agent-remote-lab/dist'), web, { recursive: true });
  stack = await startStack({ providerId: 'codex', displayName: 'Codex CLI', webDist: web, sessions: {
    desk: { title: 'Desk', history: numberedHistory(60, padding) },
    phone: { title: 'Phone', history: numberedHistory(60, padding) },
  } });
  browser = await launchBrowser();
});
afterAll(async () => { await browser?.close(); await stack?.close(); if (web) await rm(web, { recursive: true, force: true }); });

/** Deploys a new build, as a release does with the Relay: its page carries `<meta name="orchard-build">` with its number, and its worker a version of its own. */
async function deploy(): Promise<string> {
  await stack.stopRelay();
  build += 1;
  const index = await readFile(join(web, 'index.html'), 'utf8');
  await writeFile(join(web, 'index.html'), index.replace(/(<meta name="orchard-build" content="\d+">)?<\/title>/, `</title><meta name="orchard-build" content="${build}">`));
  const worker = await readFile(join(web, 'sw.js'), 'utf8');
  const version = build.toString(16).padStart(16, '0');
  await writeFile(join(web, 'sw.js'), worker.replace(/version:"[0-9a-f]{16}"/, `version:"${version}"`));
  await stack.startRelay();
  return version;
}
const buildOf = (page: Page) => page.evaluate(() => document.querySelector('meta[name="orchard-build"]')?.getAttribute('content') ?? 'first');

/** The page is controlled by the active worker of the build it runs: the first visit installs it, and a reload starts from it. */
async function underWorker(page: Page): Promise<void> {
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  if (!await page.evaluate(() => !!navigator.serviceWorker.controller)) await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
}
/** The browser checks `/sw.js` (as register.ts does while the page is open) and the new build's worker takes over the open page. */
async function newBuildTakesOver(page: Page): Promise<void> {
  await page.evaluate(() => {
    const flags = window as unknown as { tookOver?: boolean };
    navigator.serviceWorker.addEventListener('controllerchange', () => { flags.tookOver = true; }, { once: true });
  });
  await page.evaluate(async () => { await (await navigator.serviceWorker.getRegistration())?.update(); });
  await page.waitForFunction(() => (window as unknown as { tookOver?: boolean }).tookOver === true, undefined, { timeout: 20_000 });
}
/** Marks the document, so a flow can tell the same page from a restarted one. */
const markDocument = (page: Page) => page.evaluate(() => { (window as unknown as { sameDocument?: boolean }).sameDocument = true; });
const sameDocument = (page: Page) => page.evaluate(() => (window as unknown as { sameDocument?: boolean }).sameDocument === true).catch(() => false);

/** Reads back until `row` sits well inside the timeline, and returns its offset once the page has taken the reader's place. */
async function readBackTo(page: Page, row: string): Promise<number> {
  // A wheel turn and the scroll it makes (a phone has no wheel, and mobile WebKit's Playwright has none).
  const scrollBack = () => timelineScroll(page).evaluate(node => {
    node.dispatchEvent(new WheelEvent('wheel', { deltaY: -250, bubbles: true, cancelable: true }));
    node.scrollBy({ top: -250, behavior: 'instant' });
  });
  await expect.poll(async () => { await scrollBack(); const offset = await rowOffset(page, row); return offset !== undefined && offset > 100 && offset < 400; }, { timeout: 20_000, interval: 100 }).toBe(true);
  await page.waitForTimeout(300);
  return (await rowOffset(page, row))!;
}
/** The Workbench's mode and its panes, where they sit: the layout a restart must give back. */
const layout = (page: Page) => page.evaluate(() => ({
  mode: [...document.querySelectorAll<HTMLElement>('[data-workbench-mode]')].filter(node => !node.hidden).map(node => node.dataset.workbenchMode),
  panes: [...document.querySelectorAll<HTMLElement>('[data-view-id]')].map(node => { const box = node.getBoundingClientRect(); return [node.dataset.viewId, Math.round(box.x), Math.round(box.width)]; }),
}));
/** Everything the person would see come back after the restart. */
async function settledState(page: Page, row: string, draft: string) {
  await holdsText(page, 'Row 60');
  await showsInput(page, draft);
  await page.waitForFunction(needle => [...document.querySelectorAll('.agent-timeline-entry')].some(node => (node.textContent ?? '').includes(needle)), row);
  await page.waitForTimeout(300);
  return { url: page.url(), offset: await rowOffset(page, row), layout: await layout(page) };
}

for (const [moment, session, options] of [
  ['the person leaves the page', 'phone', { viewport: { width: 390, height: 844 }, mobile: true, lifecycle: true }],
  ['five minutes pass without input', 'desk', { lifecycle: true }],
] as const) it(`E49: a build deployed while the app is open is taken when ${moment}, on the same message with the same draft and layout`, async () => {
  const { context, page, lifecycle } = await openPage(browser, stack.sessionUrl(session), options as PageOptions);
  await showsText(page, 'Row 60');
  await underWorker(page);
  const before = await buildOf(page);
  const row = 'Row 30 padding';
  const offset = await readBackTo(page, row);
  const draft = `Draft kept across the update on ${session}`;
  await composerOf(page).click();
  await page.keyboard.type(draft);
  await showsInput(page, draft);
  const state = { url: page.url(), offset, layout: await layout(page) };
  await markDocument(page);

  await deploy();
  await newBuildTakesOver(page);
  // The person is using the page: it is not swapped under them while they type, read and come back to it with a draft in the composer.
  await page.keyboard.type(' and more');
  await page.keyboard.press('Backspace');
  for (let step = 0; step < 8; step++) await page.keyboard.press('Backspace');
  await showsInput(page, draft);
  expect(await sameDocument(page)).toBe(true);
  expect(await buildOf(page)).toBe(before);
  if (moment === 'the person leaves the page') {
    await lifecycle.hide();
    // Leaving is a quiet moment even with the draft focused: the page restarts in the background and is the new build when shown again.
    await expect.poll(() => buildOf(page).catch(() => undefined), { timeout: 20_000 }).toBe(String(build));
    await lifecycle.show();
  } else {
    // The person leaves the composer with its draft and stops touching the page.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await lifecycle.advance(4 * 60_000);
    expect(await sameDocument(page)).toBe(true);
    await lifecycle.advance(60_000);
    await expect.poll(() => buildOf(page).catch(() => undefined), { timeout: 20_000 }).toBe(String(build));
  }
  expect(before).not.toBe(String(build));
  expect(await sameDocument(page)).toBe(false);
  const after = await settledState(page, row, draft);
  expect(after.url).toBe(state.url);
  // The rows around the reader render after the page opens (content-visibility), and the timeline puts the line back as they do.
  await expect.poll(async () => Math.abs((await rowOffset(page, row) ?? Number.POSITIVE_INFINITY) - state.offset), { timeout: 5_000 }).toBeLessThanOrEqual(2);
  expect(after.layout).toEqual(state.layout);
  // A quiet update says nothing.
  expect(await page.locator('.lab-update-notice').count()).toBe(0);
  await context.close();
});
