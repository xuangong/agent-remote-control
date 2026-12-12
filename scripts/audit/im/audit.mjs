// IM audit probe: node scripts/audit/im/audit.mjs <chromium|webkit> <desktop|phone> <out-dir>
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const CHAT_A = process.env.CHAT_A ?? 'Gummies', CHAT_B = process.env.CHAT_B ?? 'Muffin';

const [engine = 'chromium', layout = 'desktop', outDir = '.tmp/audit/run'] = process.argv.slice(2);
const only = (process.env.STEPS ?? 'open,switch,send,unread,offline,history,search').split(',');
mkdirSync(outDir, { recursive: true });
const root = process.cwd();
const { origin } = JSON.parse(execFileSync('pnpm', ['--silent', 'local', 'status', '--json'], { cwd: root, encoding: 'utf8' }));
const pw = createRequire(join(root, 'packages/agent-remote-lab/package.json'))('@playwright/test');
const phone = layout === 'phone';
const browser = await pw[engine].launch({ headless: true });
const context = await browser.newContext(phone
  ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: engine !== 'firefox', hasTouch: true, ...(process.env.VIDEO ? { recordVideo: { dir: outDir, size: { width: 390, height: 844 } } } : {}) }
  : { viewport: { width: 1440, height: 900 }, ...(process.env.VIDEO ? { recordVideo: { dir: outDir, size: { width: 1440, height: 900 } } } : {}) });
const results = { engine, layout, steps: {} };
const log = (step, data) => { results.steps[step] = { ...(results.steps[step] ?? {}), ...data }; console.log(step, JSON.stringify(data)); };
const shot = (page, name) => page.screenshot({ path: join(outDir, `${name}.png`) });
const cli = (...args) => JSON.parse(execFileSync('agent-remote-controller-dev', args, { cwd: root, encoding: 'utf8' }));

// In-page recorder: the first time a selector appears, and scroll jumps of the conversation scroller.
await context.addInitScript(([noTick, noObs]) => {
  const seen = {}; const watched = new Set(); const jumps = [];
  const check = () => { for (const s of watched) if (!(s in seen) && document.querySelector(s)) seen[s] = performance.now(); };
  if (!noObs) new MutationObserver(check).observe(document, { subtree: true, childList: true, attributes: true }); else setInterval(check, 50);
  let scroller = null, last = null;
  const findScroller = () => {
    const entry = [...document.querySelectorAll('.lab-bot-conversation .agent-timeline-entry')].find(e => e.offsetParent !== null);
    let el = entry?.parentElement;
    while (el && !(el.scrollHeight > el.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(el).overflowY))) el = el.parentElement;
    return el;
  };
  const tick = () => {
    const s = findScroller();
    if (s !== scroller) { scroller = s; last = s ? s.scrollTop : null; }
    if (s) {
      const gap = -s.scrollTop;
      if (last !== null && Math.abs(s.scrollTop - last) > 40) jumps.push({ t: Math.round(performance.now()), from: Math.round(last), to: Math.round(s.scrollTop), gap: Math.round(gap) });
      last = s.scrollTop;
    }
    requestAnimationFrame(tick);
  };
  if (!noTick) requestAnimationFrame(tick);
  window.__audit = {
    watch: s => { watched.add(s); delete seen[s]; check(); },
    seen: s => seen[s],
    now: () => performance.now(),
    jumps: () => jumps.splice(0),
    // The timeline scroller is column-reverse: scrollTop 0 is the latest row, negative values go up.
    scroll: () => { const s = findScroller(); return s ? { fromLatest: Math.round(-s.scrollTop), aboveTop: Math.round(s.scrollHeight - s.clientHeight + s.scrollTop), height: s.scrollHeight } : null; },
    scrollBy: dy => { const s = findScroller(); if (s) s.scrollTop += dy; return s?.scrollTop; },
    scrollTo: y => { const s = findScroller(); if (s) s.scrollTop = y; return s?.scrollTop; },
  };
}, [!!process.env.NOTICK, !!process.env.NOOBS]);

