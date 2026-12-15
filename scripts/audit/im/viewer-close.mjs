// N18: node scripts/audit/im/viewer-close.mjs <engine> <layout> [link text] [chat]. A link in a bot's chat opens a visible viewer; × closes it,
// the focus goes back to the link, then Back (phone) or another row (desktop) answers.
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';
const [engine, layout, link = 'Small mp4', chat = 'Nori'] = process.argv.slice(2);
const root = process.cwd();
const { origin } = JSON.parse(execFileSync('pnpm', ['--silent', 'local', 'status', '--json'], { cwd: root, encoding: 'utf8' }));
const pw = createRequire(join(root, 'packages/agent-remote-lab/package.json'))('@playwright/test');
const phone = layout === 'phone';
const browser = await pw[engine].launch({ headless: true });
const page = await (await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true } : { viewport: { width: 1440, height: 900 } })).newPage();
const tap = l => phone ? l.tap({ timeout: 3000 }) : l.click({ timeout: 3000 });
await page.goto(origin + '/?mode=bot');
await page.locator('.lab-bot-row:visible', { hasText: chat }).first().click();
const button = page.locator('.lab-bot-conversation:visible').getByRole('button', { name: link, exact: true }).last();
await button.waitFor();
const t0 = Date.now();
await tap(button);
await page.waitForFunction(() => { const d = document.querySelector('dialog.agent-file-preview[open]'); return d && d.getBoundingClientRect().width > 0; }, undefined, { timeout: 5000 }).catch(() => {});
const shown = Date.now() - t0;
const viewer = await page.evaluate(() => { const d = document.querySelector('dialog.agent-file-preview[open]'); if (!d) return null; const r = d.getBoundingClientRect(); const c = d.querySelector('[aria-label="Close file preview"]').getBoundingClientRect(); const top = document.elementFromPoint(c.x + c.width / 2, c.y + c.height / 2); return { rect: [r.x, r.y, r.width, r.height].map(Math.round), closeOnTop: !!top?.closest('[aria-label="Close file preview"]'), modal: d.matches(':modal') }; });
await page.screenshot({ path: `.tmp/audit/n18-${engine}-${layout}-open.png` });
const closed = await tap(page.getByRole('button', { name: 'Close file preview' })).then(() => true, () => false);
await page.waitForTimeout(400);
const focusBack = await button.evaluate(b => b === document.activeElement).catch(() => null);
let after;
if (phone) { const back = await tap(page.locator('.lab-bot-back:visible')).then(() => true, e => String(e).split('\n')[0]); await page.waitForTimeout(600); after = { back, rows: await page.locator('.lab-bot-row:visible').count() }; }
else { const other = await tap(page.locator('.lab-bot-row:visible', { hasText: process.env.OTHER ?? 'Pudding' }).first()).then(() => true, e => String(e).split('\n')[0]); await page.waitForTimeout(600); after = { other, header: (await page.locator('.lab-bot-conversation:visible header').first().innerText({ timeout: 1000 }).catch(() => '')).replace(/\s+/g, ' ') }; }
console.log(JSON.stringify({ engine, layout, shownMs: shown, viewer, closed, focusBack, after }));
await browser.close();
