// Component projects: webkit-desktop, webkit-mobile
import { mkdirSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

// Bot presence on builder states (no Relay): the Chats roster's dot for each state, the conversation header's second line, the reduced-motion rule for the working pulse and
// the delegated-work halo (an online bot whose sub-sessions or subagents work: a breathing ring, still under reduced motion), and a
// bot's status log with its actions. Light and dark, English and Chinese; the project decides Chromium or WebKit and desktop or phone. `PRESENCE_SHOTS=<dir>` also writes screenshots.
const shots = process.env.PRESENCE_SHOTS;
const FIXTURE = '/e2e/fixtures/presence.html';
const WORDS = {
  'en-US': { online: 'Online', dormant: 'Dormant', working: 'Working', needs_you: 'Needs you', offline: 'Offline', reconnecting: 'Reconnecting…',
    missing: 'Offline · Claude was not found on Mac mini, or is switched off', failed: 'Offline · Could not open: the command line did not answer', away: 'Offline · Studio is offline',
    grace: 'Reconnecting… · Laptop is reconnecting', resting: 'Dormant · Resting', delegated: 'Online · 2 sub-sessions working', helped: 'Online · 1 subagent working', prepare: 'Prepare now', retry: 'Retry', release: 'Let it sleep', log: 'Status log' },
  'zh-CN': { online: '在线', dormant: '休眠', working: '忙碌', needs_you: '举手', offline: '离线', reconnecting: '重新连接中',
    missing: '离线 · Mac mini 上找不到 Claude，或已关闭', failed: '离线 · 打开失败：本机命令行没有响应', away: '离线 · Studio离线',
    grace: '重新连接中 · Laptop正在重新连接', resting: '休眠 · 在休息', delegated: '在线 · 2 个子会话在工作', helped: '在线 · 1 个子代理在工作', prepare: '现在准备', retry: '重试', release: '让它休眠', log: '状态记录' },
} as const;
const STATES = { online: 'online', dormant: 'dormant', working: 'working', needs_you: 'needs_you', missing: 'offline', failed: 'offline', away: 'offline', grace: 'offline', resting: 'dormant', delegated: 'online', helped: 'online' } as const;
const BOT = { online: 'Atlas', dormant: 'Reviewer', working: 'Builder', needs_you: 'Scribe', missing: 'Planner', failed: 'Tester', away: 'Courier', grace: 'Runner', resting: 'Sleepy', delegated: 'Mentor', helped: 'Guide' } as const;
const HALO = ['delegated', 'helped'] as const;

const shoot = async (page: Page, name: string) => {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  const kind = (page.viewportSize()?.width ?? 1440) <= 760 ? 'phone' : 'desktop';
  const [language, scheme] = await page.evaluate(() => [document.documentElement.lang.startsWith('zh') ? 'zh' : 'en', matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light']);
  await page.screenshot({ path: `${shots}/${kind}-${language}-${scheme}-${name}.png` });
};

for (const locale of ['en-US', 'zh-CN'] as const) for (const scheme of ['light', 'dark'] as const) {
  test.describe(`${locale} ${scheme}`, () => {
    test.use({ locale, colorScheme: scheme });
    const words = WORDS[locale];

    test('draws one dot on each bot\'s avatar with its words, and no second mark for needs you', async ({ page }) => {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.goto(`${FIXTURE}?view=roster${(page.viewportSize()?.width ?? 1440) <= 760 ? '&compact=1' : ''}`);
      const rows = page.locator('.lab-bot-row');
      await expect(rows).toHaveCount(11);
      for (const id of Object.keys(STATES) as Array<keyof typeof STATES>) {
        const dot = rows.filter({ hasText: BOT[id] }).locator('.orchard-presence-dot');
        await expect(dot).toHaveCount(1);
        await expect(dot).toHaveAttribute('data-presence', STATES[id]);
        const label = await dot.getAttribute('aria-label');
        expect(label, id).toContain(words[id]);
        await expect(dot).toHaveAttribute('title', label!);
      }
      await expect(page.locator('.lab-bot-needs-you')).toHaveCount(0);
      // Only an online bot with work going on for it wears the halo: a ring outside the dot's own edge, in either theme, still under reduced motion.
      await expect(rows.locator('.orchard-presence-dot[data-halo]')).toHaveCount(HALO.length);
      for (const id of HALO) {
        const dot = rows.filter({ hasText: BOT[id] }).locator('.orchard-presence-dot');
        await expect(dot).toHaveAttribute('data-halo', '');
        const { shadows, animation } = await dot.evaluate(node => { const style = getComputedStyle(node); return { shadows: style.boxShadow.split(/,(?![^(]*\))/).length, animation: style.animationName }; });
        expect(shadows, id).toBe(2);
        expect(animation, id).toBe('none');
      }
      // Every offline row carries its reason in the dot's name and in the row's description, whatever its second line keeps.
      for (const id of ['missing', 'failed', 'away', 'grace'] as const) {
        const row = rows.filter({ hasText: BOT[id] });
        expect(await row.getAttribute('aria-description'), id).toContain(words[id]);
      }
      // The Resting tag is the one paused mark: the sleeping bot's sentence does not say it again.
      const sleepy = rows.filter({ hasText: BOT.resting });
      expect(await sleepy.locator('.lab-bot-sentence').innerText()).not.toMatch(/Resting|在休息，需要时/);
      // Working is a ring with a core and needs you a filled disc, so they differ by shape in both themes.
      const look = (id: 'working' | 'needs_you') => rows.filter({ hasText: BOT[id] }).locator('.orchard-presence-dot').evaluate(node => { const style = getComputedStyle(node); return { image: style.backgroundImage !== 'none', border: style.borderTopWidth }; });
      expect(await look('working')).toEqual({ image: true, border: '2px' });
      expect((await look('needs_you')).image).toBe(false);
      // A dot sits inside its avatar's box and every row has the same height: a state change cannot move a row.
      const geometry = await rows.evaluateAll(nodes => nodes.map(row => {
        const avatar = row.querySelector('.orchard-presence-host')!.getBoundingClientRect(), dot = row.querySelector('.orchard-presence-dot')!.getBoundingClientRect();
        return { height: Math.round(row.getBoundingClientRect().height), inside: dot.right <= avatar.right + 3 && dot.bottom <= avatar.bottom + 3 && dot.left >= avatar.left, size: Math.round(dot.width) };
      }));
      expect(new Set(geometry.map(item => item.height)).size).toBe(1);
      expect(geometry.every(item => item.inside)).toBe(true);
      expect(new Set(geometry.map(item => item.size)).size).toBe(1);
      await shoot(page, 'roster');
    });

    test('lists a bot\'s sub-sessions and subagents in one fold that agrees with its header, and opens each kind', async ({ page }) => {
      const fold = locale === 'en-US'
        ? { title: "This session's sub-sessions and subagents", count: '1 sub-session working · 2 subagents ended recently', header: 'Online · 1 sub-session working', groups: ['Sub-sessions', 'Subagents'], earlier: 'Earlier 1' }
        : { title: '这段会话的子会话和子代理', count: '1 个子会话在工作 · 2 个子代理刚结束', header: '在线 · 1 个子会话在工作', groups: ['子会话', '子代理'], earlier: '更早的 1 个' };
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.goto(`${FIXTURE}?view=fold`);
      // The header's words and halo and the fold's count come from the same lists.
      await expect(page.locator('[data-case="fold"] .lab-assistant-sentence')).toHaveText(fold.header);
      await expect(page.locator('[data-case="fold"] .orchard-presence-dot')).toHaveAttribute('data-halo', '');
      const details = page.locator(`details[aria-label="${fold.title}"]`);
      await expect(details.locator('summary')).toContainText(fold.title);
      await expect(details.locator('[data-delegated-count]')).toHaveText(fold.count);
      // Closed, the fold is one line: its title and the counts.
      expect(await details.evaluate(node => (node as HTMLDetailsElement).open)).toBe(false);
      expect(await details.locator('summary').evaluate(node => node.getBoundingClientRect().height)).toBeLessThanOrEqual(40);
      await details.locator('summary').click();
      expect(await details.locator('.agent-child-group').evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label')))).toEqual(fold.groups);
      const [sessions, agents] = [details.locator('.agent-child-group').first(), details.locator('.agent-child-group').nth(1)];
      // At most three rows, each one line: the name, the state word and the time; the rest wait behind Earlier.
      await expect(sessions.locator('[data-sub-session-id]')).toHaveCount(1);
      await expect(agents.locator('[data-child-session-id]')).toHaveCount(2);
      for (const height of await details.locator('.agent-child-group .agent-child-session').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().height))) expect(height).toBeLessThanOrEqual(44);
      await expect(details.locator('.agent-child-group .agent-child-session').first().locator('.agent-child-time')).toBeVisible();
      await expect(details.locator('.agent-child-earlier .orchard-disclosure-button')).toHaveText(fold.earlier);
      // Rows stay inside the fold's width, on a phone too.
      const overflow = await details.evaluate(node => node.scrollWidth - node.clientWidth);
      expect(overflow).toBeLessThanOrEqual(1);
      await shoot(page, 'fold');
      await sessions.locator('[data-sub-session-id="docs"]').click();
      await agents.locator('[data-child-session-id="review"]').click();
      expect(await page.evaluate(() => (window as unknown as { presenceActions: unknown[] }).presenceActions)).toEqual([{ subSession: 'docs' }, { subagent: 'review' }]);
    });

    test('shows a usage pause and automatic retries without a working count or halo', async ({ page }) => {
      await page.goto(`${FIXTURE}?view=fold&paused=1`);
      const details = page.locator('details[data-delegated]');
      await expect(details.locator('[data-delegated-count]')).toHaveText(locale === 'zh-CN'
        ? '1 个子会话等待用量核验 · 2 个子代理刚结束' : '1 sub-session awaiting usage verification · 2 subagents ended recently');
      await expect(page.locator('[data-case="fold"] [data-halo]')).toHaveCount(0);
      await details.locator('summary').click();
      const row = details.locator('[data-sub-session-id="docs"]');
      await expect(row.locator('.agent-child-status')).toHaveText(locale === 'zh-CN'
        ? '等待用量核验，自动重试' : 'Awaiting usage verification · Retrying automatically');
      await expect(details.locator('[data-working]')).toHaveCount(0);
      for (const node of [details.locator('summary'), row, row.locator('.agent-child-status')]) {
        expect(await node.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      }
      await shoot(page, 'usage');
    });

    test('a live sub-session whose turn ended reads idle for how long in the fold, and neither the fold nor the header counts it as working', async ({ page }) => {
      const want = locale === 'en-US'
        ? { title: "This session's sub-sessions and subagents", count: '1 sub-session ended recently', header: 'Online', word: 'Idle 20 min' }
        : { title: '这段会话的子会话和子代理', count: '1 个子会话刚结束', header: '在线', word: '空闲 20 min' };
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.goto(`${FIXTURE}?view=fold&idle=1`);
      await expect(page.locator('[data-case="fold"] .lab-assistant-sentence')).toHaveText(want.header);
      await expect(page.locator('[data-case="fold"] .orchard-presence-dot')).not.toHaveAttribute('data-halo', '');
      const details = page.locator(`details[aria-label="${want.title}"]`);
      await expect(details.locator('[data-delegated-count]')).toHaveText(want.count);
      await expect(details.locator('summary')).not.toHaveAttribute('data-working', '');
      await details.locator('summary').click();
      const row = details.locator('[data-sub-session-id="docs"]');
      await expect(row.locator('.agent-child-status')).toHaveText(want.word);
      await expect(row).not.toHaveAttribute('data-working', '');
      await shoot(page, 'fold-idle');
    });

    test('shows no fold at all when nothing works or ended in the last half hour', async ({ page }) => {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.goto(`${FIXTURE}?view=fold&quiet=1`);
      await expect(page.locator('[data-case="fold"]')).toBeVisible();
      await expect(page.locator('.agent-child-sessions')).toHaveCount(0);
      await expect(page.getByText(locale === 'en-US' ? 'None working now' : '现在没有在工作的')).toHaveCount(0);
    });

    test('says the presence word on the header\'s second line, with the reason in the tooltip', async ({ page }) => {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.goto(`${FIXTURE}?view=header`);
      for (const id of Object.keys(STATES) as Array<keyof typeof STATES>) {
        const header = page.locator(`[data-case="${id}"]`);
        const line = header.locator('.lab-assistant-sentence');
        await expect(line).toHaveAttribute('data-presence', STATES[id]);
        // The tooltip carries the whole text (state, reason, Resting mark); the line carries the word.
        await expect(line).toHaveAttribute('title', words[id].replace(/^(Online|Dormant|Working|Needs you|在线|休眠|忙碌|举手)$/, '$1'));
        // The line says what works for an online bot after its word; an offline reason stays in the tooltip.
        const lineText = id === 'grace' ? words.reconnecting : id === 'resting' ? words.resting : ['missing', 'failed', 'away'].includes(id) ? words.offline : words[id];
        await expect(line).toHaveText(lineText);
        await expect(header.locator('.orchard-presence-dot')).toHaveAttribute('data-presence', STATES[id]);
      }
      await shoot(page, 'header');
    });
  });
}

test.describe('motion', () => {
  const dot = (page: Page) => page.locator('.lab-bot-row').filter({ hasText: 'Builder' }).locator('.orchard-presence-dot');
  test('pulses the working dot while motion is allowed, and holds still under reduced motion', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.goto(`${FIXTURE}?view=roster`);
    await expect(dot(page)).toHaveAttribute('data-pulse', '');
    // The pulse is a ring on ::after; the dot itself never animates.
    expect(await dot(page).evaluate(node => [getComputedStyle(node, '::after').animationName, getComputedStyle(node).animationName])).toEqual(['orchard-presence-pulse', 'none']);
    // Only the working dot moves.
    expect(await page.locator('.lab-bot-row').filter({ hasText: 'Atlas' }).locator('.orchard-presence-dot').evaluate(node => getComputedStyle(node, '::after').animationName)).toBe('none');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(dot(page)).not.toHaveAttribute('data-pulse', '');
    expect(await dot(page).evaluate(node => getComputedStyle(node, '::after').animationName)).toBe('none');
  });
  test('breathes the halo of an online bot with work going on for it, softer than the pulse, and keeps it as a still ring under reduced motion', async ({ page }) => {
    const halo = page.locator('.lab-bot-row').filter({ hasText: 'Mentor' }).locator('.orchard-presence-dot');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.goto(`${FIXTURE}?view=roster`);
    await expect(halo).toHaveAttribute('data-breathe', '');
    expect(await halo.evaluate(node => getComputedStyle(node, '::after').animationName)).toBe('orchard-presence-breathe');
    // Slower than working's pulse, so the two never read as the same thing.
    const seconds = (value: string) => parseFloat(value) * (value.endsWith('ms') ? 0.001 : 1);
    const duration = (node: Element) => getComputedStyle(node, '::after').animationDuration;
    expect(seconds(await halo.evaluate(duration))).toBeGreaterThan(seconds(await dot(page).evaluate(duration)));
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(halo).not.toHaveAttribute('data-breathe', '');
    await expect(halo).toHaveAttribute('data-halo', '');
    expect(await halo.evaluate(node => [getComputedStyle(node, '::after').animationName, getComputedStyle(node).boxShadow.split(/,(?![^(]*\))/).length])).toEqual(['none', 2]);
  });
});

for (const locale of ['en-US', 'zh-CN'] as const) {
  test.describe(`status log ${locale}`, () => {
    test.use({ locale });
    const words = WORDS[locale];
    const open = async (page: Page, state: string) => {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.goto(`${FIXTURE}?view=details&state=${state}&width=${(page.viewportSize()?.width ?? 1440) <= 760 ? 360 : 380}`);
      await expect(page.getByRole('heading', { name: words.log })).toBeVisible();
    };
    const actions = (page: Page) => page.evaluate(() => (window as unknown as { presenceActions: unknown[] }).presenceActions);

    test('shows the cause of an abnormal state, the history with the abnormal change marked, and retries', async ({ page }) => {
      await open(page, 'abnormal');
      const now = page.locator('.lab-status-now-line');
      await expect(now).toContainText(locale === 'en-US' ? 'Could not open: the command line did not answer' : '打开失败：本机命令行没有响应');
      const steps = page.locator('.lab-status-step');
      await expect(steps).toHaveCount(0);
      await page.locator('.lab-status-history-toggle button').click();
      await expect(steps).toHaveCount(3);
      await expect(steps.first()).toHaveAttribute('data-abnormal', 'offline');
      expect(await steps.first().evaluate(node => getComputedStyle(node).backgroundColor)).not.toBe(await steps.nth(1).evaluate(node => getComputedStyle(node).backgroundColor));
      await shoot(page, 'status-log-abnormal');
      await steps.first().locator('.lab-status-incident').click();
      expect(await actions(page)).toEqual([{ incident: 'inc-abc12345' }]);
      await page.locator('[data-presence-action="retry"]').click();
      await expect(page.locator('[data-presence-action="release"]')).toHaveText(words.release);
      await expect(page.locator('[data-presence-action="retry"]')).toHaveCount(0);
      expect(await actions(page)).toEqual([{ incident: 'inc-abc12345' }, { action: 'retry' }]);
      await shoot(page, 'status-log-after-retry');
    });

    test('offers a dormant bot Prepare now and an online bot Let it sleep', async ({ page }) => {
      await open(page, 'dormant');
      await expect(page.locator('[data-presence-action="prepare"]')).toHaveText(words.prepare);
      await shoot(page, 'status-log-dormant');
      await page.locator('[data-presence-action="prepare"]').click();
      await expect(page.locator('.lab-status-now-line .lab-status-chip')).toHaveAttribute('data-presence', 'online');
      await expect(page.locator('[data-presence-action="release"]')).toBeVisible();
      await page.locator('[data-presence-action="release"]').click();
      await expect(page.locator('[data-presence-action="prepare"]')).toBeVisible();
      expect(await actions(page)).toEqual([{ action: 'prepare' }, { action: 'release' }]);
    });
  });
}
