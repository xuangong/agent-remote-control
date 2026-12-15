// Files a conversation produced, opened from a bot's chat (item 122): node scripts/audit/im/files.mjs <engine> <layout> <chat name> <link text>...
// Logs the viewer's state every 50 ms until it settles. WAIT=<ms> waits after the chat opens before the first tap (the N25 slow path).
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';
const [engine, layout, chat = 'Plum', ...links] = process.argv.slice(2);
const root = process.cwd();
const { origin } = JSON.parse(execFileSync('pnpm', ['--silent', 'local', 'status', '--json'], { cwd: root, encoding: 'utf8' }));
const pw = createRequire(join(root, 'packages/agent-remote-lab/package.json'))('@playwright/test');
const phone = layout === 'phone';
const browser = await pw[engine].launch({ headless: true });
const page = await (await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true } : { viewport: { width: 1440, height: 900 } })).newPage();
const tap = l => phone ? l.tap({ timeout: 3000 }) : l.click({ timeout: 3000 });
await page.goto(origin + '/?mode=bot');
await page.locator('.lab-bot-row:visible', { hasText: chat }).first().click();
for (const link of links) {
  const button = page.locator('.lab-bot-conversation:visible').getByRole('button', { name: link, exact: true }).last();
  await button.waitFor({ timeout: 15000 });
  await page.waitForTimeout(Number(process.env.WAIT ?? 0));
  const t0 = Date.now();
  await tap(button);
  let text = '', settled = null;
  while (Date.now() - t0 < 10000) {
    const s = await page.evaluate(() => { const d = document.querySelector('dialog.agent-file-preview[open]'); if (!d) return null; return { busy: d.querySelector('[aria-busy="true"]') !== null, text: d.querySelector('.agent-file-body')?.innerText.replace(/\s+/g, ' ').trim().slice(0, 900) ?? '', buttons: [...d.querySelectorAll('.agent-file-body button')].map(b => b.textContent.trim()) }; });
    const k = JSON.stringify(s); if (k !== globalThis.lastK) { globalThis.lastK = k; console.log('  ', Date.now() - t0, k?.slice(0, 160)); }
    if (s && !s.busy && s.text) { text = s; settled = Date.now() - t0; break; }
    await page.waitForTimeout(50);
  }
  await page.screenshot({ path: `.tmp/audit/files-${engine}-${layout}-${link}.png` });
  console.log(JSON.stringify({ engine, layout, link, settledMs: settled, ...text }));
  await tap(page.getByRole('button', { name: 'Close file preview' })).catch(() => {});
  await page.waitForTimeout(400);
}
await browser.close();
