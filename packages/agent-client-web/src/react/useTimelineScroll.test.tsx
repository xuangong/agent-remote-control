// @vitest-environment jsdom
import React, { act, type MutableRefObject } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useTimelineScroll, type TimelineReadingPositions } from './useTimelineScroll.js';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const positions: TimelineReadingPositions = new Map();
const followingPositions = new Map<string, { following: boolean; scrollTop?: number }>();
let root: Root;
let container: HTMLDivElement;
/** The viewport's width: a change is a reflow of every row. */
let viewportWidth = 400;
/** The viewport's height: the composer dock below the timeline takes or gives back what it changes. */
let viewportHeight = 100;
/** Rows the browser has not rendered (content-visibility: auto): each reports its turn's collapsed box, 40 px below its real place. */
const skipped = new Set<number>();
/** A row that grew (a streaming answer, a row above the reader that rendered taller): its index and the height it gained. */
let grown: { index: number; extra: number } | undefined;
const below = (index: number) => grown && index > grown.index ? grown.extra : 0;

function Surface({ markdown = false, scrollOrigin = 'top', identity = 'epoch-one', rowKeys = identity, rowText = (index: number) => `Message ${index}`, empty = false, entryCount = 10, continuityIdentity, history, firstIndex = 0, onRender, controls, latest = `${rowKeys}:${firstIndex + entryCount - 1}`, settling = false }: { latest?: string; settling?: boolean; markdown?: boolean; scrollOrigin?: 'top' | 'bottom'; controls?: (scroll: ReturnType<typeof useTimelineScroll>) => void; rowKeys?: string; rowText?: (index: number) => string; history?: Parameters<typeof useTimelineScroll>[4]; firstIndex?: number; identity?: string; empty?: boolean; entryCount?: number; continuityIdentity?: string; onRender?: (showLatest: boolean) => void }) {
  const scroll = useTimelineScroll(identity, true, positions, continuityIdentity ? { identity: continuityIdentity, positions: followingPositions } : undefined, history, undefined, scrollOrigin, empty ? undefined : latest, settling);
  controls?.(scroll);
  onRender?.(scroll.showLatest);
  return <div onTouchStart={scroll.onTouchStart} onTouchMove={scroll.onTouchMove} onWheel={scroll.onWheel} onScroll={scroll.onScroll} ref={(element) => {
    (scroll.viewportRef as MutableRefObject<HTMLDivElement | null>).current = element;
    if (!element || element.dataset.configured) return;
    element.dataset.configured = 'true';
    let top = 0;
    Object.defineProperties(element, {
      clientHeight: { get: () => viewportHeight },
      clientWidth: { get: () => viewportWidth },
      scrollHeight: { get: () => {
        const height = element.querySelectorAll('[data-entry-key]').length * 100 + (grown?.extra ?? 0);
        top = scrollOrigin === 'bottom' ? Math.max(-Math.max(0, height - viewportHeight), Math.min(top, 0)) : Math.max(0, Math.min(top, height - viewportHeight));
        return height;
      } },
      scrollTop: { configurable: true, get: () => top, set: (value: number) => { top = scrollOrigin === 'bottom' ? Math.max(-Math.max(0, element.scrollHeight - viewportHeight), Math.min(value, 0)) : Math.max(0, Math.min(value, element.scrollHeight - viewportHeight)); } },
    });
    element.getBoundingClientRect = () => ({ top: 0, bottom: viewportHeight } as DOMRect);
  }}>
    <div ref={scroll.contentRef}>{empty ? null : Array.from({ length: entryCount }, (_, index) => <div key={`${rowKeys}:${index + firstIndex}`} data-entry-key={`${rowKeys}:${index + firstIndex}`} ref={(element) => {
      if (!element) return;
      element.checkVisibility = () => !skipped.has(index + firstIndex);
      element.getBoundingClientRect = () => {
        const viewport = scroll.viewportRef.current!;
        const offset = viewport.scrollTop + (scrollOrigin === 'bottom' ? Math.max(0, viewport.scrollHeight - viewport.clientHeight) : 0) - (skipped.has(index + firstIndex) ? 40 : 0);
        const top = index * 100 + below(index + firstIndex) - offset;
        return { top, bottom: top + 100 + (grown?.index === index + firstIndex ? grown.extra : 0) } as DOMRect;
      };
    }}>{markdown ? <div className="agent-markdown">{rowText(index)}</div> : rowText(index)}</div>)}</div>
  </div>;
}

beforeEach(() => {
  positions.clear();
  followingPositions.clear();
  skipped.clear();
  viewportWidth = 400;
  viewportHeight = 100;
  grown = undefined;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); });