const page = await context.newPage();
const startWall = Date.now();
const consoleErrors = [];
const wsLog = [];
page.on('websocket', ws => { wsLog.push({ t: Date.now(), ev: 'open ' + ws.url().slice(-60) }); ws.on('close', () => wsLog.push({ t: Date.now(), ev: 'close' }));
  ws.on('framesent', f => { const p = String(f.payload); const m = p.match(/"type":"(send_message|subscribe[a-z_]*|attach[a-z_]*|open[a-z_]*)"/); if (m) wsLog.push({ t: Date.now(), ev: 'sent ' + m[1] }); });
  ws.on('framereceived', f => { const p = String(f.payload); const m = p.match(/"type":"(command_acknowledged|command_rejected|error|subscribed|session_opened|agent_update)"/); if (m) wsLog.push({ t: Date.now(), ev: 'recv ' + m[1] + ' ' + p.slice(0, 0) }); }); });
page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 200)); });
const ENTRY = '.lab-bot-conversation .agent-timeline-entry';
const ROW = '.lab-bot-row';
const waitSeen = (sel, timeout = 30000) => page.waitForFunction(s => window.__audit.seen(s) !== undefined, sel, { timeout, polling: 50 }).then(() => page.evaluate(s => window.__audit.seen(s), sel));
const navStart = () => page.evaluate(() => performance.getEntriesByType('navigation')[0].responseEnd);
const rowByName = name => page.locator(`${ROW}:visible`, { hasText: name }).first();
const backToList = async () => { if (phone) { const back = page.getByRole('button', { name: /back|chats/i }).first(); if (await back.isVisible().catch(() => false)) await back.click(); else await page.goBack(); await page.locator(`${ROW}:visible`).first().waitFor(); } };

async function openApp(label) {
  await page.addInitScript(() => {});
  await page.goto(origin + '/?mode=bot', { waitUntil: 'domcontentloaded' });
  await page.evaluate(s => window.__audit.watch(s), `${ROW}`);
  const listAt = await waitSeen(ROW);
  const docEnd = await navStart();
  log(label, { listRowsMs: Math.round(listAt - docEnd), listFromNavMs: Math.round(listAt) });
}

const lastEntryText = () => page.evaluate(() => [...document.querySelectorAll('.lab-bot-conversation .agent-timeline-entry')].filter(e => e.offsetParent !== null).at(-1)?.innerText.slice(0, 80) ?? null);
async function openChat(name, label) {
  await page.evaluate(s => window.__audit.watch(s), ENTRY);
  const before = await lastEntryText();
  await page.evaluate(() => window.__audit.watch('.lab-bot-conversation [data-testid="prompt-input"]'));
  const t0 = await page.evaluate(() => window.__audit.now());
  log(label, { clickAtWall: Date.now() - startWall });
  await rowByName(name).click();
  let rowAt = await waitSeen(ENTRY).catch(() => null);
  if (before !== null && rowAt !== null && rowAt < t0 + 1) {
    // The conversation was already mounted: wait for the other chat's rows to replace the previous ones.
    rowAt = await page.waitForFunction(b => { const t = [...document.querySelectorAll('.lab-bot-conversation .agent-timeline-entry')].filter(e => e.offsetParent !== null).at(-1)?.innerText.slice(0, 80) ?? null; return t !== null && t !== b; }, before, { timeout: 15000, polling: 'raf' })
      .then(() => page.evaluate(() => window.__audit.now()), () => null);
  }
  await page.waitForTimeout(2500);
  const jumps = await page.evaluate(() => window.__audit.jumps());
  const scroll = await page.evaluate(() => window.__audit.scroll());
  const composerAt = await page.evaluate(() => window.__audit.seen('.lab-bot-conversation [data-testid="prompt-input"]'));
  log(label, { firstRowMs: rowAt === null ? 'timeout' : Math.round(rowAt - t0), composerMs: composerAt === undefined ? 'none' : Math.round(composerAt - t0), jumpsAfterOpen: jumps, scroll });
  return t0;
}

const statusTexts = () => page.evaluate(() => {
  const users = [...document.querySelectorAll('.lab-bot-conversation .agent-message-user')].filter(e => e.offsetParent !== null);
  const last = users.at(-1)?.closest('.agent-timeline-entry') ?? users.at(-1);
  return last ? last.innerText.replace(/\s+/g, ' ').slice(-120) : null;
});

