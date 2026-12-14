// Where a link's viewer opens in a bot's chat (N18): CHAT=<name> node scripts/audit/im/viewer.mjs <engine> <layout> <link text>
// Taps the link, reports each file viewer's box and the element that hides it, then tries Back to chats (phone) or another row
// (desktop) and reports whether the page still answers.
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';
const [engine = 'chromium', layout = 'desktop', link = 'Small mp4'] = process.argv.slice(2);
const root = process.cwd();
const { origin } = JSON.parse(execFileSync('pnpm', ['--silent', 'local', 'status', '--json'], { cwd: root, encoding: 'utf8' }));
const pw = createRequire(join(root, 'packages/agent-remote-lab/package.json'))('@playwright/test');
const phone = layout === 'phone';
const browser = await pw[engine].launch({ headless: true });
const page = await (await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true } : { viewport: { width: 1440, height: 900 } })).newPage();
await page.goto(origin + '/?mode=bot');
await page.locator('.lab-bot-row:visible', { hasText: process.env.CHAT ?? 'Nest' }).first().click();
const button = page.locator('.lab-bot-conversation:visible').getByRole('button', { name: link, exact: true }).last();
await button.waitFor();
if (phone) await button.tap(); else await button.click();
await page.waitForTimeout(2500);
console.log(JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('.agent-file-preview')].map(d => {
  const r = d.getBoundingClientRect();
  let hiddenBy = null; for (let e = d; e; e = e.parentElement) if (e.hidden || getComputedStyle(e).display === 'none' || getComputedStyle(e).visibility === 'hidden') { hiddenBy = `${e.tagName}.${e.className.toString().slice(0, 60)}`; break; }
  return { open: d.open, rect: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)], hiddenBy, text: d.innerText.replace(/\s+/g, ' ').slice(0, 160) };
}))));
const tryTap = phone
  ? page.getByRole('button', { name: 'Chats' }).first().tap({ timeout: 3000 })
  : page.locator('.lab-bot-row:visible', { hasText: 'Pudding' }).first().click({ timeout: 3000 });
await tryTap.then(() => console.log('tap went through'), e => console.log('tap failed:', String(e).split('\n').slice(0, 6).join(' / ')));
if (phone) {
  const box = await page.locator('.lab-bot-back').first().boundingBox();
  console.log('back box', JSON.stringify(box), 'modal open:', await page.evaluate(() => !!document.querySelector('dialog:modal')));
  if (box) await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
}
await page.waitForTimeout(800);
console.log('header after:', await page.locator('.lab-bot-conversation:visible header').first().innerText({ timeout: 1000 }).catch(() => 'none'), '| rows visible:', await page.locator('.lab-bot-row:visible').count());
await page.screenshot({ path: `.tmp/audit/viewer-${engine}-${layout}.png` });
await browser.close();