const viewport = () => container.firstElementChild as HTMLDivElement;
it('continues following new content after a child consumes a horizontal touch gesture', () => {
  act(() => root.render(<Surface />));
  const target = viewport().firstElementChild!;
  act(() => {
    target.dispatchEvent(Object.assign(new Event('touchstart', { bubbles: true }), { touches: [{ clientY: 100 }] }));
    const move = Object.assign(new Event('touchmove', { bubbles: true, cancelable: true }), { touches: [{ clientY: 120 }] });
    move.preventDefault();
    target.dispatchEvent(move);
  });
  act(() => root.render(<Surface entryCount={11} />));
  expect(viewport().scrollTop).toBe(1000);
});
function readEarlier() {
  act(() => {
    viewport().dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true }));
    viewport().scrollTop = 240;
    viewport().dispatchEvent(new Event('scroll'));
  });
}

function upwardGesture(kind: 'wheel' | 'touch'): () => void {
  let y = 100;
  if (kind === 'touch') viewport().dispatchEvent(Object.assign(new Event('touchstart', { bubbles: true }), { touches: [{ clientY: y }] }));
  return () => {
    if (kind === 'wheel') viewport().dispatchEvent(new WheelEvent('wheel', { deltaY: -20, bubbles: true }));
    else viewport().dispatchEvent(Object.assign(new Event('touchmove', { bubbles: true }), { touches: [{ clientY: y += 20 }] }));
  };
}

describe.each(['top', 'bottom'] as const)('%s-origin reading gestures', (scrollOrigin) => {
  it.each(['wheel', 'touch'] as const)('avoids measuring a paused %s gesture and remembers the final scrolled position', (kind) => {
    act(() => root.render(<Surface scrollOrigin={scrollOrigin} />));
    let moveUp!: () => void;
    const measure = vi.spyOn(viewport(), 'getBoundingClientRect');
    act(() => { moveUp = upwardGesture(kind); moveUp(); });
    expect(measure).toHaveBeenCalled();
    expect(positions.get('epoch-one')).toMatchObject({ following: false, anchor: { key: 'epoch-one:9', offset: 0 } });

    act(() => {
      viewport().scrollTop = scrollOrigin === 'top' ? 860 : -40;
      viewport().dispatchEvent(new Event('scroll'));
    });
    expect(positions.get('epoch-one')?.anchor).toMatchObject({ key: 'epoch-one:8', offset: -60 });
    measure.mockClear();
    act(() => { moveUp(); moveUp(); });
    expect(measure).not.toHaveBeenCalled();
    act(() => {
      viewport().scrollTop = scrollOrigin === 'top' ? 840 : -60;
      viewport().dispatchEvent(new Event('scroll'));
    });
    expect(positions.get('epoch-one')?.anchor).toMatchObject({ key: 'epoch-one:8', offset: -40 });
    measure.mockClear();
    act(() => moveUp());
    expect(measure).not.toHaveBeenCalled();
    act(() => {
      viewport().scrollTop = scrollOrigin === 'top' ? 820 : -80;
      viewport().dispatchEvent(new Event('scroll'));
    });
    expect(positions.get('epoch-one')?.anchor).toMatchObject({ key: 'epoch-one:8', offset: -20 });

    act(() => root.unmount());
    root = createRoot(container);
    act(() => root.render(<Surface scrollOrigin={scrollOrigin} />));
    expect(viewport().scrollTop).toBe(scrollOrigin === 'top' ? 820 : -80);
  });

  it.each(['wheel', 'touch'] as const)('prefetches during a paused %s gesture before its scroll event and preserves the latest anchor after prepending', async (kind) => {
    let finish!: () => void;
    const load = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    const history = { hasOlder: true, cursor: '0', load };
    act(() => root.render(<Surface scrollOrigin={scrollOrigin} history={history} />));
    let moveUp!: () => void;
    act(() => { moveUp = upwardGesture(kind); moveUp(); });
    expect(load).not.toHaveBeenCalled();

    viewport().scrollTop = scrollOrigin === 'top' ? 590 : -310;
    await act(async () => moveUp());
    expect(load).toHaveBeenCalledTimes(1);
    expect(positions.get('epoch-one')?.anchor).toMatchObject({ key: 'epoch-one:5', offset: -90 });
    act(() => {
      viewport().scrollTop = scrollOrigin === 'top' ? 570 : -330;
      viewport().dispatchEvent(new Event('scroll'));
      moveUp();
    });
    expect(positions.get('epoch-one')?.anchor).toMatchObject({ key: 'epoch-one:5', offset: -70 });
    expect(load).toHaveBeenCalledTimes(1);

    await act(async () => {
      root.render(<Surface scrollOrigin={scrollOrigin} history={{ ...history, cursor: '-10' }} firstIndex={-10} entryCount={20} />);
      finish();
    });
    expect(viewport().scrollTop).toBe(scrollOrigin === 'top' ? 1570 : -330);
    expect(positions.get('epoch-one')?.anchor).toMatchObject({ key: 'epoch-one:5', offset: -70 });
    expect(load).toHaveBeenCalledTimes(1);
  });
});

