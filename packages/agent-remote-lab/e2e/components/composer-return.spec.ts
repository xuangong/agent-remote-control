// Component projects: orchard-phone-webkit, webkit-desktop
import { expect, test, type Page } from '@playwright/test';

const editor = (page: Page) => page.locator('.ProseMirror');
const breaks = async (page: Page) => ((await editor(page).textContent()) ?? '').split('\n').length - 1;
const sent = (page: Page) => page.evaluate(() => (window as unknown as { sent: string[] }).sent);
/** ProseMirror replays an iOS Enter 200 ms after its keydown when no DOM change took it; a second line break would land by then. */
const pastReplay = (page: Page) => page.waitForTimeout(400);

/** The caret and the first line both show inside the field: no line scrolled away, no jump. */
async function caretAndFirstLineVisible(page: Page) {
  return editor(page).evaluate((node: HTMLElement) => {
    const box = node.getBoundingClientRect();
    const range = document.getSelection()!.getRangeAt(0).cloneRange();
    const caret = range.getClientRects()[0] ?? (range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement!).getBoundingClientRect();
    const first = document.createRange(); first.setStart(node.firstChild!, 0); first.setEnd(node.firstChild!, 1);
    const line = first.getBoundingClientRect();
    const inside = (rect: DOMRect) => rect.top >= box.top - 1 && rect.bottom <= box.bottom + 1;
    return { caret: inside(caret), firstLine: inside(line) };
  });
}

async function openWith(page: Page, text: string) {
  await page.goto('/e2e/fixtures/composer-return.html');
  await editor(page).tap();
  await page.keyboard.insertText(text);
  await expect(editor(page)).toHaveText(text);
  // Leave the caret in the text, where typing on the phone leaves it: after insertText the selection is on the editor element,
  // where WebKit takes no paragraph input for Return and only ProseMirror's replay would give the line break.
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowRight');
  expect(await page.evaluate(() => getSelection()!.anchorNode?.nodeName)).toBe('#text');
}

/** Safari's pinyin keyboard: the composition grows and is replaced by the chosen candidate. */
async function commitCandidate(page: Page, candidate: string) {
  await editor(page).evaluate((node: HTMLElement) => node.dispatchEvent(new CompositionEvent('compositionstart', { data: '', bubbles: true })));
  await page.keyboard.insertText(candidate);
  await editor(page).evaluate((node: HTMLElement, data: string) => node.dispatchEvent(new CompositionEvent('compositionend', { data, bubbles: true })), candidate);
}

test.describe('on the phone', () => {
  test.skip(({ hasTouch }) => !hasTouch, 'the phone keyboard');

  test('one Return is one line break, and the line above stays in view', async ({ page }) => {
    await openWith(page, '键盘上的回车会换两行，比如');
    await page.keyboard.press('Enter');
    await pastReplay(page);
    expect(await breaks(page)).toBe(1);
    expect(await caretAndFirstLineVisible(page)).toEqual({ caret: true, firstLine: true });
    await page.keyboard.press('Enter');
    await pastReplay(page);
    expect(await breaks(page)).toBe(2);
    expect(await sent(page)).toEqual([]);
  });

  test('two quick presses of Return are two line breaks', async ({ page }) => {
    await openWith(page, '键盘');
    await editor(page).evaluate((node: HTMLElement & { presses?: number[] }) => {
      node.presses = [];
      node.addEventListener('beforeinput', event => { if (event.inputType === 'insertParagraph') node.presses!.push(event.timeStamp); }, { capture: true });
    });
    // The second press inside the 400 ms window of the first; each press has its own replay 200 ms after it, the second's past the
    // first's window.
    await page.keyboard.press('Enter');
    await page.waitForTimeout(280);
    await page.keyboard.press('Enter');
    // Each real press shows its line break at once, before its replay.
    expect(await breaks(page)).toBe(2);
    const [first, second] = await editor(page).evaluate((node: HTMLElement & { presses?: number[] }) => node.presses!);
    expect(second! - first!).toBeGreaterThan(200);
    expect(second! - first!).toBeLessThan(400);
    await pastReplay(page);
    expect(await breaks(page)).toBe(2);
    expect(await caretAndFirstLineVisible(page)).toEqual({ caret: true, firstLine: true });
    expect(await sent(page)).toEqual([]);
  });

  for (const pause of [0, 600]) {
    test(`a Return ${pause ? 'a while' : 'right'} after a committed pinyin candidate is one line break`, async ({ page }) => {
      await openWith(page, '键盘');
      await commitCandidate(page, '上');
      if (pause) await page.waitForTimeout(pause);
      await page.keyboard.press('Enter');
      await pastReplay(page);
      expect(await breaks(page)).toBe(1);
      expect(await editor(page).textContent()).toContain('键盘上');
      expect(await sent(page)).toEqual([]);
    });
  }

  test('a Return during composition only commits the candidate', async ({ page }) => {
    await openWith(page, '键盘');
    await editor(page).evaluate((node: HTMLElement) => {
      node.dispatchEvent(new CompositionEvent('compositionstart', { data: '', bubbles: true }));
      // Safari sends the Return that confirms the candidate as keydown 229 while composing, then ends the composition.
      node.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, isComposing: true, bubbles: true, cancelable: true }));
      node.dispatchEvent(new CompositionEvent('compositionend', { data: 'shang', bubbles: true }));
      node.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', keyCode: 13, bubbles: true }));
    });
    await pastReplay(page);
    expect(await breaks(page)).toBe(0);
    expect(await sent(page)).toEqual([]);
  });
});

test.describe('on the desktop', () => {
  test.skip(({ hasTouch }) => hasTouch, 'a hardware keyboard');

  test('Enter sends and Shift+Enter is one line break', async ({ page }) => {
    await page.goto('/e2e/fixtures/composer-return.html');
    await editor(page).click();
    await page.keyboard.insertText('first');
    await page.keyboard.press('Shift+Enter');
    await pastReplay(page);
    expect(await breaks(page)).toBe(1);
    await page.keyboard.insertText('second');
    await page.keyboard.press('Enter');
    await expect.poll(() => sent(page)).toEqual(['first\nsecond']);
  });
});
