// Reading position, arrivals while scrolled up, and unread from the owner's own message. node scripts/audit/im/scroll-unread.mjs <engine> <layout> <addrA>
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';
const CHAT_A = process.env.CHAT_A ?? 'Gummies', CHAT_B = process.env.CHAT_B ?? 'Muffin';
const [engine = 'chromium', layout = 'desktop', addrA] = process.argv.slice(2);
const root = process.cwd();
const { origin } = JSON.parse(execFileSync('pnpm', ['--silent', 'local', 'status', '--json'], { cwd: root, encoding: 'utf8' }));
const pw = createRequire(join(root, 'packages/agent-remote-lab/package.json'))('@playwright/test');
const phone = layout === 'phone';
const browser = await pw[engine].launch({ headless: true });
const context = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true } : { viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
const out = {};
const scroller = () => page.evaluate(() => { const c = [...document.querySelectorAll('.lab-timeline-scroll')].find(e => e.offsetParent !== null && e.clientHeight > 0); return c ? { fromLatest: Math.round(-c.scrollTop), height: c.scrollHeight, client: c.clientHeight } : null; });
const setScroll = y => page.evaluate(y => { const c = [...document.querySelectorAll('.lab-timeline-scroll')].find(e => e.offsetParent !== null && e.clientHeight > 0); if (c) c.scrollTop = -y; }, y);
const row = name => page.locator('.lab-bot-row:visible', { hasText: name }).first();
const unreadOf = name => page.evaluate(name => [...document.querySelectorAll('.lab-bot-row')].find(r => r.getAttribute('aria-label') === name)?.getAttribute('data-unread') ?? null, name);
const open = async name => { if (phone && !(await row(name).isVisible().catch(() => false))) { await page.goBack(); await page.waitForTimeout(600); } await row(name).click(); await page.waitForTimeout(1500); };
const firstVisibleText = () => page.evaluate(() => { const c = [...document.querySelectorAll('.lab-timeline-scroll')].find(e => e.offsetParent !== null && e.clientHeight > 0); if (!c) return null; const top = c.getBoundingClientRect().top; const e = [...c.querySelectorAll('.agent-timeline-entry')].find(x => x.getBoundingClientRect().bottom > top + 10); return e?.innerText.slice(0, 50) ?? null; });

await page.goto(origin + '/?mode=bot', { waitUntil: 'domcontentloaded' });
await page.locator('.lab-bot-row:visible').first().waitFor();
await page.waitForTimeout(1500);
await open(CHAT_A);
await page.waitForTimeout(2000);
// 1. Scroll up by a screen and a half with the wheel (desktop) or by setting the position (phone), then leave and come back.
if (phone) await setScroll(1300); else { await page.mouse.move(700, 400); for (let i = 0; i < 13; i++) { await page.mouse.wheel(0, -100); await page.waitForTimeout(30); } }
await page.waitForTimeout(800);
out.scrolledUp = { ...(await scroller()), firstVisible: await firstVisibleText() };
await open(CHAT_B);
await page.waitForTimeout(1000);
await open(CHAT_A);
await page.waitForTimeout(1500);
out.afterReturn = { ...(await scroller()), firstVisible: await firstVisibleText() };
await page.screenshot({ path: `.tmp/audit/scroll-${engine}-${layout}-return.png` });
// 2. A reply arrives while scrolled up: does the view move, and is there a way down that says new messages?
if (phone) await setScroll(1300); else { for (let i = 0; i < 13; i++) { await page.mouse.wheel(0, -100); await page.waitForTimeout(30); } }
await page.waitForTimeout(800);
const before = { ...(await scroller()), firstVisible: await firstVisibleText() };
// A word of this run only: a reply an earlier run left in the chat must not count as this one, or the probe leaves before the reply arrives.
const arrival = `ARRIVAL${Date.now().toString(36).toUpperCase()}`;
const sentAt = Date.now();
execFileSync('agent-remote-controller-dev', ['session', 'send', addrA, `Reply with only the word ${arrival}, no tools.`], { cwd: root });
const arrived = await page.waitForFunction(word => [...document.querySelectorAll('.agent-message-assistant')].some(e => e.offsetParent !== null && e.innerText.includes(word)), arrival, { timeout: 60000 }).then(() => true, () => false);
if (!arrived) throw new Error(`The reply ${arrival} never showed in chat A; the unread step would measure a reply that arrived after leaving.`);
out.arrivalShownMs = Date.now() - sentAt;
await page.waitForTimeout(1000);
out.arrivalWhileUp = { before, after: { ...(await scroller()), firstVisible: await firstVisibleText() },
  latestButton: await page.evaluate(() => [...document.querySelectorAll('button')].filter(b => b.offsetParent !== null && /latest|new message|bottom|最新|新消息/i.test((b.getAttribute('aria-label') ?? '') + b.innerText)).map(b => (b.getAttribute('aria-label') ?? '') + '|' + b.innerText.trim())) };
await page.screenshot({ path: `.tmp/audit/scroll-${engine}-${layout}-arrival.png` });
// 3. Unread: read CHAT_A fully, go to CHAT_B, then the owner sends to CHAT_A from another device (the command line).
await setScroll(0); await page.waitForTimeout(1500);
await open(CHAT_B);
if (phone) { await page.goBack(); await page.waitForTimeout(800); }
await page.waitForTimeout(2000);
const unreadBefore = await unreadOf(CHAT_A);
const t = Date.now(); const timeline = [];
execFileSync('agent-remote-controller-dev', ['session', 'send', addrA, `Reply with only the word SECOND${Date.now().toString(36).toUpperCase()}, no tools.`], { cwd: root });
let last = null;
while (Date.now() - t < 40000) {
  const state = `${await unreadOf(CHAT_A)}|${await page.evaluate(name => [...document.querySelectorAll('.lab-bot-row')].find(r => r.getAttribute('aria-label') === name)?.querySelector('.lab-bot-sentence')?.textContent ?? '', CHAT_A)}`;
  if (state !== last) { timeline.push(`${Date.now() - t} ${state}`); last = state; }
  await page.waitForTimeout(100);
}
out.unread = { unreadBefore, timeline };
await page.screenshot({ path: `.tmp/audit/unread-${engine}-${layout}.png` });
console.log(engine, layout, JSON.stringify(out, null, 1));
await browser.close();