describe('useTimelineScroll reading memory', () => {
  it('reveals an inspected entry and keeps it anchored when more activity arrives', () => {
    let controls!: ReturnType<typeof useTimelineScroll>;
    act(() => root.render(<Surface controls={value => { controls = value; }} />));
    expect(viewport().scrollTop).toBe(900);
    act(() => { expect(controls.revealEntry('epoch-one:3')).toBe(true); });
    expect(viewport().scrollTop).toBe(300);
    act(() => root.render(<Surface entryCount={12} />));
    expect(viewport().scrollTop).toBe(300);
    expect(positions.get('epoch-one')?.following).toBe(false);
  });

  it('keeps the latest button hidden when scrolling within the bottom threshold', () => {
    const onRender = vi.fn();
    act(() => root.render(<Surface onRender={onRender} />));
    onRender.mockClear();
    act(() => {
      viewport().dispatchEvent(new WheelEvent('wheel', { deltaY: -20, bubbles: true }));
      viewport().scrollTop = 880;
      viewport().dispatchEvent(new Event('scroll'));
    });
    expect(onRender.mock.calls.every(([showLatest]) => !showLatest)).toBe(true);
    expect(viewport().scrollTop).toBe(880);
  });

  it('restores the reading anchor after the conversation remounts', () => {
    act(() => root.render(<Surface />));
    readEarlier();
    expect(viewport().scrollTop).toBe(240);
    act(() => root.unmount());
    root = createRoot(container);
    act(() => root.render(<Surface />));
    expect(viewport().scrollTop).toBe(240);
  });

  describe.each(['top', 'bottom'] as const)('opening a conversation (%s origin)', (scrollOrigin) => {
    const end = scrollOrigin === 'top' ? (count: number) => count * 100 - 100 : () => 0;
    const at = (top: number) => scrollOrigin === 'top' ? top : top - 900;
    function reopen(props: Parameters<typeof Surface>[0] = {}) {
      act(() => root.unmount());
      root = createRoot(container);
      act(() => root.render(<Surface scrollOrigin={scrollOrigin} {...props} />));
    }
    function readBack(count = 10) {
      act(() => {
        viewport().dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true }));
        viewport().scrollTop = scrollOrigin === 'top' ? 240 : 240 - (count * 100 - 100);
        viewport().dispatchEvent(new Event('scroll'));
      });
    }

    it('opens at the latest message when messages arrived since the reader left further back, and offers the first unread', () => {
      let controls!: ReturnType<typeof useTimelineScroll>;
      act(() => root.render(<Surface scrollOrigin={scrollOrigin} />));
      readBack();
      reopen({ entryCount: 12, controls: value => { controls = value; } });
      expect(viewport().scrollTop).toBe(end(12));
      expect(controls.showLatest).toBe(false);
      expect(controls.firstUnread).toBe('epoch-one:10');
      act(() => { controls.revealFirstUnread(); });
      expect(controls.firstUnread).toBeUndefined();
      expect(viewport().scrollTop).toBe(scrollOrigin === 'top' ? 988 : -112);
    });

    it('keeps the first unread message in view when its skipped turn renders after the jump', () => {
      let controls!: ReturnType<typeof useTimelineScroll>;
      act(() => root.render(<Surface scrollOrigin={scrollOrigin} />));
      readBack();
      reopen({ entryCount: 12, controls: value => { controls = value; } });
      skipped.add(10);
      act(() => { controls.revealFirstUnread(); });
      skipped.delete(10);
      // A turn below the destination grows as the offscreen rows render.
      grown = { index: 11, extra: 50 };
      act(() => root.render(<Surface scrollOrigin={scrollOrigin} entryCount={12} />));
      const first = container.querySelector<HTMLElement>('[data-entry-key="epoch-one:10"]')!;
      expect(first.getBoundingClientRect().top).toBe(12);
      expect(controls.firstUnread).toBeUndefined();
    });

    it('returns a reader who scrolled up on purpose to their place when nothing new arrived', () => {
      let controls!: ReturnType<typeof useTimelineScroll>;
      act(() => root.render(<Surface scrollOrigin={scrollOrigin} />));
      readBack();
      reopen({ controls: value => { controls = value; } });
      expect(viewport().scrollTop).toBe(at(240));
      expect(controls.firstUnread).toBeUndefined();
    });

    it('reopens at the latest a reader who left at the bottom, though a gesture there paused following and the last answer grew', () => {
      act(() => root.render(<Surface scrollOrigin={scrollOrigin} />));
      act(() => {
        viewport().dispatchEvent(Object.assign(new Event('touchstart', { bubbles: true }), { touches: [{ clientY: 100 }] }));
        viewport().dispatchEvent(Object.assign(new Event('touchmove', { bubbles: true }), { touches: [{ clientY: 103 }] }));
      });
      grown = { index: 9, extra: 200 };
      reopen();
      expect(viewport().scrollTop).toBe(scrollOrigin === 'top' ? 1100 : 0);
    });

    it('moves to the latest when the saved copy it opened from syncs newer messages before the reader moves', () => {
      let controls!: ReturnType<typeof useTimelineScroll>;
      act(() => root.render(<Surface scrollOrigin={scrollOrigin} />));
      readBack();
      reopen({ settling: true });
      expect(viewport().scrollTop).toBe(at(240));
      // The page that confirms the copy brings the newer messages with it.
      act(() => root.render(<Surface scrollOrigin={scrollOrigin} entryCount={12} controls={value => { controls = value; }} />));
      expect(viewport().scrollTop).toBe(end(12));
      expect(controls.showLatest).toBe(false);
      expect(controls.firstUnread).toBe('epoch-one:10');
    });

    it('does not take a scroll the reader made no input for (the browser rounding the restore) as the reader moving', () => {
      act(() => root.render(<Surface scrollOrigin={scrollOrigin} />));
      readBack();
      reopen({ settling: true });
      act(() => {
        viewport().scrollTop = viewport().scrollTop + 2;
        viewport().dispatchEvent(new Event('scroll'));
      });
      act(() => root.render(<Surface scrollOrigin={scrollOrigin} entryCount={12} />));
      expect(viewport().scrollTop).toBe(end(12));
    });

    it('keeps a reader who moved since opening, or whose copy was confirmed, on their row when newer messages arrive', () => {
      act(() => root.render(<Surface scrollOrigin={scrollOrigin} />));
      readBack();
      reopen({ settling: true });
      act(() => root.render(<Surface scrollOrigin={scrollOrigin} />));
      act(() => root.render(<Surface scrollOrigin={scrollOrigin} entryCount={12} />));
      expect(viewport().scrollTop).toBe(scrollOrigin === 'top' ? 240 : 240 - 1100);
      reopen({ entryCount: 12, settling: true });
      readBack(12);
      act(() => root.render(<Surface scrollOrigin={scrollOrigin} settling entryCount={14} />));
      expect(viewport().scrollTop).toBe(scrollOrigin === 'top' ? 240 : 240 - 1300);
    });
  });

  it('takes the reader\'s line once the rows a scroll brought to the top are rendered, not from a rendered row further down', () => {
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => { frames.push(callback); return frames.length; });
    act(() => root.render(<Surface />));
    // A long scroll brings rows the browser has not rendered yet (content-visibility: auto) to the top: in the frame of the scroll
    // event only the row below them is rendered.
    skipped.add(5);
    readEarlier();
    act(() => {
      viewport().dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true }));
      viewport().scrollTop = 530;
      viewport().dispatchEvent(new Event('scroll'));
    });
    expect(positions.get('epoch-one')?.anchor?.key).not.toBe('epoch-one:6');
    // A content change before the rows render does not move the reader back to the line before the scroll.
    act(() => root.render(<Surface />));
    expect(viewport().scrollTop).toBe(530);
    skipped.delete(5);
    act(() => { frames.splice(0).forEach(callback => callback(0)); });
    expect(positions.get('epoch-one')?.anchor).toMatchObject({ key: 'epoch-one:5', offset: -30 });
    act(() => root.render(<Surface />));
    expect(viewport().scrollTop).toBe(530);
    vi.restoreAllMocks();
  });

  it('keeps a restored line while the rows above it at the top are not rendered yet, through layout changes, on reopen', () => {
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => { frames.push(callback); return frames.length; });
    positions.set('epoch-one', { following: false, anchor: { key: 'epoch-one:6', offset: 30 }, latest: 'epoch-one:9' });
    skipped.add(5);
    act(() => root.render(<Surface />));
    expect(viewport().scrollTop).toBe(570);
    // A turn above the reader renders taller before the rows at the top do: the reader's line stays.
    grown = { index: 2, extra: 50 };
    act(() => root.render(<Surface />));
    expect(viewport().scrollTop).toBe(620);
    expect(positions.get('epoch-one')?.anchor).toMatchObject({ key: 'epoch-one:6', offset: 30 });
    skipped.delete(5);
    act(() => { frames.splice(0).forEach(callback => callback(0)); root.render(<Surface />); });
    expect(viewport().scrollTop).toBe(620);
    vi.restoreAllMocks();
  });

  it('keeps the stored reading line while its row is not rendered yet, and lands on it once the row renders', () => {
    positions.set('epoch-one', { following: false, anchor: { key: 'epoch-one:5', offset: -30 }, latest: 'epoch-one:9' });
    skipped.add(5);
    act(() => root.render(<Surface />));
    // The collapsed box puts the row only near the reader's place; the place the reader stored is still the one to restore.
    expect(positions.get('epoch-one')?.anchor).toMatchObject({ key: 'epoch-one:5', offset: -30 });
    skipped.delete(5);
    // The rendered turn resizes the content, which positions the rows again.
    act(() => root.render(<Surface />));
    expect(viewport().scrollTop).toBe(530);
    expect(positions.get('epoch-one')?.anchor).toMatchObject({ key: 'epoch-one:5', offset: -30 });
  });

  it('keeps the reader\'s row in place when a row above it grows, and follows the end as the last row grows', () => {
    act(() => root.render(<Surface />));
    act(() => {
      viewport().dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true }));
      viewport().scrollTop = 530;
      viewport().dispatchEvent(new Event('scroll'));
    });
    grown = { index: 2, extra: 200 };
    act(() => root.render(<Surface />));
    expect(viewport().scrollTop).toBe(730);
    expect(positions.get('epoch-one')?.anchor).toMatchObject({ key: 'epoch-one:5', offset: -30 });
    act(() => root.unmount());
    root = createRoot(container);
    positions.clear();
    grown = undefined;
    act(() => root.render(<Surface />));
    expect(viewport().scrollTop).toBe(900);
    grown = { index: 9, extra: 300 };
    act(() => root.render(<Surface />));
    expect(viewport().scrollTop).toBe(1200);
  });

  it('keeps the reader against the next message when the top message shows only its foot, however tall, and no whole line', () => {
    // jsdom lays out no text: a message shows no whole line of it. Row 1 shows its last 48 px under the top; row 2 starts on the screen.
    act(() => root.render(<Surface markdown />));
    act(() => {
      viewport().dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true }));
      viewport().scrollTop = 152;
      viewport().dispatchEvent(new Event('scroll'));
    });
    expect(positions.get('epoch-one')?.anchor).toMatchObject({ key: 'epoch-one:2', offset: 48 });
    // A message whose foot fills the screen, with no message starting on it, keeps the position against itself.
    grown = { index: 1, extra: 200 };
    act(() => root.render(<Surface markdown />));
    act(() => {
      viewport().scrollTop = 250;
      viewport().dispatchEvent(new Event('scroll'));
    });
    expect(positions.get('epoch-one')?.anchor).toMatchObject({ key: 'epoch-one:1', offset: -150 });
  });

  it('corrects a drift of a device pixel or more, and leaves less than half of one alone', () => {
    act(() => root.render(<Surface />));
    act(() => {
      viewport().dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true }));
      viewport().scrollTop = 530;
      viewport().dispatchEvent(new Event('scroll'));
    });
    const writes = vi.spyOn(viewport(), 'scrollTop', 'set');
    grown = { index: 2, extra: 0.3 };
    act(() => root.render(<Surface />));
    expect(writes).not.toHaveBeenCalled();
    grown = { index: 2, extra: 1 };
    act(() => root.render(<Surface />));
    expect(viewport().scrollTop).toBe(531);
    for (const ratio of [2, 3]) {
      vi.stubGlobal('devicePixelRatio', ratio);
      grown = { index: 2, extra: 1 + 0.6 * (ratio - 1) };
      act(() => root.render(<Surface />));
      expect(viewport().scrollTop).toBeCloseTo(530 + grown.extra);
    }
    vi.unstubAllGlobals();
  });

  it('keeps the reader within half a pixel of their line when the browser scrolls in whole pixels', () => {
    act(() => root.render(<Surface />));
    act(() => {
      viewport().dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true }));
      viewport().scrollTop = 530;
      viewport().dispatchEvent(new Event('scroll'));
    });
    // Linux WebKit keeps scrollTop in whole CSS pixels while rows grow by fractions of one (at three device pixels per CSS pixel).
    vi.stubGlobal('devicePixelRatio', 3);
    const native = Object.getOwnPropertyDescriptor(viewport(), 'scrollTop')!;
    Object.defineProperty(viewport(), 'scrollTop', { configurable: true, get: native.get, set: (value: number) => native.set!.call(viewport(), Math.round(value)) });
    const row = () => container.querySelector<HTMLElement>('[data-entry-key="epoch-one:6"]')!.getBoundingClientRect().top;
    const start = row();
    for (const extra of [0.5, 1.0156, 1.5, 2.0312, 2.53]) {
      grown = { index: 2, extra };
      act(() => root.render(<Surface />));
      expect(Math.abs(row() - start)).toBeLessThanOrEqual(0.5);
    }
    vi.unstubAllGlobals();
  });

  it('takes a scroll that comes with a width change for the reflow, not the reader, and keeps the reader\'s line', () => {
    act(() => root.render(<Surface />));
    act(() => {
      viewport().dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true }));
      viewport().scrollTop = 530;
      viewport().dispatchEvent(new Event('scroll'));
    });
    expect(positions.get('epoch-one')?.anchor).toMatchObject({ key: 'epoch-one:5', offset: -30 });
    // The window narrows; the browser's own scroll anchoring moves the scroll before the resize reaches the page.
    viewportWidth = 320;
    act(() => {
      viewport().scrollTop = 560;
      viewport().dispatchEvent(new Event('scroll'));
    });
    expect(viewport().scrollTop).toBe(530);
    expect(positions.get('epoch-one')?.anchor).toMatchObject({ key: 'epoch-one:5', offset: -30 });
    // The reader's own scroll at the new width moves the line again.
    act(() => {
      viewport().scrollTop = 520;
      viewport().dispatchEvent(new Event('scroll'));
    });
    expect(positions.get('epoch-one')?.anchor).toMatchObject({ key: 'epoch-one:5', offset: -20 });
  });

  it('takes no scroll of a hidden page for the reader\'s line, so a reload while hidden opens on the line the reader left', () => {
    act(() => root.render(<Surface />));
    act(() => {
      viewport().dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true }));
      viewport().scrollTop = 530;
      viewport().dispatchEvent(new Event('scroll'));
    });
    expect(positions.get('epoch-one')?.anchor).toMatchObject({ key: 'epoch-one:5', offset: -30 });
    // The page leaves the screen with a draft in the focused composer: the composer and the viewport change, and the browser moves the
    // scroll before the resize reaches the page. Nobody reads a hidden page.
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    act(() => {
      viewport().scrollTop = 548;
      viewport().dispatchEvent(new Event('scroll'));
    });
    expect(viewport().scrollTop).toBe(530);
    expect(positions.get('epoch-one')?.anchor).toMatchObject({ key: 'epoch-one:5', offset: -30 });
    // A reload now opens on the line the reader left.
    act(() => root.unmount());
    root = createRoot(container);
    act(() => root.render(<Surface />));
    expect(viewport().scrollTop).toBe(530);
    visibility.mockRestore();
    // Shown again, the reader's own scroll moves the line as before.
    act(() => {
      viewport().dispatchEvent(new WheelEvent('wheel', { deltaY: -10, bubbles: true }));
      viewport().scrollTop = 520;
      viewport().dispatchEvent(new Event('scroll'));
    });
    expect(positions.get('epoch-one')?.anchor).toMatchObject({ key: 'epoch-one:5', offset: -20 });
  });

  it('keeps the anchor through an empty reconnect view and follows a new epoch by default', () => {
    act(() => root.render(<Surface />));
    readEarlier();
    act(() => root.render(<Surface identity="connecting" empty />));
    act(() => root.render(<Surface />));
    expect(viewport().scrollTop).toBe(240);
    act(() => root.render(<Surface identity="epoch-two" />));
    expect(viewport().scrollTop).toBe(900);
  });

  it('keeps an upward reading intent when the session receives a replacement epoch', () => {
    const onRender = vi.fn();
    act(() => root.render(<Surface continuityIdentity="owner-and-public-route" onRender={onRender} />));
    readEarlier();
    onRender.mockClear();
    act(() => root.render(<Surface identity="epoch-two" continuityIdentity="owner-and-public-route" onRender={onRender} />));
    expect(viewport().scrollTop).toBe(240);
    expect(onRender.mock.calls.at(-1)).toEqual([true]);
    expect(positions.get('epoch-two')?.anchor?.key).toMatch(/^epoch-two:/);
  });

  it('restores and clamps the last valid scroll position after an empty replacement view receives its new epoch history', () => {
    const onRender = vi.fn();
    act(() => root.render(<Surface continuityIdentity="owner-and-public-route" onRender={onRender} />));
    readEarlier();
    act(() => root.render(<Surface identity="epoch-two" empty continuityIdentity="owner-and-public-route" onRender={onRender} />));
    expect(viewport().scrollTop).toBe(0);
    onRender.mockClear();
    act(() => root.render(<Surface identity="epoch-two" entryCount={3} continuityIdentity="owner-and-public-route" onRender={onRender} />));
    expect(viewport().scrollTop).toBe(200);
    expect(onRender.mock.calls.at(-1)).toEqual([false]);
    expect(positions.get('epoch-two')?.anchor?.key).toMatch(/^epoch-two:/);
  });

  // O40: a session read from the Controller has rows without item keys; when its journal starts serving it (smart reading turned on,
  // or the journal ready after the page opened) the same rows arrive under their item keys, so every row key changes at once.
  it.each(['top', 'bottom'] as const)('keeps the reader on their row when every row of the session is renamed (%s origin)', (scrollOrigin) => {
    act(() => root.render(<Surface scrollOrigin={scrollOrigin} rowKeys="controller" />));
    act(() => {
      viewport().dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true }));
      viewport().scrollTop = scrollOrigin === 'top' ? 240 : -660;
      viewport().dispatchEvent(new Event('scroll'));
    });
    act(() => root.render(<Surface scrollOrigin={scrollOrigin} rowKeys="journal" />));
    expect(viewport().scrollTop).toBe(scrollOrigin === 'top' ? 240 : -660);
    expect(positions.get('epoch-one')).toMatchObject({ following: false, anchor: { key: 'journal:2', offset: -40 } });
  });

  it('sends the reader to the first row when their renamed row cannot be told apart from another', () => {
    const rowText = (index: number) => index === 2 || index === 7 ? 'Done.' : `Message ${index}`;
    act(() => root.render(<Surface rowKeys="controller" rowText={rowText} />));
    readEarlier();
    act(() => root.render(<Surface rowKeys="journal" rowText={rowText} />));
    expect(viewport().scrollTop).toBe(0);
  });

  it('keeps following latest across a replacement epoch when the session was following', () => {
    act(() => root.render(<Surface continuityIdentity="owner-and-public-route" />));
    act(() => root.render(<Surface identity="epoch-two" continuityIdentity="owner-and-public-route" />));
    expect(viewport().scrollTop).toBe(900);
  });
});


