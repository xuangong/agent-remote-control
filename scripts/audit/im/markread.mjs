// Mark all read across two devices: node scripts/audit/im/markread.mjs <engine> <addrA> <addrB>
// A desktop and a phone of one engine. Both chats get a reply from the command line; then the desktop marks all read, the phone marks one
// unread by a long press, and the phone's Edit > Read all reads it again. Each device records every change of its unread rows, title
// and app badge with a time, so a flash back to an old state shows in the log.
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const CHAT_A = process.env.CHAT_A ?? 'Gummies', CHAT_B = process.env.CHAT_B ?? 'Muffin';
const [engine = 'chromium', addrA, addrB] = process.argv.slice(2);
const root = process.cwd();
const outDir = `.tmp/audit/markread-${engine}`; mkdirSync(outDir, { recursive: true });
const { origin } = JSON.parse(execFileSync('pnpm', ['--silent', 'local', 'status', '--json'], { cwd: root, encoding: 'utf8' }));
const pw = createRequire(join(root, 'packages/agent-remote-lab/package.json'))('@playwright/test');
const browser = await pw[engine].launch({ headless: true });

async function device(phone) {
  const context = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true } : { viewport: { width: 1440, height: 900 } });
  await context.addInitScript(() => {
    const log = []; let last = '';
    const state = () => {
      const rows = [...document.querySelectorAll('.lab-bot-row[data-unread="true"]')].filter(r => r.offsetParent !== null).map(r => r.getAttribute('aria-label') ?? r.innerText.split('\n')[0]).sort();
      return JSON.stringify({ rows, title: document.title, badge: window.__badge ?? null });
    };
    const check = () => { const s = state(); if (s !== last) { last = s; log.push({ t: Math.round(performance.now()), ...JSON.parse(s) }); } };
    Object.defineProperty(navigator, 'setAppBadge', { configurable: true, value: async count => { window.__badge = count ?? -1; check(); } });
    Object.defineProperty(navigator, 'clearAppBadge', { configurable: true, value: async () => { window.__badge = 0; check(); } });
    addEventListener('DOMContentLoaded', () => new MutationObserver(check).observe(document, { subtree: true, childList: true, attributes: true, characterData: true }));
    window.__marks = { log, now: () => performance.now(), state: () => JSON.parse(state()) };
  });
  const page = await context.newPage();
  await page.goto(origin + '/?mode=bot', { waitUntil: 'domcontentloaded' });
  await page.locator('.lab-bot-row:visible').first().waitFor();
  return { context, page };
}
const desktop = await device(false);
const phone = await device(true);
await desktop.page.waitForTimeout(2500);
const state = page => page.evaluate(() => window.__marks.state());
const out = { engine, steps: {} };
// Wait until a device shows the expected unread rows, title count and badge; returns the ms from `from` (Date.now()).
async function until(page, rows, count, from, timeout = 60000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const s = await state(page);
    const titleCount = Number(/^\((\d+)\) /.exec(s.title)?.[1] ?? 0);
    if (JSON.stringify(s.rows) === JSON.stringify(rows) && titleCount === count && (s.badge ?? 0) === count) return Date.now() - from;
    await page.waitForTimeout(50);
  }
  return { timeout: await state(page) };
}
// Start from no unread on either device.
const anyUnread = async page => (await state(page)).rows.length > 0;
if (await anyUnread(desktop.page)) {
  await desktop.page.locator('.lab-bot-other > summary').click({ button: 'right' });
  await desktop.page.getByRole('menuitem', { name: 'Mark all as read', exact: true }).click();
  await desktop.page.waitForTimeout(1500);
}
out.steps.start = { desktop: await state(desktop.page), phone: await state(phone.page) };

