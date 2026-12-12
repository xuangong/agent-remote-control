// Chat switch latency, measured inside the page: node scripts/audit/im/switch.mjs <chromium|webkit> <desktop|phone>
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';
const CHAT_A = process.env.CHAT_A ?? 'Gummies', CHAT_B = process.env.CHAT_B ?? 'Muffin';
const [engine = 'chromium', layout = 'desktop'] = process.argv.slice(2);
const root = process.cwd();
const { origin } = JSON.parse(execFileSync('pnpm', ['--silent', 'local', 'status', '--json'], { cwd: root, encoding: 'utf8' }));
const pw = createRequire(join(root, 'packages/agent-remote-lab/package.json'))('@playwright/test');
const phone = layout === 'phone';
const browser = await pw[engine].launch({ headless: true });
const context = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true } : { viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
await page.goto(origin + '/?mode=bot', { waitUntil: 'domcontentloaded' });
await page.locator('.lab-bot-row:visible').first().waitFor();
await page.waitForTimeout(2000);
// Click a row and time, frame by frame, until the conversation shows that chat's name and visible rows; also time each frame's gap.
const measure = name => page.evaluate(name => new Promise(resolve => {
  const row = [...document.querySelectorAll('.lab-bot-row')].find(r => r.offsetParent !== null && r.getAttribute('aria-label') === name);
  if (!row) return resolve({ error: 'no row ' + name });
  const t0 = performance.now(); const frames = []; let last = t0; let headerAt = null;
  row.click();
  const tick = () => {
    const now = performance.now(); frames.push(Math.round(now - last)); last = now;
    const conv = [...document.querySelectorAll('.lab-bot-conversation')].find(c => c.offsetParent !== null && c.getBoundingClientRect().width > 0);
    const header = conv ? conv.innerText.slice(0, 200) : '';
    if (headerAt === null && header.includes(name)) headerAt = now - t0;
    const rows = conv ? [...conv.querySelectorAll('.agent-timeline-entry')].filter(e => { const b = e.getBoundingClientRect(); return b.height > 0 && b.bottom > 0 && b.top < innerHeight; }) : [];
    const listGone = !phone || ![...document.querySelectorAll('.lab-bot-row')].some(r => { const b = r.getBoundingClientRect(); return b.width > 0 && b.left >= 0 && b.left < innerWidth && r.offsetParent !== null; });
    if (header.includes(name) && rows.length > 0 && listGone) return resolve({ name, headerMs: Math.round(headerAt), rowsMs: Math.round(now - t0), frames: frames.slice(0, 12), longestFrame: Math.max(...frames) });
    if (now - t0 > 30000) return resolve({ name, timeout: true, header, rows: rows.length, listGone });
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  var phone = innerWidth <= 760;
}), name);
const back = async () => { if (!phone) return; await page.goBack(); await page.locator('.lab-bot-row:visible').first().waitFor(); await page.waitForTimeout(800); };
const out = [];
for (const name of [CHAT_A, CHAT_B, CHAT_A, CHAT_B, CHAT_A, CHAT_B]) { out.push(await measure(name)); await page.waitForTimeout(800); await back(); }
// The same device after a reload: both chats are in its device store now.
for (const name of [CHAT_B, CHAT_A]) {
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('.lab-bot-row:visible').first().waitFor();
  await page.waitForTimeout(1500);
  if (phone && !(await page.locator('.lab-bot-row:visible').first().isVisible())) { await page.goBack(); await page.waitForTimeout(800); }
  out.push({ afterReload: true, ...(await measure(name)) });
  await back();
}
console.log(engine, layout, JSON.stringify(out.map(o => ({ n: o.name, r: o.afterReload, h: o.headerMs, rows: o.rowsMs, to: o.timeout, long: o.longestFrame }))));
await browser.close();
