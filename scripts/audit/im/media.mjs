// Media links in a message: node scripts/audit/im/media.mjs <engine> <layout> <chat name> <link text>...
// The chat's last reply holds links to large videos in the workspace (and a broken one). For each link, in a new browser context
// (a first visit, before the service worker controls the page) and again after a reload (the worker controls it), taps the link and
// records every 100 ms the viewer's status text, the <video>'s readyState, currentTime and error, until it plays 1 s or 30 s pass.
// It calls play() (muted) once the element exists, as a tap on the player would.
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const [engine = 'chromium', layout = 'desktop', chat = 'Nest', ...links] = process.argv.slice(2);
const root = process.cwd();
const outDir = `.tmp/audit/media-${engine}-${layout}`; mkdirSync(outDir, { recursive: true });
const { origin } = JSON.parse(execFileSync('pnpm', ['--silent', 'local', 'status', '--json'], { cwd: root, encoding: 'utf8' }));
const pw = createRequire(join(root, 'packages/agent-remote-lab/package.json'))('@playwright/test');
const phone = layout === 'phone';
const browser = await pw[engine].launch({ headless: true });
const context = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true } : { viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
if (process.env.DEBUG) {
  page.on('console', m => { if (m.type() !== 'debug') console.log('  console', m.type(), m.text().slice(0, 200)); });
  context.on('request', r => { if (r.url().includes('__media-stream')) console.log('  request', r.method(), r.url().replace(origin, ''), r.headers().range ?? ''); });
  context.on('response', r => { if (r.url().includes('__media-stream') || r.status() >= 500) console.log('  response', r.url().replace(origin, '').slice(0, 60), r.status(), r.headers()['content-range'] ?? '', r.headers()['content-type'] ?? ''); });
}
const results = [];
const openChat = async () => {
  if (!await page.locator('.lab-bot-conversation:visible').getByRole('button', { name: links[0], exact: true }).count()) await page.locator('.lab-bot-row:visible', { hasText: chat }).first().click({ timeout: 8000 }).catch(() => {});
  await page.locator('.lab-bot-conversation:visible').getByRole('button', { name: links[0], exact: true }).last().waitFor({ timeout: 20000 });
  await page.waitForTimeout(800);
};
const tryLink = async (pass, text) => {
  const controlled = await page.evaluate(() => !!navigator.serviceWorker?.controller);
  const link = page.locator('.lab-bot-conversation:visible').getByRole('button', { name: text, exact: true }).last();
  const t0 = Date.now();
  if (phone) await link.tap(); else await link.click();
  const log = []; let last = ''; let playedAt = null; let calledPlay = false;
  while (Date.now() - t0 < 30000) {
    const s = await page.evaluate(() => {
      const panel = document.querySelector('.agent-file-preview');
      const v = panel?.querySelector('video');
      const status = panel?.querySelector('.agent-file-media-status, .agent-file-message')?.textContent?.trim() ?? null;
      return { open: !!panel, status, video: v ? { rs: v.readyState, t: Math.round(v.currentTime * 10) / 10, paused: v.paused, err: v.error?.code ?? null, src: (v.currentSrc || v.src || '').replace(location.origin, '').slice(0, 40) } : null };
    }).catch(() => null);
    if (s?.video && !calledPlay) { calledPlay = true; await page.evaluate(() => { const v = document.querySelector('.agent-file-preview video'); v.muted = true; void v.play().catch(() => {}); }).catch(() => {}); }
    const key = JSON.stringify({ ...s, video: s?.video ? { ...s.video, t: s.video.t > 0 } : null });
    if (key !== last) { last = key; log.push({ ms: Date.now() - t0, ...s }); }
    if (s?.video && s.video.t >= 1) { playedAt = Date.now() - t0; break; }
    if (s?.status && /cannot|not found|No such|over \d+ MiB|could not|failed|error/i.test(s.status) && Date.now() - t0 > 1500) break;
    await page.waitForTimeout(100);
  }
  await page.screenshot({ path: join(outDir, `${pass}-${text.replace(/\W+/g, '_')}.png`) });
  const r = { pass, link: text, controlled, playedOneSecondMs: playedAt, log };
  results.push(r);
  console.log(pass, text, 'controlled', controlled, 'played 1 s at', playedAt, '\n  ' + log.map(e => `${e.ms}ms ${e.status ?? ''} ${e.video ? JSON.stringify(e.video) : ''}`).join('\n  '));
  const close = page.getByRole('button', { name: /Close file preview/ });
  if (await close.count()) await close.first().click().catch(() => {}); else await page.keyboard.press('Escape');
  await page.waitForTimeout(800);
  results.at(-1).closed = await page.locator('.agent-file-preview').count() === 0;
};
await page.goto(origin + '/?mode=bot', { waitUntil: 'domcontentloaded' });
await openChat();
for (const text of links) await tryLink('first-visit', text);
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForTimeout(1500);
await openChat();
for (const text of links) await tryLink('reloaded', text);
writeFileSync(join(outDir, 'results.json'), JSON.stringify(results, null, 1));
await browser.close();
