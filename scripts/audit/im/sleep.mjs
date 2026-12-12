// Puts the named assistants to sleep with "Let it sleep" so a following probe measures a first open of a dormant assistant (gap A1).
// node scripts/audit/im/sleep.mjs <name> [name...]
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';
const root = process.cwd();
const { origin } = JSON.parse(execFileSync('pnpm', ['--silent', 'local', 'status', '--json'], { cwd: root, encoding: 'utf8' }));
const { chromium } = createRequire(join(root, 'packages/agent-remote-lab/package.json'))('@playwright/test');
const browser = await chromium.launch({ headless: true });
const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
await page.goto(origin + '/?mode=bot'); await page.locator('main.lab-bot-workspace').waitFor();
for (const name of process.argv.slice(2)) {
  await page.locator('.lab-bot-row:visible', { hasText: name }).first().click();
  const button = page.getByRole('button', { name: 'Let it sleep' }).first();
  const clicked = await button.click({ timeout: 5000 }).then(() => true, () => false);
  await page.waitForTimeout(3000);
  console.log(name, { clicked });
}
console.log(await page.getByRole('navigation', { name: 'Chats' }).ariaSnapshot());
await browser.close();
