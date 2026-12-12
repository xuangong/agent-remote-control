// First send from a new device: websocket and HTTP traffic with times. node scripts/audit/im/firstsend.mjs <bot name>
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
const CHAT_A = process.env.CHAT_A ?? 'Gummies', CHAT_B = process.env.CHAT_B ?? 'Muffin';
const [name = CHAT_A, delay = '0'] = process.argv.slice(2);
const root = process.cwd();
const { origin } = JSON.parse(execFileSync('pnpm', ['--silent', 'local', 'status', '--json'], { cwd: root, encoding: 'utf8' }));
const { chromium } = createRequire(join(root, 'packages/agent-remote-lab/package.json'))('@playwright/test');
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
const t0 = Date.now(); const events = [];
const at = () => Date.now() - t0;
const brief = p => { const s = typeof p === 'string' ? p : '<binary>'; return s.slice(0, 160); };
page.on('websocket', ws => {
  events.push({ t: at(), ev: 'ws-open', url: ws.url() });
  ws.on('framesent', f => events.push({ t: at(), ev: 'sent', p: brief(f.payload) }));
  ws.on('framereceived', f => events.push({ t: at(), ev: 'recv', p: brief(f.payload) }));
  ws.on('close', () => events.push({ t: at(), ev: 'ws-close', url: ws.url() }));
});
page.on('request', r => { if (!/\.(js|css|png|svg|woff2?)$/.test(r.url())) events.push({ t: at(), ev: 'req', m: r.method(), u: r.url().replace(origin, '').slice(0, 120) }); });
page.on('response', r => { if (!/\.(js|css|png|svg|woff2?)$/.test(r.url())) events.push({ t: at(), ev: 'res', s: r.status(), u: r.url().replace(origin, '').slice(0, 120) }); });
await page.goto(origin + '/?mode=bot', { waitUntil: 'domcontentloaded' });
await page.locator('.lab-bot-row:visible', { hasText: name }).first().click();
events.push({ t: at(), ev: 'clicked chat' });
await page.locator('.lab-bot-conversation .agent-timeline-entry').first().waitFor({ timeout: 30000 }).catch(() => {});
events.push({ t: at(), ev: 'rows shown' });
const input = page.locator('.lab-bot-conversation [data-testid="prompt-input"]:visible').first();
await page.waitForTimeout(Number(delay)); await input.click(); await input.fill('Reply with only the word FIRST, no tools.');
await input.press('Enter');
events.push({ t: at(), ev: 'sent message' });
for (const ms of [1000, 4000, 10000]) { await page.waitForTimeout(ms === 1000 ? 1000 : ms === 4000 ? 3000 : 6000); await page.screenshot({ path: `.tmp/audit/firstsend-${name}-${ms}.png` }); events.push({ t: at(), ev: `shot ${ms}` }); }
await page.waitForFunction(() => !/Sending…/.test(document.querySelector('.lab-bot-conversation')?.innerText ?? ''), undefined, { timeout: 90000, polling: 100 }).catch(() => {});
events.push({ t: at(), ev: 'Sending… gone' });
writeFileSync('.tmp/audit/firstsend.json', JSON.stringify(events, null, 1));
console.log(events.filter(e => /clicked|rows|sent message|gone/.test(e.ev)).map(e => `${e.t} ${e.ev}`).join('\n'));
await browser.close();