it('prefetches before reaching the top, shares the in-flight request, and preserves the visible entry after prepending', async () => {
  let finish!: () => void;
  const load = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
  const history = { hasOlder: true, cursor: '0', load };
  act(() => root.render(<Surface history={history} />));
  expect(load).not.toHaveBeenCalled();
  await act(async () => readEarlier());
  expect(viewport().scrollTop).toBe(240);
  expect(load).toHaveBeenCalledTimes(1);
  await act(async () => readEarlier());
  expect(load).toHaveBeenCalledTimes(1);
  act(() => { viewport().scrollTop = 180; viewport().dispatchEvent(new Event('scroll')); });
  await act(async () => {
    root.render(<Surface history={{ ...history, cursor: '-10' }} firstIndex={-10} entryCount={20} />);
    finish();
  });
  expect(viewport().scrollTop).toBe(1180);
  expect(load).toHaveBeenCalledTimes(1);
});

it('does not automatically retry a failed cursor or load an exhausted conversation', async () => {
  const load = vi.fn(async () => { throw new Error('Offline'); });
  const history = { hasOlder: true, cursor: '0', load };
  act(() => root.render(<Surface history={history} />));
  await act(async () => readEarlier());
  await act(async () => readEarlier());
  expect(load).toHaveBeenCalledTimes(1);
  act(() => root.render(<Surface identity="another" history={{ ...history, hasOlder: false }} />));
  await act(async () => readEarlier());
  expect(load).toHaveBeenCalledTimes(1);
});


