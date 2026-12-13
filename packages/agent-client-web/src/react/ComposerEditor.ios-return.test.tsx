// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';

// ProseMirror decides at load time whether it runs on iOS; it reads the browser it finds then. An iPhone's Safari is one with
// touch points and a Mobile user agent, so the editor below takes the iOS path for Return.
vi.hoisted(() => {
  Object.defineProperty(navigator, 'userAgent', { configurable: true, value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' });
  Object.defineProperty(navigator, 'vendor', { configurable: true, value: 'Apple Computer, Inc.' });
  Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, value: 5 });
});

import { render } from '../test/setup.js';
import { ComposerEditor } from './ComposerEditor.js';
import type { DraftPart } from './composer-document.js';

beforeAll(() => {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
});
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)' }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

async function phoneEditor(initial: string) {
  let parts: DraftPart[] = initial ? [{ type: 'text', text: initial }] : [];
  const key = vi.fn();
  const container = await render(<ComposerEditor id="editor" parts={parts} images={{}} disabled={false} onChange={value => { parts = value; }}
    onFiles={() => []} onImport={value => [...value]} onRetry={() => {}} onKeyDown={key} />);
  const editor = container.querySelector<HTMLElement>('[role="textbox"]')!;
  await act(async () => { editor.focus(); });
  const text = () => parts.map(part => part.type === 'text' ? part.text : '').join('');
  return { editor, key, text, breaks: () => text().split('\n').length - 1 };
}

/** Return on the iPhone keyboard as Safari sends it: keydown 13, then a paragraph input, then keyup. */
async function pressReturn(editor: HTMLElement) {
  await act(async () => {
    editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true, cancelable: true }));
    editor.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertParagraph', bubbles: true, cancelable: true }));
    editor.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', keyCode: 13, bubbles: true }));
  });
  // ProseMirror's own fallback for an iOS Enter fires 200 ms later; a second line break would appear by then.
  await act(async () => { vi.advanceTimersByTime(1000); });
}

it('gives one line break for one Return on the iPhone', async () => {
  const { editor, key, text, breaks } = await phoneEditor('键盘上的回车会换两行，比如');
  await pressReturn(editor);
  expect(breaks()).toBe(1);
  expect(text().replace('\n', '')).toBe('键盘上的回车会换两行，比如');
  expect(key).toHaveBeenCalledTimes(1);
  await pressReturn(editor);
  expect(breaks()).toBe(2);
});

it('gives two line breaks for two quick presses, each with its own replay', async () => {
  const { editor, key, breaks } = await phoneEditor('键盘');
  // The second press comes 280 ms after the first: inside the 400 ms window, and its own replay lands 480 ms after the first press.
  const press = () => {
    editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true, cancelable: true }));
    editor.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertParagraph', bubbles: true, cancelable: true }));
    editor.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', keyCode: 13, bubbles: true }));
  };
  await act(async () => { press(); vi.advanceTimersByTime(280); press(); });
  // Each real press shows its line break at once, not when a replay comes.
  expect(breaks()).toBe(2);
  await act(async () => { vi.advanceTimersByTime(1000); });
  expect(breaks()).toBe(2);
  expect(key).toHaveBeenCalledTimes(2);
});

it('gives one line break for a Return after a committed pinyin candidate', async () => {
  const { editor, breaks } = await phoneEditor('键盘');
  await act(async () => {
    editor.dispatchEvent(new CompositionEvent('compositionstart', { data: '', bubbles: true }));
    editor.dispatchEvent(new CompositionEvent('compositionend', { data: '上', bubbles: true }));
    vi.advanceTimersByTime(600);
  });
  await pressReturn(editor);
  expect(breaks()).toBe(1);
});

it('only commits the candidate for a Return during composition', async () => {
  const { editor, key, breaks } = await phoneEditor('键盘');
  await act(async () => {
    editor.dispatchEvent(new CompositionEvent('compositionstart', { data: '', bubbles: true }));
    // Safari sends the Return that confirms the candidate as keydown 229 while composing, then ends the composition.
    editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, isComposing: true, bubbles: true, cancelable: true }));
    editor.dispatchEvent(new CompositionEvent('compositionend', { data: 'shang', bubbles: true }));
    editor.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', keyCode: 13, bubbles: true }));
  });
  await act(async () => { vi.advanceTimersByTime(1000); });
  expect(breaks()).toBe(0);
  expect(key).not.toHaveBeenCalled();
});
