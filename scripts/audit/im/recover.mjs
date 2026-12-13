// Recovery after a Controller kill mid-reply: node scripts/audit/im/recover.mjs <engine> <layout>
// Chat A is open and a reply streams; the probe kills the instance's Controller (which stops the local site too: the runner closes
// with it), runs `pnpm local up --no-build`, and records what the page says every 250 ms until it is live again, then sends turn 2.
// The page is never reloaded. Locally the CLI goes with the Controller's process group, so the case where the CLI outlives the
// Controller (E54) is not reproduced here.
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const CHAT_A = process.env.CHAT_A ?? 'Gummies';
const [engine = 'chromium', layout = 'desktop'] = process.argv.slice(2);
const root = process.cwd();
const outDir = `.tmp/audit/recover-${engine}-${layout}`; mkdirSync(outDir, { recursive: true });
const status = JSON.parse(execFileSync('pnpm', ['--silent', 'local', 'status', '--json'], { cwd: root, encoding: 'utf8' }));
const pw = createRequire(join(root, 'packages/agent-remote-lab/package.json'))('@playwright/test');
const phone = layout === 'phone';
const browser = await pw[engine].launch({ headless: true });
const context = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true } : { viewport: { width: 1440, height: 900 } });
await context.addInitScript(() => {
  const log = []; let last = '';
  const visible = e => e.offsetParent !== null;
  const read = () => {
    const conv = [...document.querySelectorAll('.lab-bot-conversation')].find(visible);
    const header = conv?.querySelector('header')?.innerText.replace(/\s+/g, ' ').slice(0, 120) ?? null;
    const notes = [...document.querySelectorAll('[role="status"], [role="alert"], .lab-connection, .agent-banner')].filter(visible).map(e => e.innerText.replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 6);
    const composer = [...document.querySelectorAll('[data-testid="prompt-input"], [role="textbox"][aria-label="Message"]')].find(visible);
    const editable = composer ? composer.getAttribute('contenteditable') !== 'false' && !composer.closest('[aria-disabled="true"], [disabled]') : null;
    const lastAssistant = [...(conv?.querySelectorAll('.agent-message-assistant') ?? [])].filter(visible).at(-1)?.innerText.slice(-60) ?? null;
    const working = !!conv?.querySelector('.agent-working, [data-working="true"], .agent-timeline-working');
    return JSON.stringify({ title: document.title, header, notes, editable, working, lastAssistant });
  };
  setInterval(() => { const s = read(); if (s !== last) { last = s; log.push({ t: Math.round(performance.now()), ...JSON.parse(s) }); } }, 250);
  window.__recover = { log, now: () => performance.now() };
});
const page = await context.newPage();
const out = { engine, layout };
await page.goto(status.origin + '/?mode=bot', { waitUntil: 'domcontentloaded' });
await page.locator('.lab-bot-row:visible', { hasText: CHAT_A }).first().click();
await page.waitForTimeout(2500);
const input = page.locator('.lab-bot-conversation:visible [data-testid="prompt-input"]').first();
const word = `QUARTZ${Date.now().toString(36).toUpperCase()}`;
await input.click(); await input.fill(`Without using any tools, write a story of about 600 words about a lighthouse keeper, numbered by paragraph, and end with the word ${word}.`);
if (phone) await page.locator('.lab-bot-conversation [data-testid="prompt-submit"]:visible').first().click(); else await input.press('Enter');
// The reply streams: some story text is on the page.
await page.waitForFunction(() => /keeper|lighthouse/i.test([...document.querySelectorAll('.agent-message-assistant')].filter(e => e.offsetParent !== null).at(-1)?.innerText ?? ''), undefined, { timeout: 60000 });
await page.waitForTimeout(1500);
await page.screenshot({ path: join(outDir, '1-streaming.png') });
const pageNow = () => page.evaluate(() => Math.round(window.__recover.now()));
out.killAt = await pageNow();
const pid = status.build.controllerPid;
const command = execFileSync('ps', ['-ww', '-o', 'command=', '-p', String(pid)], { encoding: 'utf8' });
if (!command.includes(join(root, 'packages/agent-controller/dist/cli.js'))) throw new Error(`pid ${pid} is not this instance's Controller: ${command}`);
process.kill(pid, 'SIGKILL');
await page.waitForTimeout(3000);
await page.screenshot({ path: join(outDir, '2-down.png') });
out.upStartAt = await pageNow();
execFileSync('pnpm', ['local', 'up', '--no-build'], { cwd: root, stdio: 'ignore' });
out.upDoneAt = await pageNow();
// Live again: the composer takes text and the page no longer says it is offline or reconnecting.
const liveFrom = Date.now();
let live = false;
while (Date.now() - liveFrom < 60000) {
  const s = await page.evaluate(() => window.__recover.log.at(-1));
  if (s?.editable && !/network|reconnect|offline|controlled by another|connecting/i.test(JSON.stringify([s.header, s.notes]))) { live = true; break; }
  await page.waitForTimeout(250);
}
out.liveAfterUpMs = live ? Date.now() - liveFrom : null;
await page.screenshot({ path: join(outDir, '3-back.png') });
// Turn 2 without a reload.
const after = `AFTER${Date.now().toString(36).toUpperCase()}`;
const sentAt = Date.now();
await input.click(); await input.fill(`Reply with only the word ${after}, no tools.`);
if (phone) await page.locator('.lab-bot-conversation [data-testid="prompt-submit"]:visible').first().click(); else await input.press('Enter');
out.turn2 = {};
out.turn2.bubbleMs = await page.waitForFunction(w => [...document.querySelectorAll('.agent-message-user')].some(e => e.offsetParent !== null && e.innerText.includes(w)), after, { timeout: 10000 }).then(() => Date.now() - sentAt, () => null);
out.turn2.replyMs = await page.waitForFunction(w => [...document.querySelectorAll('.agent-message-assistant')].some(e => e.offsetParent !== null && e.innerText.includes(w)), after, { timeout: 90000 }).then(() => Date.now() - sentAt, () => null);
await page.waitForTimeout(1500);
out.turn2.userBubbles = await page.locator('.agent-message-user:visible', { hasText: after }).count();
out.turn2.notSent = await page.getByText('Not sent').count();
await page.screenshot({ path: join(outDir, '4-turn2.png') });
out.log = await page.evaluate(() => window.__recover.log);
writeFileSync(join(outDir, 'results.json'), JSON.stringify(out, null, 1));
const { log, ...summary } = out;
console.log(JSON.stringify(summary, null, 1));
console.log(log.filter(e => e.t >= out.killAt - 500).map(e => `${e.t - out.killAt}ms ${e.title} | ${e.header} | ${e.notes.join(' / ')} | edit=${e.editable} work=${e.working}`).join('\n'));
await browser.close();
