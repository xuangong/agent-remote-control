// Notifications a page shows: node scripts/audit/im/notify.mjs <address of A> [locale]
// Chromium desktop, notifications granted, two tabs of one browser on chat B. Records every notification either tab shows (through
// the service worker or the page) and chat A's row every 250 ms, across three cases sent from the command line:
//   1. a short reply in A (expect one "A finished" in all, with the reply's start);
//   2. A starts a 30-second command in the background and replies at once (expect none at the turn's end, one when the work ends; the
//      row never says done while the work runs);
//   3. tab 1 shows A while a short reply arrives (an IM app reminds no one of a chat they are reading).
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const CHAT_A = process.env.CHAT_A ?? 'Gummies', CHAT_B = process.env.CHAT_B ?? 'Muffin';
const [addrA, locale = 'en-US'] = process.argv.slice(2);
const root = process.cwd();
const outDir = `.tmp/audit/notify-${locale}`; mkdirSync(outDir, { recursive: true });
const { origin } = JSON.parse(execFileSync('pnpm', ['--silent', 'local', 'status', '--json'], { cwd: root, encoding: 'utf8' }));
const pw = createRequire(join(root, 'packages/agent-remote-lab/package.json'))('@playwright/test');
const browser = await pw.chromium.launch({ headless: true, channel: 'chromium' });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale, permissions: ['notifications'] });
await context.addInitScript(name => {
  const notes = []; const rows = []; let lastRow = '';
  window.__notes = notes; window.__rows = rows;
  const record = (via, title, options) => notes.push({ at: Date.now(), via, title, body: options?.body ?? null, tag: options?.tag ?? null, lang: options?.lang ?? null, icon: options?.icon ?? null });
  const show = ServiceWorkerRegistration.prototype.showNotification;
  ServiceWorkerRegistration.prototype.showNotification = function (title, options) { record('worker', title, options); return show.call(this, title, options); };
  const Native = window.Notification;
  window.Notification = class extends Native { constructor(title, options) { record('page', title, options); super(title, options); } };
  Object.defineProperty(window.Notification, 'permission', { get: () => Native.permission });
  window.Notification.requestPermission = Native.requestPermission.bind(Native);
  setInterval(() => {
    const row = [...document.querySelectorAll('.lab-bot-row')].find(r => r.getAttribute('aria-label') === name);
    const conv = [...document.querySelectorAll('.lab-bot-conversation')].find(e => e.offsetParent !== null);
    const s = JSON.stringify({ row: row ? `${row.getAttribute('data-state') ?? ''} ${row.innerText.replace(/\s+/g, ' ').slice(0, 70)}` : null, header: conv?.querySelector('header')?.innerText.replace(/\s+/g, ' ').slice(0, 60) ?? null });
    if (s !== lastRow) { lastRow = s; rows.push({ at: Date.now(), ...JSON.parse(s) }); }
  }, 250);
}, CHAT_A);
await context.grantPermissions(['notifications'], { origin });
const tabs = [await context.newPage(), await context.newPage()];
for (const tab of tabs) {
  await tab.goto(origin + '/?mode=bot', { waitUntil: 'domcontentloaded' });
  await tab.waitForTimeout(2000); await tab.reload({ waitUntil: 'domcontentloaded' });
  await tab.locator('.lab-bot-row:visible', { hasText: CHAT_B }).first().click();
}
await tabs[0].waitForTimeout(3000);
const notice = await tabs[0].locator('[class*="push-off"]').allInnerTexts().catch(() => []);
console.log('push-off notice:', JSON.stringify(notice));
console.log('page:', JSON.stringify(await tabs[0].evaluate(async () => {
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = await reg?.pushManager?.getSubscription().catch(e => String(e));
  return { permission: Notification.permission, controlled: !!navigator.serviceWorker.controller, subscribed: !!sub, endpoint: typeof sub === 'object' && sub ? new URL(sub.endpoint).host : sub ?? null, hidden: document.visibilityState };
})));
// The service worker's own notifications (a push it shows), recorded in the worker.
for (const worker of context.serviceWorkers()) await worker.evaluate(() => {
  self.__notes = []; const show = self.registration.showNotification.bind(self.registration);
  self.registration.showNotification = (title, options) => { self.__notes.push({ at: Date.now(), title, body: options?.body ?? null, tag: options?.tag ?? null }); return show(title, options); };
}).catch(e => console.log('worker hook failed', String(e).slice(0, 80)));
const workerNotes = async () => (await Promise.all(context.serviceWorkers().map(w => w.evaluate(() => self.__notes ?? []).catch(() => [])))).flat();
const send = prompt => { const at = Date.now(); execFileSync('agent-remote-controller-dev', ['session', 'send', addrA, prompt], { encoding: 'utf8' }); return at; };
const collect = async (label, from, until) => {
  const all = [];
  for (const [i, tab] of tabs.entries()) {
    const notes = await tab.evaluate(() => window.__notes); const rows = await tab.evaluate(() => window.__rows);
    for (const n of notes.filter(n => n.at >= from && n.at <= until)) all.push({ tab: i + 1, ms: n.at - from, ...n, at: undefined });
    if (i === 0) console.log(`  ${label} rows (tab 1):\n    ` + rows.filter(r => r.at >= from && r.at <= until).map(r => `${r.at - from}ms ${r.row} | ${r.header}`).join('\n    '));
  }
  for (const n of (await workerNotes()).filter(n => n.at >= from && n.at <= until)) all.push({ tab: 'worker', ms: n.at - from, via: 'push', ...n, at: undefined });
  console.log(`  ${label} notifications: ${all.length}\n    ` + all.map(n => `tab ${n.tab} +${n.ms}ms via ${n.via}: "${n.title}" / "${n.body}" tag=${n.tag} lang=${n.lang}`).join('\n    '));
  return all;
};
const out = {};
let from = send('Without using any tools, reply with one short sentence about tea.');
await tabs[0].waitForTimeout(30000);
out.short = await collect('1 short reply', from, Date.now());
from = send('Use the Bash tool with run_in_background set to true to run the command "sleep 30 && echo NOTIFYDONE". Do not wait for it. Then reply with only the word STARTED.');
await tabs[0].waitForTimeout(75000);
out.background = await collect('2 background work', from, Date.now());
await tabs[0].bringToFront();
await tabs[0].locator('.lab-bot-row:visible', { hasText: CHAT_A }).first().click();
await tabs[0].waitForTimeout(2000);
from = send('Without using any tools, reply with one short sentence about coffee.');
await tabs[0].waitForTimeout(30000);
out.open = await collect('3 chat open in tab 1', from, Date.now());
await tabs[0].screenshot({ path: join(outDir, 'tab1-end.png') });
writeFileSync(join(outDir, 'results.json'), JSON.stringify(out, null, 1));
await browser.close();