it('lets bottom rubber-banding settle without repeatedly correcting the browser', () => {
  act(() => root.render(<Surface />));
  let nativeTop = 900;
  const write = vi.fn((value: number) => { nativeTop = Math.min(value, viewport().scrollHeight - viewport().clientHeight); });
  Object.defineProperty(viewport(), 'scrollTop', { configurable: true, get: () => nativeTop, set: write });
  for (const top of [912, 940, 924, 903, 900.4, 900]) {
    nativeTop = top;
    act(() => viewport().dispatchEvent(new Event('scroll')));
    act(() => root.render(<Surface />));
    expect(nativeTop).toBe(top);
  }
  expect(write).not.toHaveBeenCalled();
  act(() => root.render(<Surface entryCount={11} />));
  expect(nativeTop).toBe(1000);
});

it('lets a downward gesture reach the end before resuming automatic following', () => {
  act(() => root.render(<Surface />));
  readEarlier();
  act(() => { viewport().scrollTop = 850; viewport().dispatchEvent(new Event('scroll')); });
  expect(viewport().scrollTop).toBe(850);
  act(() => root.render(<Surface />));
  expect(viewport().scrollTop).toBe(850);
  act(() => { viewport().scrollTop = 899.5; viewport().dispatchEvent(new Event('scroll')); });
  act(() => root.render(<Surface entryCount={11} />));
  expect(viewport().scrollTop).toBe(1000);
});

