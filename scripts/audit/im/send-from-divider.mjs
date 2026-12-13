// An own send from a chat opened at its New messages divider: node scripts/audit/im/send-from-divider.mjs <engine> <layout>
// Chat A must have an unread reply longer than a screen (send one from the command line first). Opens A, reads where it opened, sends,
// and reads the position at 0.3, 1 and 3 s: an IM app shows the person's own message at the bottom.
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';
const CHAT_A = process.env.CHAT_A ?? 'Gummies';
const [engine = 'chromium', layout = 'desktop'] = process.argv.slice(2);
const root = process.cwd();
const { origin } = JSON.parse(execFileSync('pnpm', ['--silent', 'local', 'status', '--json'], { cwd: root, encoding: 'utf8' }));
const pw = createRequire(join(root, 'packages/agent-remote-lab/package.json'))('@playwright/test');
const phone = layout === 'phone';
const browser = await pw[engine].launch({ headless: true });
const context = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true } : { viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
const position = () => page.evaluate(() => {
  const c = [...document.querySelectorAll('.lab-timeline-scroll')].find(e => e.offsetParent !== null && e.clientHeight > 0);
  const pill = [...document.querySelectorAll('button')].find(b => b.offsetParent !== null && /latest/i.test((b.getAttribute('aria-label') ?? '') + b.innerText));
  return { fromLatest: c ? Math.round(-c.scrollTop) : null, divider: !!document.querySelector('.agent-unread-divider'), pill: pill ? pill.innerText.replace(/\s+/g, ' ').trim() : null };
});
await page.goto(origin + '/?mode=bot', { waitUntil: 'domcontentloaded' });
await page.locator('.lab-bot-row:visible').first().waitFor();
await page.waitForTimeout(1500);
const unread = await page.locator('.lab-bot-row:visible', { hasText: CHAT_A }).first().getAttribute('data-unread');
await page.locator('.lab-bot-row:visible', { hasText: CHAT_A }).first().click();
await page.waitForTimeout(2500);
const out = { engine, layout, unread, opened: await position() };
const input = page.locator('.lab-bot-conversation:visible [data-testid="prompt-input"]').first();
const word = `MINE${Date.now().toString(36).toUpperCase()}`;
await input.click(); await input.fill(`Reply with only the word ${word}, no tools.`);
if (phone) await page.locator('.lab-bot-conversation [data-testid="prompt-submit"]:visible').first().click(); else await input.press('Enter');
for (const ms of [300, 700, 2000]) { await page.waitForTimeout(ms); out[`after${ms}`] = await position(); }
await page.screenshot({ path: `.tmp/audit/send-from-divider-${engine}-${layout}.png` });
console.log(JSON.stringify(out));
await browser.close();
