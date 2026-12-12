// Return to the app after it was frozen in the background (iOS suspends a PWA), and a cold start on a 4x slower CPU.
// node scripts/audit/im/resume.mjs <addrA>
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';
const CHAT_A = process.env.CHAT_A ?? 'Gummies', CHAT_B = process.env.CHAT_B ?? 'Muffin';
const [addrA] = process.argv.slice(2);
const root = process.cwd();
const { origin } = JSON.parse(execFileSync('pnpm', ['--silent', 'local', 'status', '--json'], { cwd: root, encoding: 'utf8' }));
const { chromium } = createRequire(join(root, 'packages/agent-remote-lab/package.json'))('@playwright/test');
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
const page = await context.newPage();
const cdp = await context.newCDPSession(page);
const out = {};
const row = name => page.locator('.lab-bot-row:visible', { hasText: name }).first();
// Cold start on a slow CPU: the list, then the first chat's rows.
await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
let t = Date.now();
await page.goto(origin + '/?mode=bot', { waitUntil: 'domcontentloaded' });
await row(CHAT_A).waitFor();
out.cpu4xColdListMs = Date.now() - t;
await row(CHAT_A).click();
await page.locator('.lab-bot-conversation .agent-timeline-entry:visible').first().waitFor({ timeout: 60000 });
await page.waitForTimeout(3000);
t = Date.now();
await page.reload({ waitUntil: 'domcontentloaded' });
await page.locator('.lab-bot-conversation .agent-timeline-entry:visible').first().waitFor({ timeout: 60000 });
out.cpu4xWarmReopenRowsMs = Date.now() - t;
out.cpu4xLongTasks = await page.evaluate(() => performance.getEntriesByType('navigation')[0].domInteractive);
await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
await page.waitForTimeout(2000);
// Freeze the page as iOS does with a backgrounded PWA, let a reply arrive, then resume.
await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
await cdp.send('Page.setWebLifecycleState', { state: 'frozen' });
execFileSync('agent-remote-controller-dev', ['session', 'send', addrA, 'Reply with only the word RESUMED, no tools.'], { cwd: root });
await new Promise(r => setTimeout(r, 25000));
t = Date.now();
await cdp.send('Page.setWebLifecycleState', { state: 'active' });
const states = []; let last = null;
while (Date.now() - t < 30000) {
  const text = await page.evaluate(() => { const c = [...document.querySelectorAll('.lab-bot-conversation')].find(e => e.offsetParent !== null); const h = c?.innerText.slice(0, 80).replace(/\s+/g, ' '); const has = [...document.querySelectorAll('.agent-message-assistant')].some(e => e.offsetParent !== null && e.innerText.includes('RESUMED')); return `${has ? 'REPLY' : 'no reply'} | ${h}`; }).catch(e => 'eval failed');
  if (text !== last) { states.push(`${Date.now() - t} ${text}`); last = text; }
  if (text.startsWith('REPLY')) break;
  await page.waitForTimeout(100);
}
out.resumeAfterFreeze = states;
await page.screenshot({ path: '.tmp/audit/resume.png' });
console.log(JSON.stringify(out, null, 1));
await browser.close();
