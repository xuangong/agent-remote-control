// Gap G2: history beyond the first page. Opens a long chat on a new device, then scrolls up with the wheel until no older rows come,
// timing each page and recording jumps of the first visible row. node scripts/audit/im/history.mjs <chromium|webkit> <desktop|phone> <name>
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';
const [engine = 'chromium', layout = 'desktop', name = process.env.CHAT_B ?? 'Muffin'] = process.argv.slice(2);
const root = process.cwd();
const { origin } = JSON.parse(execFileSync('pnpm', ['--silent', 'local', 'status', '--json'], { cwd: root, encoding: 'utf8' }));
const pw = createRequire(join(root, 'packages/agent-remote-lab/package.json'))('@playwright/test');
const phone = layout === 'phone';
const browser = await pw[engine].launch({ headless: true });
const context = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: engine === 'chromium', hasTouch: true } : { viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
const state = () => page.evaluate(() => {
  const c = [...document.querySelectorAll('.lab-timeline-scroll')].find(e => e.offsetParent !== null && e.clientHeight > 0 && e.getBoundingClientRect().left >= 0 && e.getBoundingClientRect().left < innerWidth);
  if (!c) return null;
  const top = c.getBoundingClientRect().top;
  const entries = [...c.querySelectorAll('.agent-timeline-entry')];
  const first = entries.find(x => x.getBoundingClientRect().bottom > top + 10);
  return { entries: entries.length, height: c.scrollHeight, aboveTop: Math.round(c.scrollHeight - c.clientHeight + c.scrollTop), firstVisible: first?.innerText.replace(/\s+/g, ' ').slice(0, 40) ?? null, firstTop: first ? Math.round(first.getBoundingClientRect().top) : null, text: c.innerText.slice(0, 120).replace(/\s+/g, ' ') };
});
await page.goto(origin + '/?mode=bot', { waitUntil: 'domcontentloaded' });
await page.locator('.lab-bot-row:visible').first().waitFor();
await page.waitForTimeout(1500);
await page.locator('.lab-bot-row:visible', { hasText: name }).first().click();
await page.waitForTimeout(2500);
const pages = []; let last = await state(); const start = Date.now(); let idle = 0;
await page.mouse.move(phone ? 195 : 700, 400);
while (Date.now() - start < 60000 && idle < 25) {
  await page.mouse.wheel(0, -1500);
  await page.waitForTimeout(150);
  const now = await state();
  if (now.entries !== last.entries) { pages.push({ ms: Date.now() - start, entries: now.entries, firstVisibleBefore: last.firstVisible, firstVisibleAfter: now.firstVisible, aboveTop: now.aboveTop }); idle = 0; } else if (now.aboveTop <= 2) idle++;
  last = now;
}
await page.screenshot({ path: `.tmp/audit/g2-${engine}-${layout}-top.png` });
console.log(engine, layout, JSON.stringify({ pages, end: last }));
await browser.close();
