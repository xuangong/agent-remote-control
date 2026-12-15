// A lazy surface whose code does not arrive (item 118): node scripts/audit/im/lazy-surface.mjs <engine> <layout> [link text] [chat]. The
// FilePreview chunk is refused (no service worker), a link in a bot's chat is tapped; expected:
// non-modal card with Retry (and Close), the rest of the page usable; Retry after the network returns opens the viewer.
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';
const [engine, layout, link = 'Small mp4', chat = 'Nori'] = process.argv.slice(2);
const root = process.cwd();
const { origin } = JSON.parse(execFileSync('pnpm', ['--silent', 'local', 'status', '--json'], { cwd: root, encoding: 'utf8' }));
const pw = createRequire(join(root, 'packages/agent-remote-lab/package.json'))('@playwright/test');
const phone = layout === 'phone';
const browser = await pw[engine].launch({ headless: true });
const context = await browser.newContext({ serviceWorkers: 'block', ...(phone ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true } : { viewport: { width: 1440, height: 900 } }) });
let refuse = true;
await context.route(/FilePreview-[^/]+\.js/, route => refuse ? route.abort('internetdisconnected') : route.continue());
const page = await context.newPage();
const tap = l => phone ? l.tap({ timeout: 3000 }) : l.click({ timeout: 3000 });
await page.goto(origin + '/?mode=bot');
await page.locator('.lab-bot-row:visible', { hasText: chat }).first().click();
const button = page.locator('.lab-bot-conversation:visible').getByRole('button', { name: link, exact: true }).last();
await button.waitFor();
await page.waitForTimeout(1500);
const t0 = Date.now();
await tap(button);
const card = page.locator('.agent-surface-card');
await card.waitFor({ timeout: 8000 }).catch(() => {});
const cardMs = Date.now() - t0;
const state = await page.evaluate(() => { const c = document.querySelector('.agent-surface-card'); if (!c) return null; const r = c.getBoundingClientRect(); return { text: c.textContent.replace(/\s+/g, ' ').trim(), rect: [r.x, r.y, r.width, r.height].map(Math.round), modal: !!document.querySelector(':modal'), inert: !!document.querySelector('[inert]'), buttons: [...c.querySelectorAll('button')].map(b => b.textContent.trim()) }; });
await page.screenshot({ path: `.tmp/audit/lazy-${engine}-${layout}-failed.png` });
// The page stays usable: type in the composer.
const composer = page.locator('.lab-bot-conversation:visible [data-testid="prompt-input"]').first();
const usable = await composer.click({ timeout: 2000 }).then(async () => { await page.keyboard.type('x'); return (await composer.textContent())?.includes('x'); }, e => String(e).split('\n')[0]);
await page.keyboard.press('Backspace');
refuse = false;
const r0 = Date.now();
const retried = await tap(card.getByRole('button', { name: /Retry|Try again/ })).then(() => true, e => String(e).split('\n')[0]);
const opened = await page.waitForFunction(() => { const d = document.querySelector('dialog.agent-file-preview[open]'); return !!d && d.getBoundingClientRect().width > 0; }, undefined, { timeout: 8000 }).then(() => Date.now() - r0, () => null);
const cardGone = await card.count() === 0;
await page.screenshot({ path: `.tmp/audit/lazy-${engine}-${layout}-retried.png` });
console.log(JSON.stringify({ engine, layout, cardMs, state, usable, retried, viewerAfterRetryMs: opened, cardGone }));
await browser.close();
