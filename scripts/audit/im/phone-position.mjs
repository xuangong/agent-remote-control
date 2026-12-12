// Gap G1: a phone chat's reading position after leaving it and coming back, scrolled with touch-like wheel input (a script that sets
// scrollTop is reset on the phone layout). node scripts/audit/im/phone-position.mjs <chromium|webkit>
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';
const CHAT_A = process.env.CHAT_A ?? 'Gummies', CHAT_B = process.env.CHAT_B ?? 'Muffin';
const [engine = 'chromium'] = process.argv.slice(2);
const root = process.cwd();
const { origin } = JSON.parse(execFileSync('pnpm', ['--silent', 'local', 'status', '--json'], { cwd: root, encoding: 'utf8' }));
const pw = createRequire(join(root, 'packages/agent-remote-lab/package.json'))('@playwright/test');
const browser = await pw[engine].launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: engine === 'chromium', hasTouch: true });
const page = await context.newPage();
const state = () => page.evaluate(() => {
  const c = [...document.querySelectorAll('.lab-timeline-scroll')].find(e => e.offsetParent !== null && e.clientHeight > 0 && e.getBoundingClientRect().left >= 0 && e.getBoundingClientRect().left < innerWidth);
  if (!c) return null;
  const top = c.getBoundingClientRect().top;
  const first = [...c.querySelectorAll('.agent-timeline-entry')].find(x => x.getBoundingClientRect().bottom > top + 10);
  return { fromLatest: Math.round(-c.scrollTop), firstVisible: first?.innerText.replace(/\s+/g, ' ').slice(0, 50) ?? null };
});
const open = async name => { await page.locator('.lab-bot-row:visible', { hasText: name }).first().click(); await page.waitForTimeout(1500); };
const back = async () => { await page.getByRole('button', { name: /chats/i }).first().click(); await page.waitForTimeout(1000); };
await page.goto(origin + '/?mode=bot', { waitUntil: 'domcontentloaded' });
await page.locator('.lab-bot-row:visible').first().waitFor();
await page.waitForTimeout(1500);
await open(CHAT_A);
await page.mouse.move(195, 400);
for (let i = 0; i < 13; i++) { await page.mouse.wheel(0, -100); await page.waitForTimeout(40); }
await page.waitForTimeout(800);
const scrolled = await state();
await page.screenshot({ path: `.tmp/audit/g1-${engine}-scrolled.png` });
await back(); await open(CHAT_B); await back(); await open(CHAT_A);
await page.waitForTimeout(1000);
const returned = await state();
await page.screenshot({ path: `.tmp/audit/g1-${engine}-returned.png` });
console.log(engine, JSON.stringify({ scrolled, returned }));
await browser.close();
