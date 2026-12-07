import { expect, test, type Page } from '@playwright/test';

// An open page that only waits costs no layout or paint for decoration. Every animation that loops on a visible element animates
// only transform and opacity (the compositor plays those), a small fixed number of them loop at once, no SVG SMIL animation exists,
// and Chromium's layout count stays near zero while the page sits still. Pages: a working conversation with its bot's status line,
// and the bot roster with every presence state (the working pulse and the delegated-work halo among them).
const PAGES = {
  conversation: '/e2e/fixtures/assistant-conversation.html?mode=concise&pending=none',
  roster: '/e2e/fixtures/presence.html?view=roster',
} as const;
const READY = { conversation: '.agent-turn', roster: '.lab-bot-row' } as const;
/** Keyframe members that are not animated properties. */
const KEYFRAME_META = new Set(['offset', 'computedOffset', 'easing', 'composite']);
const COMPOSITED = new Set(['transform', 'opacity', 'translate', 'rotate', 'scale']);
/** The loops a busy page may show at once: a working avatar's bob, its typing dots, a spinner, the presence pulses and halos of a roster. */
const MAX_LOOPS = 24;
/** Layouts per second over a still second; a frame-driven decoration gives about 60. */
const MAX_LAYOUTS_PER_SECOND = 5;

async function open(page: Page, name: keyof typeof PAGES) {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto(PAGES[name]);
  await page.locator(READY[name]).first().waitFor();
  // One-shot entrances (the mark's glance, a row's arrival) finish before the page counts as idle.
  await page.waitForFunction(() => document.getAnimations().every(animation => animation.effect?.getTiming().iterations === Infinity || animation.playState !== 'running'), undefined, { timeout: 10_000 });
}

/** Each running loop on an element with a box inside the viewport, with the properties its keyframes animate. */
function visibleLoops(page: Page) {
  return page.evaluate(meta => {
    const skip = new Set(meta);
    return document.getAnimations().flatMap(animation => {
      const effect = animation.effect as KeyframeEffect | null;
      if (!effect || animation.playState !== 'running' || effect.getTiming().iterations !== Infinity || !effect.target) return [];
      const box = effect.target.getBoundingClientRect();
      if (box.width === 0 || box.height === 0 || box.bottom < 0 || box.right < 0 || box.top > innerHeight || box.left > innerWidth) return [];
      const name = (animation as CSSAnimation).animationName ?? 'script';
      const properties = [...new Set(effect.getKeyframes().flatMap(frame => Object.keys(frame).filter(key => !skip.has(key))))];
      return [{ name: `${name} on ${effect.target.className}${effect.pseudoElement ?? ''}`, properties }];
    });
  }, [...KEYFRAME_META]);
}

for (const name of Object.keys(PAGES) as Array<keyof typeof PAGES>) {
  test(`${name}: loops animate only transform and opacity, few at once, and no SMIL`, async ({ page }) => {
    await open(page, name);
    const loops = await visibleLoops(page);
    expect(loops.filter(loop => loop.properties.some(property => !COMPOSITED.has(property)))).toEqual([]);
    expect(loops.length).toBeLessThanOrEqual(MAX_LOOPS);
    expect(await page.locator('animate, animateTransform, animateMotion').count()).toBe(0);
  });

  test(`${name}: a still page lays out at most ${MAX_LAYOUTS_PER_SECOND} times a second`, async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'The layout count comes from the Chrome DevTools protocol.');
    await open(page, name);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Performance.enable');
    const layouts = async () => (await cdp.send('Performance.getMetrics')).metrics.find(metric => metric.name === 'LayoutCount')!.value;
    const before = await layouts();
    await page.waitForTimeout(2000);
    expect((await layouts() - before) / 2).toBeLessThanOrEqual(MAX_LAYOUTS_PER_SECOND);
  });
}