try {
  await openApp('cold-load');
  await shot(page, '01-list');
  const names = await page.locator(`${ROW}:visible`).evaluateAll(rows => rows.map(r => ({ name: r.getAttribute('aria-label'), place: r.getAttribute('data-bot-place'), unread: r.getAttribute('data-unread') })));
  log('roster', { names });
  const [A, B] = [CHAT_A, CHAT_B];

  if (only.includes('open')) {
    await openChat(A, 'open-A-cold');
    await shot(page, '02-open-A');
    // Warm reopen: reload the page with the device store filled.
    const reloadT = Date.now();
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.evaluate(s => window.__audit.watch(s), ENTRY);
    const at = await waitSeen(ENTRY, 30000).catch(() => null);
    const docEnd = await navStart();
    await page.waitForTimeout(2500);
    log('reload-on-A', { url: page.url(), firstRowAfterDocMs: at === null ? 'none (reload does not reopen chat)' : Math.round(at - docEnd), firstRowFromNavMs: at === null ? null : Math.round(at), wallMs: Date.now() - reloadT, jumps: await page.evaluate(() => window.__audit.jumps()), scroll: await page.evaluate(() => window.__audit.scroll()) });
    await shot(page, '03-reload');
  }

  if (only.includes('open')) {
    // Reopen five times: the first row after the document arrives, and long tasks before it.
    const samples = [];
    for (let i = 0; i < 5; i++) {
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.evaluate(s => window.__audit.watch(s), ENTRY);
      const at = await waitSeen(ENTRY, 30000).catch(() => null);
      samples.push(at === null ? null : Math.round(at - await navStart()));
    }
    const sorted = samples.filter(x => x !== null).sort((a, b) => a - b);
    log('reopen-x5', { samples, median: sorted[Math.floor(sorted.length / 2)] });
  }

  if (only.includes('switch')) {
    await backToList();
    if (!(await rowByName(A).isVisible())) await openApp('reopen-list');
    await openChat(A, 'switch-to-A');
    await backToList();
    await openChat(B, 'switch-to-B');
    const before = await page.evaluate(() => window.__audit.scrollBy(-600));
    await page.waitForTimeout(500);
    const kept = await page.evaluate(() => window.__audit.scroll());
    await backToList();
    await openChat(A, 'switch-back-A');
    await backToList();
    await openChat(B, 'switch-back-B');
    log('switch-back-B', { scrolledUpTo: kept, restoredTo: await page.evaluate(() => window.__audit.scroll()) });
    await shot(page, '04-switch-back-B');
  }

  if (only.includes('send')) {
    await backToList();
    await openChat(A, 'send-open');
    const input = page.locator('.lab-bot-conversation [data-testid="prompt-input"]:visible').first();
    await input.click();
    const word = `PING${Math.floor(Math.random() * 900 + 100)}`;
    await input.fill(`Reply with only the word ${word}, no tools.`);
    await page.evaluate(() => window.__audit.watch('.lab-bot-conversation .agent-message-user'));
    const usersBefore = await page.locator('.lab-bot-conversation .agent-message-user:visible').count();
    const assistantsBefore = await page.locator('.lab-bot-conversation .agent-message-assistant:visible').count();
    const t0 = await page.evaluate(() => window.__audit.now());
    const wall0 = Date.now();
    if (phone) await page.locator('.lab-bot-conversation [data-testid="prompt-submit"]:visible').first().click(); else await input.press('Enter');
    await page.waitForFunction(n => [...document.querySelectorAll('.lab-bot-conversation .agent-message-user')].filter(e => e.offsetParent !== null).length > n, usersBefore, { timeout: 10000, polling: 'raf' });
    const shownMs = Math.round((await page.evaluate(() => window.__audit.now())) - t0);
    const states = []; let lastText = null; let replyMs = null; let workingRowMs = null; let toolbarWorkingMs = null;
    while (Date.now() - wall0 < 90000) {
      const text = await statusTexts();
      if (text !== lastText) { states.push({ ms: Date.now() - wall0, text }); lastText = text; }
      if (workingRowMs === null && await rowByName(A).getAttribute('data-state', { timeout: 100 }).then(s => s === 'working').catch(() => false)) workingRowMs = Date.now() - wall0;
      if (toolbarWorkingMs === null && await page.locator('.lab-bot-conversation:visible').first().innerText({ timeout: 100 }).then(t => /is working|working ·|typing|thinking/i.test(t)).catch(() => false)) toolbarWorkingMs = Date.now() - wall0;
      if (await page.locator('.lab-bot-conversation .agent-message-assistant:visible').count() > assistantsBefore && await page.locator('.lab-bot-conversation .agent-message-assistant:visible').last().innerText({ timeout: 100 }).then(t => t.includes(word))) { replyMs = Date.now() - wall0; break; }
      await page.waitForTimeout(100);
    }
    await page.waitForTimeout(1500);
    states.push({ ms: Date.now() - wall0, text: await statusTexts() });
    log('send', { ws: wsLog.filter(w => w.t >= wall0 - 3000).map(w => `${w.t - wall0} ${w.ev}`).filter((x, i, a) => a.indexOf(x) === i).slice(0, 40), bubbleShownMs: shownMs, replyMs, workingRowMs, toolbarWorkingMs, states, jumps: await page.evaluate(() => window.__audit.jumps()), scroll: await page.evaluate(() => window.__audit.scroll()) });
    await shot(page, '05-sent');
  }

  if (only.includes('send2')) {
    // A second send in the same chat, its runtime now resident.
    const input = page.locator('.lab-bot-conversation [data-testid="prompt-input"]:visible').first();
    const word = `PONG${Math.floor(Math.random() * 900 + 100)}`;
    await input.click(); await input.fill(`Reply with only the word ${word}, no tools.`);
    const wall0 = Date.now(); const states = []; let lastText = null; let replyMs = null;
    if (phone) await page.locator('.lab-bot-conversation [data-testid="prompt-submit"]:visible').first().click(); else await input.press('Enter');
    while (Date.now() - wall0 < 90000) {
      const text = await statusTexts();
      if (text !== lastText) { states.push({ ms: Date.now() - wall0, text }); lastText = text; }
      if (await page.locator('.lab-bot-conversation .agent-message-assistant:visible').last().innerText({ timeout: 100 }).then(t => t.includes(word)).catch(() => false)) { replyMs = Date.now() - wall0; break; }
      await page.waitForTimeout(100);
    }
    log('send2', { replyMs, states });
    await shot(page, '05b-sent2');
  }

  if (only.includes('unread')) {
    await backToList();
    await openChat(B, 'unread-open-B');
    await backToList();
    const address = process.env.ADDR_A;
    if (address) {
      const title0 = await page.title();
      const t = Date.now();
      execFileSync('agent-remote-controller-dev', ['session', 'send', address, 'Reply with only the word UNREAD, no tools.'], { cwd: root });
      let workingMs = null, unreadMs = null, title = null, appBadge = null;
      while (Date.now() - t < 90000) {
        const row = rowByName(A);
        if (workingMs === null && (await row.getAttribute('data-state', { timeout: 100 }).catch(() => null)) === 'working') workingMs = Date.now() - t;
        if (unreadMs === null && (await row.getAttribute('data-unread', { timeout: 100 }).catch(() => null))) { unreadMs = Date.now() - t; title = await page.title(); break; }
        await page.waitForTimeout(100);
      }
      await page.waitForTimeout(1000);
      const order = await page.locator(`${ROW}:visible`).evaluateAll(rows => rows.map(r => r.getAttribute('aria-label')));
      log('unread', { remoteSendToWorkingMs: workingMs, remoteSendToUnreadDotMs: unreadMs, titleBefore: title0, titleAfter: title, listOrderAfter: order, sentence: await rowByName(A).innerText() });
      await shot(page, '06-unread');
      await openChat(A, 'open-unread-A');
      log('open-unread-A', { firstUnreadMarker: await page.locator('.agent-unread-divider, .lab-first-unread').count(), unreadAfterOpen: await rowByName(A).getAttribute('data-unread', { timeout: 300 }).catch(() => 'n/a') });
      await shot(page, '07-open-unread');
    }
  }

  if (only.includes('offline')) {
    await backToList();
    await openChat(A, 'offline-open');
    await context.setOffline(true);
    // A real phone losing network: the socket closes without a FIN. setOffline drops new requests; dispatch the events the page listens for.
    await page.evaluate(() => window.dispatchEvent(new Event('offline')));
    const t = Date.now(); let offlineLabelMs = null, label = null;
    while (Date.now() - t < 20000) {
      const text = await page.locator('body').innerText();
      const m = text.match(/(waiting for network|offline|reconnect|connecting|no connection|not connected|离线|连接)[^\n]{0,60}/i);
      if (m) { offlineLabelMs = Date.now() - t; label = m[0]; break; }
      await page.waitForTimeout(200);
    }
    await shot(page, '08-offline');
    const input = page.locator('.lab-bot-conversation [data-testid="prompt-input"]:visible').first();
    const word = `OFF${Math.floor(Math.random() * 900 + 100)}`;
    let composerState = 'enabled';
    if (await input.isDisabled().catch(() => true)) composerState = 'disabled';
    else { await input.fill(`Reply with only the word ${word}, no tools.`); if (phone) await page.locator('.lab-bot-conversation [data-testid="prompt-submit"]:visible').first().click(); else await input.press('Enter'); }
    await page.waitForTimeout(3000);
    const offlineBubble = await statusTexts();
    await shot(page, '09-offline-sent');
    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    const t2 = Date.now(); let deliveredMs = null, labelGoneMs = null, replyMs = null;
    while (Date.now() - t2 < 120000) {
      const text = await page.locator('body').innerText();
      if (labelGoneMs === null && !/(waiting for network|offline|reconnecting|no connection|not connected)/i.test(text)) labelGoneMs = Date.now() - t2;
      const st = await statusTexts();
      if (deliveredMs === null && st && !/not sent|sending|queued|waiting|没发出去|发送中/i.test(st)) deliveredMs = Date.now() - t2;
      if (await page.locator('.lab-bot-conversation .agent-message-assistant:visible').last().innerText({ timeout: 100 }).then(x => x.includes(word)).catch(() => false)) { replyMs = Date.now() - t2; break; }
      await page.waitForTimeout(200);
    }
    log('offline', { offlineLabelMs, label, composerState, offlineBubble, onlineToLabelGoneMs: labelGoneMs, onlineToDeliveredMs: deliveredMs, onlineToReplyMs: replyMs, finalBubble: await statusTexts() });
    await shot(page, '10-online-again');
  }

  if (only.includes('history')) {
    await backToList();
    await openChat(A, 'history-open');
    const start = await page.evaluate(() => window.__audit.scroll());
    const entries0 = await page.locator(ENTRY).count();
    const t = Date.now();
    for (let i = 0; i < 40; i++) { await page.evaluate(() => window.__audit.scrollTo(0)); await page.waitForTimeout(150); }
    const entries1 = await page.locator(ENTRY).count();
    log('history', { start, entriesBefore: entries0, entriesAfterTopScrolls: entries1, ms: Date.now() - t, jumps: await page.evaluate(() => window.__audit.jumps()).then(j => j.length), end: await page.evaluate(() => window.__audit.scroll()) });
    await shot(page, '11-history-top');
  }

  if (only.includes('search')) {
    await backToList();
    const term = process.env.SEARCH_TERM ?? 'birds';
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+K' : 'Control+K');
    await page.waitForTimeout(500);
    let opened = await page.getByRole('dialog').isVisible().catch(() => false);
    if (!opened) { await page.getByRole('button', { name: 'Search' }).first().click().catch(() => {}); await page.waitForTimeout(500); }
    const box = page.locator('.lab-command-input:visible, input[type="search"]:visible').first();
    const filled = await box.fill(term, { timeout: 3000 }).then(() => true, () => false);
    const t = Date.now(); let hitMs = null;
    while (Date.now() - t < 5000) {
      if (await page.getByRole('dialog').innerText({ timeout: 200 }).then(x => x.includes(term)).catch(() => false)) { hitMs = Date.now() - t; break; }
      await page.waitForTimeout(100);
    }
    log('search', { filled, hitMs });
    const found = await page.getByRole('dialog').innerText().catch(() => page.locator('body').innerText());
    log('search', { term, found: found.replace(/\s+/g, ' ').slice(0, 400) });
    await shot(page, '12-search');
  }
} catch (error) {
  log('error', { message: String(error).slice(0, 500) });
  await shot(page, 'error').catch(() => {});
} finally {
  results.consoleErrors = consoleErrors.slice(0, 20);
  writeFileSync(join(outDir, 'results.json'), JSON.stringify(results, null, 2));
  await browser.close();
}
