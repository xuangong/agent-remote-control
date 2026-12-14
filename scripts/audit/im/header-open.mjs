// The header's state word as a chat opens (N13): node scripts/audit/im/header-open.mjs <engine> <layout> <chat name>
// In a new browser context, opens the chat and records the header's state, the row's dot and the Details state every 100 ms for 6 s.
// Put the assistant to sleep first (sleep.mjs) to measure the open of a sleeping assistant.
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';
const [engine = 'chromium', layout = 'desktop', name = process.env.CHAT_A ?? 'Gummies'] = process.argv.slice(2);
const root = process.cwd();
const { origin } = JSON.parse(execFileSync('pnpm', ['--silent', 'local', 'status', '--json'], { cwd: root, encoding: 'utf8' }));
const pw = createRequire(join(root, 'packages/agent-remote-lab/package.json'))('@playwright/test');
const phone = layout === 'phone';
const browser = await pw[engine].launch({ headless: true });
const context = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true } : { viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
await page.goto(origin + '/?mode=bot', { waitUntil: 'domcontentloaded' });
const row = page.locator('.lab-bot-row:visible', { hasText: name }).first();
await row.waitFor();
const dot = () => row.locator('img').first().getAttribute('alt', { timeout: 500 }).catch(() => null);
console.log('row before open:', await dot());
const t0 = Date.now();
await row.click();
let last = '';
while (Date.now() - t0 < 6000) {
  const s = await page.evaluate(() => {
    const conv = [...document.querySelectorAll('.lab-bot-conversation')].find(e => e.offsetParent !== null);
    const details = document.querySelector('.lab-bot-details, [aria-label="Details"]');
    return `${conv?.querySelector('header')?.innerText.replace(/\s+/g, ' ').trim() ?? ''} | details: ${details?.innerText.replace(/\s+/g, ' ').slice(0, 60) ?? ''}`;
  }).catch(() => '');
  const line = `${s} | row: ${await dot()}`;
  if (line !== last) { last = line; console.log(`${Date.now() - t0}ms ${line}`); }
  await page.waitForTimeout(100);
}
await browser.close();
