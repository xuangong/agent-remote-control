// The background-work line: node scripts/audit/im/bgline.mjs <engine> <layout>
// Asks chat A (a Claude assistant) to start a 40-second shell command in the background and reply at once. Records every 250 ms the
// line above the composer, the conversation header, the chat's row and any other working mark, from the send until the line goes.
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const CHAT_A = process.env.CHAT_A ?? 'Gummies';
const [engine = 'chromium', layout = 'desktop'] = process.argv.slice(2);
const root = process.cwd();
const outDir = `.tmp/audit/bgline-${engine}-${layout}`; mkdirSync(outDir, { recursive: true });
const { origin } = JSON.parse(execFileSync('pnpm', ['--silent', 'local', 'status', '--json'], { cwd: root, encoding: 'utf8' }));
const pw = createRequire(join(root, 'packages/agent-remote-lab/package.json'))('@playwright/test');
const phone = layout === 'phone';
const browser = await pw[engine].launch({ headless: true });
const context = await browser.newContext({ ...(process.env.LOCALE ? { locale: process.env.LOCALE } : {}), ...(phone ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true } : { viewport: { width: 1440, height: 900 } }) });
await context.addInitScript(name => {
  const log = []; let last = '';
  const visible = e => e.offsetParent !== null;
  const read = () => {
    const conv = [...document.querySelectorAll('.lab-bot-conversation')].find(visible);
    const line = conv?.querySelector('.agent-background-line');
    const row = [...document.querySelectorAll('.lab-bot-row')].find(r => r.getAttribute('aria-label') === name);
    return JSON.stringify({
      line: line ? line.innerText.replace(/\s+/g, ' ').trim() : null,
      lineOpen: line?.querySelector('details')?.open ?? line?.open ?? null,
      header: conv?.querySelector('header')?.innerText.replace(/\s+/g, ' ').slice(0, 100) ?? null,
      row: row ? `${row.getAttribute('data-state') ?? ''} ${row.innerText.replace(/\s+/g, ' ').slice(0, 80)}` : null,
      working: [...(conv?.querySelectorAll('[class*="working"], [class*="Working"], [aria-busy="true"]') ?? [])].filter(visible).map(e => e.className.toString().slice(0, 40) + ':' + e.innerText.replace(/\s+/g, ' ').slice(0, 30)).slice(0, 4),
      approval: !!conv?.querySelector('[class*="approval"], [data-approval]'),
    });
  };
  setInterval(() => { const s = read(); if (s !== last) { last = s; log.push({ t: Math.round(performance.now()), ...JSON.parse(s) }); } }, 250);
  window.__bg = { log, now: () => performance.now() };
}, CHAT_A);
const page = await context.newPage();
await page.goto(origin + '/?mode=bot', { waitUntil: 'domcontentloaded' });
await page.locator('.lab-bot-row:visible', { hasText: CHAT_A }).first().click();
await page.waitForTimeout(2500);
const input = page.locator('.lab-bot-conversation:visible [data-testid="prompt-input"]').first();
const word = `BG${Date.now().toString(36).toUpperCase()}`;
const sentAt = await page.evaluate(() => Math.round(window.__bg.now()));
await input.click(); await input.fill(`Use the Bash tool with run_in_background set to true to run the command "sleep 40 && echo ${word}DONE". Do not wait for it. Then reply with only the word ${word}.`);
if (phone) await page.locator('.lab-bot-conversation [data-testid="prompt-submit"]:visible').first().click(); else await input.press('Enter');
const out = { engine, layout, sentAt };
out.lineShownMs = await page.locator('.lab-bot-conversation:visible .agent-background-line').first().waitFor({ timeout: 60000 }).then(async () => Math.round(await page.evaluate(() => window.__bg.now())) - sentAt, () => null);
await page.waitForTimeout(3000);
await page.screenshot({ path: join(outDir, '1-line.png') });
await page.locator('.lab-bot-conversation:visible .agent-background-line summary').first().click().catch(() => {});
await page.waitForTimeout(600);
await page.screenshot({ path: join(outDir, '2-line-open.png') });
out.lineGoneMs = await page.locator('.lab-bot-conversation:visible .agent-background-line').first().waitFor({ state: 'detached', timeout: 120000 }).then(async () => Math.round(await page.evaluate(() => window.__bg.now())) - sentAt, () => null);
await page.waitForTimeout(3000);
await page.screenshot({ path: join(outDir, '3-after.png') });
out.log = await page.evaluate(() => window.__bg.log);
writeFileSync(join(outDir, 'results.json'), JSON.stringify(out, null, 1));
console.log(JSON.stringify({ lineShownMs: out.lineShownMs, lineGoneMs: out.lineGoneMs }));
console.log(out.log.map(e => `${e.t - sentAt}ms line=${e.line} | hdr=${e.header} | row=${e.row} | work=${e.working.join(',')} appr=${e.approval}`).join('\n'));
await browser.close();
