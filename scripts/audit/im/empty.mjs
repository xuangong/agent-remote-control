// An empty chat: node scripts/audit/im/empty.mjs <engine> <layout> <chat name>
// Opens a chat with no messages and records its row sentence and every text the conversation shows at 0.5 s and 3 s (N6, N16).
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
const [engine = 'chromium', layout = 'desktop', name = 'Nest'] = process.argv.slice(2);
const root = process.cwd();
const outDir = '.tmp/audit/empty'; mkdirSync(outDir, { recursive: true });
const { origin } = JSON.parse(execFileSync('pnpm', ['--silent', 'local', 'status', '--json'], { cwd: root, encoding: 'utf8' }));
const pw = createRequire(join(root, 'packages/agent-remote-lab/package.json'))('@playwright/test');
const phone = layout === 'phone';
const browser = await pw[engine].launch({ headless: true });
const context = await browser.newContext({ ...(process.env.LOCALE ? { locale: process.env.LOCALE } : {}), ...(phone ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true } : { viewport: { width: 1440, height: 900 } }) });
const page = await context.newPage();
await page.goto(origin + '/?mode=bot', { waitUntil: 'domcontentloaded' });
const row = page.locator('.lab-bot-row:visible', { hasText: name }).first();
await row.waitFor().catch(async e => { await page.screenshot({ path: join(outDir, 'no-row.png') }); throw e; });
console.log('row:', (await row.innerText()).replace(/\s+/g, ' '));
await row.click();
for (const wait of [500, 2500]) {
  await page.waitForTimeout(wait);
  const text = await page.locator('.lab-bot-conversation:visible').first().innerText({ timeout: 2000 }).catch(() => '');
  const buttons = await page.locator('.lab-bot-conversation:visible button:visible').allInnerTexts().catch(() => []);
  console.log(`at +${wait}ms text:`, JSON.stringify(text.replace(/\s+/g, ' ').slice(0, 400)), 'buttons:', JSON.stringify(buttons.map(b => b.trim()).filter(Boolean)));
}
await page.screenshot({ path: join(outDir, `empty-${engine}-${layout}.png`) });
await browser.close();