it('finds a reading anchor in long history without measuring every earlier entry', () => {
  act(() => root.render(<Surface entryCount={1000} />));
  const entries = [...container.querySelectorAll<HTMLElement>('[data-entry-key]')];
  let reads = 0;
  for (const entry of entries) {
    const bounds = entry.getBoundingClientRect;
    entry.getBoundingClientRect = () => { reads++; return bounds(); };
  }
  act(() => {
    viewport().dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true }));
    viewport().scrollTop = 73420;
    viewport().dispatchEvent(new Event('scroll'));
  });
  expect(positions.get('epoch-one')?.anchor?.key).toBe('epoch-one:734');
  expect(reads).toBeLessThan(60);
});

it('positions only when the explicit content revision changes', () => {
  const revision = {};
  let reads = 0;
  function StableSurface({ contentRevision = revision }: { contentRevision?: object }) {
    const scroll = useTimelineScroll('stable', true, positions, undefined, undefined, contentRevision);
    return <div ref={element => {
      (scroll.viewportRef as MutableRefObject<HTMLDivElement | null>).current = element;
      if (element && !element.dataset.configured) {
        element.dataset.configured = 'true';
        Object.defineProperties(element, { clientHeight: { get: () => viewportHeight }, scrollHeight: { get: () => { reads++; return 1000; } } });
      }
    }}><div ref={scroll.contentRef}><div data-entry-key="one">Stable text</div></div></div>;
  }
  act(() => root.render(<StableSurface />));
  reads = 0;
  act(() => root.render(<StableSurface />));
  expect(reads).toBe(0);
  act(() => root.render(<StableSurface contentRevision={{}} />));
  expect(reads).toBeGreaterThan(0);
});