// 1. Two replies from the command line.
const word = `MARK${Date.now().toString(36).toUpperCase()}`;
let t = Date.now();
for (const addr of [addrA, addrB]) execFileSync('agent-remote-controller-dev', ['session', 'send', addr, `Reply with only the word ${word}, no tools.`], { cwd: root });
const expect2 = [CHAT_A, CHAT_B].sort();
out.steps.bothUnread = { desktop: await until(desktop.page, expect2, 2, t), phone: await until(phone.page, expect2, 2, t) };
await desktop.page.screenshot({ path: join(outDir, 'desktop-two-unread.png') });
await phone.page.screenshot({ path: join(outDir, 'phone-two-unread.png') });

// 2. Desktop: right-click the list's blank space, Mark all as read.
await desktop.page.locator('.lab-bot-other > summary').click({ button: 'right' });
await desktop.page.screenshot({ path: join(outDir, 'desktop-list-menu.png') });
t = Date.now();
await desktop.page.getByRole('menuitem', { name: 'Mark all as read', exact: true }).click();
out.steps.markAllDesktop = { desktop: await until(desktop.page, [], 0, t, 15000), phone: await until(phone.page, [], 0, t, 15000) };

// 3. Phone: long press on chat B, Mark as unread.
await phone.page.locator('.lab-bot-row:visible', { hasText: CHAT_B }).first().evaluate(async element => {
  const box = element.getBoundingClientRect(), point = { clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 };
  const pointer = type => element.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: 'touch', pointerId: 7, isPrimary: true, ...point }));
  pointer('pointerdown'); await new Promise(resolve => setTimeout(resolve, 700)); pointer('pointerup');
});
const menu = phone.page.getByRole('menu', { name: `More actions for ${CHAT_B}` });
await menu.waitFor({ timeout: 5000 }).catch(() => {});
await phone.page.screenshot({ path: join(outDir, 'phone-long-press-menu.png') });
out.steps.phoneMenuItems = await menu.getByRole('menuitem').allInnerTexts().catch(() => null);
t = Date.now();
await menu.getByRole('menuitem', { name: 'Mark as unread', exact: true }).click();
out.steps.markUnreadPhone = { phone: await until(phone.page, [CHAT_B], 1, t, 15000), desktop: await until(desktop.page, [CHAT_B], 1, t, 15000) };
await desktop.page.screenshot({ path: join(outDir, 'desktop-marked-unread.png') });
await phone.page.screenshot({ path: join(outDir, 'phone-marked-unread.png') });

// 4. Phone: Edit, Read all.
await phone.page.getByRole('button', { name: 'Edit', exact: true }).click();
await phone.page.waitForTimeout(400);
await phone.page.screenshot({ path: join(outDir, 'phone-edit.png') });
t = Date.now();
await phone.page.getByRole('button', { name: 'Read all', exact: true }).click();
out.steps.readAllPhone = { phone: await until(phone.page, [], 0, t, 15000), desktop: await until(desktop.page, [], 0, t, 15000) };
await phone.page.waitForTimeout(400);
await phone.page.screenshot({ path: join(outDir, 'phone-after-read-all.png') });

// 5. A marked-unread chat opened on the desktop: is it read again, and is there a divider?
await phone.page.getByRole('button', { name: 'Done', exact: true }).click().catch(() => {});
await desktop.page.locator('.lab-bot-row:visible', { hasText: CHAT_A }).first().click({ button: 'right' });
await desktop.page.getByRole('menuitem', { name: 'Mark as unread', exact: true }).click().catch(e => { out.steps.desktopMarkUnreadOpen = String(e).slice(0, 120); });
await desktop.page.waitForTimeout(1500);
out.steps.afterDesktopMarkUnreadOfOpen = { desktop: await state(desktop.page), phone: await state(phone.page) };

await desktop.page.waitForTimeout(1000);
out.log = { desktop: await desktop.page.evaluate(() => window.__marks.log), phone: await phone.page.evaluate(() => window.__marks.log) };
writeFileSync(join(outDir, 'results.json'), JSON.stringify(out, null, 1));
console.log(JSON.stringify(out.steps, null, 1));
await browser.close();
