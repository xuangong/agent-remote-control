#!/usr/bin/env node
// Regenerates every screenshot the guides (docs/guide.md, docs/guide.zh.md) and the README show, in one command: `pnpm docs:guide-images`.
// It serves the Workbench's Relay-free fixture pages (packages/agent-remote-lab/e2e/fixtures) with Vite on a free port, opens each guide scene
// in a headless Chromium at desktop 1440 x 900 (1x) and phone 390 x 844 (2x), light theme, in English and Chinese, drives the page as a person would
// (pick a details tab, open Settings, type an @mention) and writes docs/images/guide/<desktop|phone>-<scene>[.zh].png. It ends by checking that
// every image the guides and the README link exists. Options: `--only <scene>[,<scene>]` renders those scenes, `--links` only checks the links.
// `terminal-qr.png` is a terminal capture, not a scene, and is left as it is.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const lab = join(root, 'packages/agent-remote-lab');
const outDir = join(root, 'docs/images/guide');
const argument = name => { const at = process.argv.indexOf(name); return at < 0 ? undefined : process.argv[at + 1]; };
const only = argument('--only')?.split(',');

/** Every image link of the guides and the README that does not resolve to a file. */
function missingImages() {
  const missing = [];
  for (const file of ['README.md', 'docs/guide.md', 'docs/guide.zh.md']) {
    const text = readFileSync(join(root, file), 'utf8');
    for (const link of Array.from(text.matchAll(/<img[^>]*\ssrc="([^"]+)"|!\[[^\]]*\]\(([^)\s]+)\)/g), match => match[1] ?? match[2])) {
      if (/^https?:/.test(link)) continue;
      if (!existsSync(resolve(dirname(join(root, file)), link))) missing.push(`${file}: ${link}`);
    }
  }
  return missing;
}
if (process.argv.includes('--links')) {
  const missing = missingImages();
  if (missing.length) { console.error(`Missing images:\n${missing.join('\n')}`); process.exit(1); }
  console.log('Every image link of the guides and the README resolves.');
  process.exit(0);
}

const requireFromLab = createRequire(join(lab, 'package.json'));
const { chromium } = requireFromLab('@playwright/test');
const { translator } = await import(pathToFileURL(join(root, 'packages/agent-client/dist/index.js')).href);

const sizes = {
  desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};
const FIXED_TIME = new Date('2026-11-30T09:00:00Z');
const bot = 'cast=guide&layout=bot&mode=bot&section=notes&bot=chief';
const scene = (flags = '') => `/e2e/fixtures/guide-scenes.html?${bot}${flags ? `&${flags}` : ''}`;

/** The words of the page in the scene's language, from the client's own message catalogue. */
const wordsOf = locale => translator(locale);

