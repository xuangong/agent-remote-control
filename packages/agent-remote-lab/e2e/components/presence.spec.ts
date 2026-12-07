// Component projects: webkit-desktop, webkit-mobile
import { mkdirSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

// Bot presence on builder states (no Relay): the Chats roster's dot for each state, the conversation header's second line, the reduced-motion rule for the working pulse, and a
// bot's status log with its actions. Light and dark, English and Chinese; the project decides Chromium or WebKit and desktop or phone. `PRESENCE_SHOTS=<dir>` also writes screenshots.
const shots = process.env.PRESENCE_SHOTS;
const FIXTURE = '/e2e/fixtures/presence.html';
const WORDS = {
  'en-US': { online: 'Online', dormant: 'Dormant', working: 'Working', needs_you: 'Needs you', offline: 'Offline', reconnecting: 'Reconnecting…',
    missing: 'Offline · Claude was not found on Mac mini, or is switched off', failed: 'Offline · Could not open: the command line did not answer', away: 'Offline · Studio is offline',
    grace: 'Reconnecting… · Laptop is reconnecting', resting: 'Dormant · Resting', prepare: 'Prepare now', retry: 'Retry', release: 'Let it sleep', log: 'Status log' },
  'zh-CN': { online: '在线', dormant: '休眠', working: '忙碌', needs_you: '举手', offline: '离线', reconnecting: '重新连接中',
    missing: '离线 · Mac mini 上找不到 Claude，或已关闭', failed: '离线 · 打开失败：本机命令行没有响应', away: '离线 · Studio离线',
    grace: '重新连接中 · Laptop正在重新连接', resting: '休眠 · 在休息', prepare: '现在准备', retry: '重试', release: '让它休眠', log: '状态记录' },
} as const;
const STATES = { online: 'online', dormant: 'dormant', working: 'working', needs_you: 'needs_you', missing: 'offline', failed: 'offline', away: 'offline', grace: 'offline', resting: 'dormant' } as const;
const BOT = { online: 'Atlas', dormant: 'Reviewer', working: 'Builder', needs_you: 'Scribe', missing: 'Planner', failed: 'Tester', away: 'Courier', grace: 'Runner', resting: 'Sleepy' } as const;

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
      await expect(rows).toHaveCount(9);
      for (const id of Object.keys(STATES) as Array<keyof typeof STATES>) {
        const dot = rows.filter({ hasText: BOT[id] }).locator('.orchard-presence-dot');
        await expect(dot).toHaveCount(1);
        await expect(dot).toHaveAttribute('data-presence', STATES[id]);
        const label = await dot.getAttribute('aria-label');
        expect(label, id).toContain(words[id]);
        await expect(dot).toHaveAttribute('title', label!);
      }
      await expect(page.locator('.lab-bot-needs-you')).toHaveCount(0);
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

    test('says the presence word on the header\'s second line, with the reason in the tooltip', async ({ page }) => {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.goto(`${FIXTURE}?view=header`);
      for (const id of Object.keys(STATES) as Array<keyof typeof STATES>) {
        const header = page.locator(`[data-case="${id}"]`);
        const line = header.locator('.lab-assistant-sentence');
        await expect(line).toHaveAttribute('data-presence', STATES[id]);
        // The tooltip carries the whole text (state, reason, Resting mark); the line carries the word.
        await expect(line).toHaveAttribute('title', words[id].replace(/^(Online|Dormant|Working|Needs you|在线|休眠|忙碌|举手)$/, '$1'));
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
    expect(await dot(page).evaluate(node => getComputedStyle(node).animationName)).toBe('orchard-presence-pulse');
    // Only the working dot moves.
    expect(await page.locator('.lab-bot-row').filter({ hasText: 'Atlas' }).locator('.orchard-presence-dot').evaluate(node => getComputedStyle(node).animationName)).toBe('none');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(dot(page)).not.toHaveAttribute('data-pulse', '');
    expect(await dot(page).evaluate(node => getComputedStyle(node).animationName)).toBe('none');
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
