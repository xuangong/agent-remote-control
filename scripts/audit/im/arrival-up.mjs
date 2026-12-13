// A reply that arrives while the reader is scrolled up: node scripts/audit/im/arrival-up.mjs <engine> <layout> <addrA>
// Opens chat A, scrolls up with the wheel, sends from the command line, and reads every 2 s whether the reply is in the page at all,
// what the Back to latest pill says and how many rows there are; then taps the pill and reads again.
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';
const CHAT_A = process.env.CHAT_A ?? 'Gummies';
const [engine = 'webkit', layout = 'desktop', addrA] = process.argv.slice(2);
const root = process.cwd();
const { origin } = JSON.parse(execFileSync('pnpm', ['--silent', 'local', 'status', '--json'], { cwd: root, encoding: 'utf8' }));
const pw = createRequire(join(root, 'packages/agent-remote-lab/package.json'))('@playwright/test');
const phone = layout === 'phone';
const browser = await pw[engine].launch({ headless: true });
const context = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true } : { viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
await page.goto(origin + '/?mode=bot', { waitUntil: 'domcontentloaded' });
await page.locator('.lab-bot-row:visible', { hasText: CHAT_A }).first().click();
await page.waitForTimeout(3000);
await page.mouse.move(700, 400);
for (let i = 0; i < 13; i++) { await page.mouse.wheel(0, -100); await page.waitForTimeout(30); }
await page.waitForTimeout(800);
const word = `UPARR${Date.now().toString(36).toUpperCase()}`;
const read = () => page.evaluate(w => {
  const c = [...document.querySelectorAll('.lab-timeline-scroll')].find(e => e.offsetParent !== null && e.clientHeight > 0);
  const pill = [...document.querySelectorAll('button')].find(b => b.offsetParent !== null && /latest/i.test((b.getAttribute('aria-label') ?? '') + b.innerText));
  const hits = [...document.querySelectorAll('.agent-message-assistant, .agent-message-user')].filter(e => e.innerText.includes(w));
  return { fromLatest: c ? Math.round(-c.scrollTop) : null, entries: c?.querySelectorAll('.agent-timeline-entry').length, pill: pill?.innerText.replace(/\s+/g, ' ').trim() ?? null,
    inDom: hits.length, visible: hits.filter(e => e.offsetParent !== null).length, row: document.querySelector('.lab-bot-row[aria-label]')?.innerText.replace(/\s+/g, ' ').slice(0, 60) };
}, word);
const t = Date.now();
execFileSync('agent-remote-controller-dev', ['session', 'send', addrA, `Reply with only the word ${word}, no tools.`], { cwd: root });
for (let i = 0; i < 12; i++) { await page.waitForTimeout(2000); console.log(Date.now() - t, JSON.stringify(await read())); }
await page.screenshot({ path: `.tmp/audit/arrival-up-${engine}-${layout}.png` });
const pill = page.locator('button', { hasText: 'Back to latest' }).first();
if (await pill.isVisible().catch(() => false)) { await pill.click(); await page.waitForTimeout(1500); console.log('after pill', JSON.stringify(await read())); }
await page.screenshot({ path: `.tmp/audit/arrival-up-${engine}-${layout}-after-pill.png` });
await browser.close();
