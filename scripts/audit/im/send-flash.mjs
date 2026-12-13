// Does the person's own bubble flash when the page swaps the sending copy for the delivered row?
// node scripts/audit/im/send-flash.mjs <engine> <layout> [sleepFirst]
// Samples every animation frame for 4 s after the send: the bubbles that hold this send's word, their text, opacity and position.
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';
const CHAT_A = process.env.CHAT_A ?? 'Gummies';
const [engine = 'chromium', layout = 'phone'] = process.argv.slice(2);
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
const word = `FLASH${Date.now().toString(36).toUpperCase()}`;
const input = page.locator('.lab-bot-conversation:visible [data-testid="prompt-input"]').first();
await input.click(); await input.fill(`Reply with only the word ${word}, no tools.`);
await page.evaluate(w => {
  const frames = []; const start = performance.now();
  const tick = () => {
    const hits = [...document.querySelectorAll('.lab-bot-conversation .agent-message-user')].filter(e => e.offsetParent !== null && e.textContent.includes(w));
    frames.push({ t: Math.round(performance.now() - start), n: hits.length, s: hits.map(e => { const r = e.getBoundingClientRect(); return `${Math.round(r.y)}/${Math.round(r.height)}/${getComputedStyle(e).opacity}/${e.innerText.length}`; }).join(',') });
    if (performance.now() - start < 4000) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  window.__frames = frames;
}, word);
if (phone) await page.locator('.lab-bot-conversation [data-testid="prompt-submit"]:visible').first().click(); else await input.press('Enter');
await page.waitForTimeout(4500);
const frames = await page.evaluate(() => window.__frames);
let last = '';
for (const f of frames) { const k = `${f.n}|${f.s}`; if (k !== last) { console.log(f.t, k); last = k; } }
await browser.close();
