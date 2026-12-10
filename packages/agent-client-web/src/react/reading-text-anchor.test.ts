// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it } from 'vitest';
import { captureReadingText } from './reading-text-anchor.js';

// Text laid out as lines of ten characters, 20 px each; the viewport's top is at 0. A paragraph's first line starts where `top` says.
const LINE = 20, PER_LINE = 10;
const lineTops = new Map<Node, number>();
const rectOf = (top: number, height: number) => ({ top, bottom: top + height, left: 0, right: 100, width: 100, height, x: 0, y: top, toJSON() {} }) as DOMRect;
const viewport = rectOf(0, 400);
const original = Range.prototype.getClientRects;

beforeEach(() => {
  Range.prototype.getClientRects = function (this: Range) {
    // A range over a paragraph's contents: one rect per line.
    if (this.startContainer.nodeType === Node.ELEMENT_NODE) {
      const text = this.startContainer.firstChild!;
      return Array.from({ length: text.textContent!.length / PER_LINE }, (_, line) => rectOf(lineTops.get(text)! + line * LINE, LINE)) as unknown as DOMRectList;
    }
    const top = lineTops.get(this.startContainer)! + Math.floor(this.startOffset / PER_LINE) * LINE;
    return [{ ...rectOf(top, LINE), width: 8 }] as unknown as DOMRectList;
  };
});
afterEach(() => { Range.prototype.getClientRects = original; lineTops.clear(); document.body.replaceChildren(); });

/** An entry whose message has paragraphs starting at the given tops, each `lines` lines long. */
function entry(paragraphs: { top: number; lines: number }[]) {
  const row = document.createElement('div');
  const markdown = document.createElement('div');
  markdown.className = 'agent-markdown';
  row.append(markdown);
  for (const [index, { top, lines }] of paragraphs.entries()) {
    const p = document.createElement('p');
    const text = document.createTextNode(String.fromCharCode(97 + index).repeat(lines * PER_LINE));
    p.append(text);
    markdown.append(p);
    lineTops.set(text, top);
    p.getBoundingClientRect = () => rectOf(top, lines * LINE);
  }
  const first = paragraphs[0]!.top, last = paragraphs.at(-1)!;
  markdown.getBoundingClientRect = () => rectOf(first, last.top + last.lines * LINE - first);
  row.getBoundingClientRect = () => rectOf(first - 10, last.top + last.lines * LINE - first + 20);
  document.body.append(row);
  return row;
}

it('takes the first line more than half under the top, not a line the top hides half of at the end of a paragraph', () => {
  // The first paragraph's last line spans -10 to 10: the top hides half of it. The next paragraph starts whole at 18.
  const anchor = captureReadingText(entry([{ top: -50, lines: 3 }, { top: 18, lines: 4 }]), viewport);
  expect(anchor).toMatchObject({ path: [0, 1, 0], character: 0, top: 18 });
});

it('takes the first line under the top of a paragraph the top cuts at a line boundary', () => {
  const anchor = captureReadingText(entry([{ top: -30, lines: 5 }]), viewport);
  expect(anchor).toMatchObject({ path: [0, 0, 0], character: 20, top: 10 });
});

it('counts a line that starts within a device pixel of rounding above the top as whole', () => {
  const anchor = captureReadingText(entry([{ top: -40.6, lines: 4 }]), viewport);
  expect(anchor).toMatchObject({ path: [0, 0, 0], character: 20 });
  expect(anchor!.top).toBeCloseTo(-0.6);
});

it('takes a line the top cuts by less than half: the reader reads it', () => {
  // The paragraph's second line spans -5 to 15: a scroll stopped 5 px into it.
  const anchor = captureReadingText(entry([{ top: -25, lines: 4 }]), viewport);
  expect(anchor).toMatchObject({ path: [0, 0, 0], character: 10, top: -5 });
});

it('takes the line after a line the top cuts by a little when that line ends its paragraph', () => {
  // The first paragraph's last line spans -4 to 16: mostly shown, but a rewrap would put the paragraph's new lines below it.
  const anchor = captureReadingText(entry([{ top: -44, lines: 3 }, { top: 24, lines: 2 }]), viewport);
  expect(anchor).toMatchObject({ path: [0, 1, 0], character: 0, top: 24 });
});