describe('bottom-origin timelines', () => {
  it('lets layout keep the latest content at zero without corrective writes', () => {
    act(() => root.render(<Surface scrollOrigin="bottom" />));
    const writes = vi.spyOn(viewport(), 'scrollTop', 'set');
    act(() => root.render(<Surface scrollOrigin="bottom" entryCount={12} />));
    expect(viewport().scrollTop).toBe(0);
    expect(writes).not.toHaveBeenCalled();
  });

  // The hook does not rely on the browser's scroll anchoring (this surface has none): every growth is the hook's to absorb.
  it('keeps a reader at the latest message while the answer at the end streams taller, without corrective writes', () => {
    act(() => root.render(<Surface scrollOrigin="bottom" />));
    const writes = vi.spyOn(viewport(), 'scrollTop', 'set');
    grown = { index: 9, extra: 300 };
    act(() => root.render(<Surface scrollOrigin="bottom" />));
    expect(viewport().scrollTop).toBe(0);
    expect(writes).not.toHaveBeenCalled();
  });

  it('keeps a reader further back on the same row at the same height while the answer at the end streams taller', () => {
    act(() => root.render(<Surface scrollOrigin="bottom" />));
    act(() => {
      viewport().dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true }));
      viewport().scrollTop = -660;
      viewport().dispatchEvent(new Event('scroll'));
    });
    const before = positions.get('epoch-one')?.anchor;
    const row = () => container.querySelector<HTMLElement>(`[data-entry-key="${before!.key}"]`)!.getBoundingClientRect().top;
    const top = row();
    grown = { index: 9, extra: 300 };
    act(() => root.render(<Surface scrollOrigin="bottom" />));
    expect(viewport().scrollTop).toBe(-960);
    expect(row()).toBe(top);
    expect(positions.get('epoch-one')?.anchor).toEqual(before);
  });

  it('preserves an earlier reading anchor as the negative scroll range grows', () => {
    act(() => root.render(<Surface scrollOrigin="bottom" />));
    act(() => {
      viewport().dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true }));
      viewport().scrollTop = -660;
      viewport().dispatchEvent(new Event('scroll'));
    });
    act(() => root.render(<Surface scrollOrigin="bottom" entryCount={12} />));
    expect(viewport().scrollTop).toBe(-860);
    expect(positions.get('epoch-one')?.following).toBe(false);
    act(() => root.unmount());
    root = createRoot(container);
    act(() => root.render(<Surface scrollOrigin="bottom" entryCount={12} />));
    expect(viewport().scrollTop).toBe(-860);
  });

  it('keeps a line restored after a reload at its offset from the top while the composer dock changes height during the restore', () => {
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => { frames.push(callback); return frames.length; });
    // A reload opens on the reader's line, 30 px under the top; the row above it at the top has not rendered yet (content-visibility).
    positions.set('epoch-one', { following: false, anchor: { key: 'epoch-one:6', offset: 30 }, latest: 'epoch-one:9' });
    skipped.add(5);
    act(() => root.render(<Surface scrollOrigin="bottom" />));
    const line = () => container.querySelector<HTMLElement>('[data-entry-key="epoch-one:6"]')!.getBoundingClientRect().top;
    expect(line()).toBe(30);
    // The composer dock grows below the timeline (a line in it appears, the composer lays out again): the browser keeps the content's
    // start and moves the scroll before the resize reaches the page.
    viewportHeight = 60;
    act(() => {
      viewport().scrollTop -= 40;
      viewport().dispatchEvent(new Event('scroll'));
    });
    // The turns between the line and the latest message render taller as the page settles.
    grown = { index: 7, extra: 50 };
    act(() => root.render(<Surface scrollOrigin="bottom" />));
    expect(line()).toBe(30);
    // The dock gives the height back, and the browser clamps the scroll at the end of the range it left.
    viewportHeight = 100;
    act(() => {
      viewport().scrollTop += 40;
      viewport().dispatchEvent(new Event('scroll'));
    });
    act(() => { frames.splice(0).forEach(callback => callback(0)); });
    skipped.delete(5);
    act(() => root.render(<Surface scrollOrigin="bottom" />));
    expect(line()).toBe(30);
    // The reader's own scroll at the new height moves the line again.
    act(() => {
      viewport().dispatchEvent(new WheelEvent('wheel', { deltaY: -10, bubbles: true }));
      viewport().scrollTop -= 10;
      viewport().dispatchEvent(new Event('scroll'));
    });
    expect(line()).toBe(40);
    expect(positions.get('epoch-one')?.anchor).toMatchObject({ key: 'epoch-one:5', offset: -60 });
    vi.restoreAllMocks();
  });
});