const byText = (page, text) => page.getByText(text, { exact: true }).first();
/** Brings the first element showing `text` to the top of its scroller. */
async function scrollTo(page, text) {
  const target = byText(page, text);
  await target.waitFor({ state: 'visible', timeout: 10_000 });
  // The title lands just under the sticky header of the details or of the Settings page.
  await target.evaluate(node => {
    let scroller = node.parentElement;
    while (scroller && !/auto|scroll/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
    if (!scroller) return;
    const sticky = document.querySelector('.lab-details-top, .lab-settings-head');
    const offset = (sticky && scroller.contains(sticky) ? sticky.getBoundingClientRect().height : 0) + 16;
    scroller.scrollTop += node.getBoundingClientRect().top - scroller.getBoundingClientRect().top - offset;
  });
  await page.waitForTimeout(150);
}
async function detailsTab(page, t, tab) {
  await page.getByRole('group', { name: t('details.tabs') }).getByRole('button', { name: t(`details.tab.${tab}`), exact: true }).first().click();
  await page.waitForTimeout(200);
}
/** On a phone the details are a sheet opened from the bot's name; on a desktop they sit beside the conversation. */
async function openDetails(page, size, t) {
  if (size !== 'phone') return;
  await page.locator('button.lab-assistant-title').first().click();
  await page.waitForTimeout(300);
}
async function settings(page, size, t, group) {
  if (size === 'phone') { await backToChats(page, size, t); await page.getByRole('button', { name: t('navigation.me'), exact: true }).first().click(); }
  else await page.getByRole('button', { name: t('common.settings'), exact: true }).first().click();
  await page.waitForTimeout(200);
  await page.getByRole('navigation', { name: t('settings.groups') }).getByRole('button', { name: new RegExp(`^${t(`settings.group.${group}`)}`) }).first().click();
  await page.waitForTimeout(300);
}
async function backToChats(page, size, t) {
  if (size !== 'phone') return;
  const back = page.getByRole('button', { name: t('assistants.back') }).first();
  if (await back.isVisible()) await back.click();
  await page.waitForTimeout(200);
}
async function closeDrawer(page) {
  const close = page.locator('.lab-rail-close');
  if (await close.isVisible()) await close.click();
}

/**
 * The scenes, by the name in the image file. `sizes` limits a scene to one size. `steps(page, size, t)` leaves the page as the guide's
 * step shows it. Fixture pages: guide-scenes (Bot mode with Atlas, Reviewer and Windows Worker), dialogs, window-tiles.
 */
const scenes = [
  { name: 'conversation', url: scene() },
  { name: 'chats', url: scene(), steps: backToChats },
  { name: 'settings-computers', url: scene(), steps: (page, size, t) => settings(page, size, t, 'computers') },
  { name: 'new-assistant', url: '/e2e/fixtures/dialogs.html?dialog=new&cast=guide' },
  { name: 'make-bot', url: '/e2e/fixtures/dialogs.html?dialog=make-bot&cast=guide' },
  { name: 'mission', url: scene(), steps: async (page, size, t) => { await openDetails(page, size, t); await detailsTab(page, t, 'setup'); await scrollTo(page, t('details.mission')); } },
  { name: 'ledger', url: scene(), steps: async (page, size, t) => { await openDetails(page, size, t); await scrollTo(page, t('details.work')); } },
    { name: 'workbench', url: '/e2e/fixtures/window-tiles.html?tiles=2&workbench=1&cast=guide&width=360', steps: closeDrawer },
  { name: 'team-page', url: scene('pages=1'), steps: async (page, size, t) => { await page.getByRole('button', { name: t('timeline.page.open') }).first().click(); await page.waitForTimeout(300); } },
  { name: 'goal', sizes: ['phone'], url: scene('goal=1') },
  { name: 'sub-sessions', url: scene(), steps: async (page, size, t) => { await openDetails(page, size, t); await scrollTo(page, t('details.subSessions')); } },
  { name: 'routines', url: scene(), steps: async (page, size, t) => { await openDetails(page, size, t); await detailsTab(page, t, 'routines'); } },
  { name: 'webhook', url: scene(), steps: async (page, size, t) => {
    await openDetails(page, size, t); await detailsTab(page, t, 'routines');
    await page.getByRole('button', { name: t('routines.more', { name: locale(t) === 'zh' ? 'GitHub 推送' : 'GitHub push' }) }).first().click();
    await page.getByRole('menuitem', { name: t('routines.hook.rotate') }).first().click();
    await page.waitForTimeout(400);
  } },
  { name: 'unattended', url: scene(), steps: async (page, size, t) => { await settings(page, size, t, 'assistants'); await scrollTo(page, t('routines.unattended.title')); } },
  { name: 'usage', url: scene(), steps: async (page, size, t) => { await settings(page, size, t, 'assistants'); await scrollTo(page, t('routines.unattended.usage')); } },
  { name: 'primary', url: scene(), steps: async (page, size, t) => { await openDetails(page, size, t); await detailsTab(page, t, 'setup'); await scrollTo(page, t('details.primaryLabel')); } },
  { name: 'mention', url: scene('mention=1'), steps: async (page, size, t) => {
    const composer = page.getByRole('textbox').last();
    await composer.click();
    // The mention is typed in full: the picker has done its work once the name is complete.
    await composer.pressSequentially(locale(t) === 'zh' ? '@Reviewer CSV 导出这个改动可以发布吗？' : '@Reviewer is the CSV export change safe to ship?', { delay: 8 });
    await page.waitForTimeout(300);
  } },
  { name: 'skills', url: scene(), steps: async (page, size, t) => { await settings(page, size, t, 'assistants'); await scrollTo(page, t('library.skills.title')); } },
  { name: 'about-you', url: scene(), steps: async (page, size, t) => { await settings(page, size, t, 'assistants'); await scrollTo(page, t('library.about.title')); } },
];
const locale = t => t('navigation.me') === 'Me' ? 'en' : 'zh';

/** A free port the Vite server can take. */
const freePort = () => new Promise((done, fail) => {
  const probe = createServer();
  probe.once('error', fail);
  probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => done(port)); });
});

async function startServer() {
  const port = await freePort();
  // The fixture pages never reach a Relay; the target only has to be a valid address.
  const child = spawn(join(lab, 'node_modules/.bin/vite'), ['--host', '127.0.0.1', '--port', String(port), '--strictPort'], {
    cwd: lab, env: { ...process.env, VITE_AGENT_REMOTE_RELAY_TARGET: 'http://127.0.0.1:9' }, stdio: ['ignore', 'pipe', 'pipe'] });
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 120_000;
  for (;;) {
    if (child.exitCode !== null) throw new Error('The Vite server stopped before it was ready.');
    try { if ((await fetch(base)).ok) break; } catch { /* not yet listening */ }
    if (Date.now() > deadline) { child.kill(); throw new Error('The Vite server was not ready in time.'); }
    await new Promise(resolveWait => setTimeout(resolveWait, 300));
  }
  return { base, stop: () => child.kill() };
}

async function render(browser, base, item, size, language) {
  const t = wordsOf(language);
  const context = await browser.newContext({ ...sizes[size], baseURL: base, colorScheme: 'light', locale: language === 'zh' ? 'zh-CN' : 'en-US', reducedMotion: 'reduce', timezoneId: 'UTC' });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  try {
    await page.clock.setFixedTime(FIXED_TIME);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(item.url);
    await page.waitForLoadState('networkidle');
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(500);
    if (item.steps) await item.steps(page, size, t);
    await page.waitForTimeout(400);
    if (errors.length) throw new Error(`the page raised: ${errors[0]}`);
    const file = join(outDir, `${size}-${item.name}${language === 'zh' ? '.zh' : ''}.png`);
    await page.screenshot({ path: file, animations: 'disabled', caret: 'hide' });
    return file;
  } finally { await context.close(); }
}

mkdirSync(outDir, { recursive: true });
const server = await startServer();
const browser = await chromium.launch();
let failed = 0;
try {
  for (const item of scenes) {
    if (only && !only.includes(item.name)) continue;
    for (const size of item.sizes ?? Object.keys(sizes)) {
      for (const language of ['en', 'zh']) {
        try { console.log('wrote', (await render(browser, server.base, item, size, language)).replace(`${root}/`, '')); }
        catch (error) { failed += 1; console.error(`FAILED ${size}-${item.name} ${language}: ${error.message.split('\n')[0]}`); }
      }
    }
  }
} finally { await browser.close(); server.stop(); }
const missing = missingImages();
if (missing.length) console.error(`Missing images:\n${missing.join('\n')}`);
process.exit(failed || missing.length ? 1 : 0);
