// The chat list on a new device: each row's presence, sentence and time, read at 0.5 s and 8 s after the first row.
// node scripts/audit/im/rows.mjs <chromium|webkit> <desktop|phone>
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';
const [engine = 'chromium', layout = 'desktop'] = process.argv.slice(2);
const root = process.cwd();
const { origin } = JSON.parse(execFileSync('pnpm', ['--silent', 'local', 'status', '--json'], { cwd: root, encoding: 'utf8' }));
const pw = createRequire(join(root, 'packages/agent-remote-lab/package.json'))('@playwright/test');
const phone = layout === 'phone';
const browser = await pw[engine].launch({ headless: true });
const context = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: engine === 'chromium', hasTouch: true } : { viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
const rows = () => page.locator('.lab-bot-row:visible').evaluateAll(list => list.map(r => `${r.getAttribute('aria-label')} [${r.getAttribute('data-state') ?? ''}${r.getAttribute('data-unread') ? ' unread' : ''}] ${r.innerText.replace(/\s+/g, ' ').slice(0, 60)}`));
await page.goto(origin + '/?mode=bot', { waitUntil: 'domcontentloaded' });
await page.locator('.lab-bot-row:visible').first().waitFor();
await page.waitForTimeout(500);
const early = await rows();
await page.waitForTimeout(7500);
const late = await rows();
await page.screenshot({ path: `.tmp/audit/rows-${engine}-${layout}.png` });
console.log(engine, layout, JSON.stringify({ early, late }, null, 1));
await browser.close();
