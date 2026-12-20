import { errorWords } from '@orchardworks/agent-client';
import { rendered, TimelineEntryIndex } from './timeline-entry-index.js';
import { useTranslate } from './locale.js';
import { useCallback, useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type PointerEvent, type TouchEvent, type WheelEvent } from 'react';
import { captureReadingText, readingTextTop, type ReadingTextAnchor } from './reading-text-anchor.js';
import { restoredReading } from './reading-restore.js';

/** How many frames the reader's line waits for the rows at the top to render before it is taken from the first rendered row. */
const MAX_CAPTURE_FRAMES = 10;
interface ReadingAnchor { key: string; offset: number; text?: ReadingTextAnchor }
/** `latest`: the latest message the reader had below them when they left further back; absent when they left at the latest. */
export interface TimelineReadingPosition { following: boolean; anchor?: ReadingAnchor; latest?: string }
export type TimelineReadingPositions = Map<string, TimelineReadingPosition>;
export interface TimelineReadingContinuityPosition { following: boolean; scrollTop?: number }
export type TimelineReadingContinuityPositions = Map<string, TimelineReadingContinuityPosition>;
export interface TimelineReadingContinuity { identity: string; positions: TimelineReadingContinuityPositions }

interface TimelineHistoryLoading { hasOlder: boolean; cursor?: string; load(): void | Promise<void> }

/** Keys that scroll the timeline when it has focus. */
const scrollKeys = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);

/** The distance from the end within which the reader is at the latest message: no "Back to latest" shows, and a reopen lands at the latest. */
const LATEST_DISTANCE = 64;
/** The room above the "New messages" divider when an opening lands on it. */
const DIVIDER_ROOM = 8;

/**
 * `latest`: the key of the conversation's latest message. `settling`: the rows shown are a saved copy that the Relay has not confirmed
 * yet, so newer messages may still arrive as part of opening.
 */
export function useTimelineScroll(identity: string, visible = true, positions?: TimelineReadingPositions, continuity?: TimelineReadingContinuity, history?: TimelineHistoryLoading, contentRevision: unknown = Symbol(), scrollOrigin: 'top' | 'bottom' = 'top', latest?: string, settling = false) {
  const t = useTranslate();
  const viewportRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const entryIndex = useRef(new TimelineEntryIndex());
  const following = useRef(true);
  const anchor = useRef<ReadingAnchor>();
  // The row element the anchor was taken from: when the read path renames every row, its text finds the same row under its new key.
  const anchorRow = useRef<HTMLElement>();
  const expectedScroll = useRef<number>();
  const lastScrollTop = useRef(0);
  // The viewport size the rows were last positioned at: a scroll at another width (a reflow) or height (the composer dock or the
  // keyboard growing or shrinking) comes from the layout, not from the reader.
  const positionedSize = useRef<{ width: number; height: number }>();
  // Frames the line has waited for rows at the top to render, and the frame it waits for.
  const pendingCapture = useRef(0);
  const captureFrame = useRef(0);
  const draggingScrollbar = useRef(false);
  const touchY = useRef<number>();
  const currentIdentity = useRef<string>();
  const pendingScrollTop = useRef<number>();
  const positionsRef = useRef(positions);
  positionsRef.current = positions;
  const continuityRef = useRef(continuity);
  continuityRef.current = continuity;
  const isVisible = useRef(visible);
  isVisible.current = visible;
  const latestRef = useRef(latest);
  latestRef.current = latest;
  const settlingRef = useRef(settling);
  settlingRef.current = settling;
  // A place restored on opening, waiting to be checked against the latest message once rows show: the latest the reader had below them.
  const restoreCheck = useRef<string>();
  // While a saved copy settles and the reader has not moved since their place was restored: the latest message they had below them.
  // A newer message arriving in that time arrived while they were away.
  const openedAt = useRef<string>();
  // The latest message the reader had seen when the conversation opened at the latest because newer ones had arrived.
  const unreadAfter = useRef<string>();
  // An opening that has not landed yet: once the "New messages" divider shows above the screen, the reader lands on it, unless they moved.
  const landOnUnread = useRef(false);
  const [firstUnread, setFirstUnread] = useState<{ identity: string; key: string }>();
  const firstUnreadKey = useRef<string>();
  const [showLatest, setShowLatest] = useState(false);
  const latestVisible = useRef(false);
  const historyRef = useRef(history);
  historyRef.current = history;
  const loading = useRef<{ identity: string; promise: Promise<void> }>();
  const attemptedCursor = useRef<string>();
  const historyIntent = useRef(false);
  // `from`: the first row's cursor when the last older read began. A read that settled without error and left the first row where it was
  // brought nothing older: the start is as far as the conversation can be read now, and nothing at the top offers to load more.
  const [historyState, setHistoryState] = useState<{ identity: string; pending: boolean; error?: string; from?: string }>();

  // Bottom-origin viewports use column-reverse around one normally ordered content
  // element. Zero stays at the latest content as the browser lays out new dimensions.
  function bottomDistance(viewport: HTMLDivElement): number {
    return scrollOrigin === 'bottom' ? -viewport.scrollTop : viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop;
  }

  function readingOffset(viewport: HTMLDivElement): number {
    return scrollOrigin === 'bottom' ? Math.max(0, viewport.scrollHeight - viewport.clientHeight) + viewport.scrollTop : viewport.scrollTop;
  }

  function prefetchHistory(): void {
    const viewport = viewportRef.current;
    const source = historyRef.current;
    if (!viewport || !isVisible.current || following.current || !historyIntent.current || !source?.hasOlder || !source.cursor || loading.current) return;
    if (readingOffset(viewport) > Math.max(600, viewport.clientHeight * 1.5) || attemptedCursor.current === source.cursor) return;
    attemptedCursor.current = source.cursor;
    void loadOlder(source.load).catch(() => {});
  }

  function updateLatest(viewport: HTMLDivElement): void {
    const distance = bottomDistance(viewport);
    if (firstUnreadKey.current !== undefined && (distance <= LATEST_DISTANCE ? false : passedFirstUnread(viewport))) offerFirstUnreadKey(undefined);
    const next = !following.current && distance > LATEST_DISTANCE;
    if (latestVisible.current === next) return;
    latestVisible.current = next;
    setShowLatest(next);
  }

  function captureReadingContinuity(scrollTop?: number): void {
    const continuity = continuityRef.current;
    if (!continuity) return;
    const previous = continuity.positions.get(continuity.identity);
    continuity.positions.set(continuity.identity, {
      following: following.current,
      scrollTop: scrollTop ?? previous?.scrollTop,
    });
  }

  /** Takes the reader's line from the screen; `afterRestore` when the line on the screen is the one just restored. */
  function captureAnchor(afterRestore = false): void {
    const viewport = viewportRef.current;
    if (!viewport || !viewport.clientHeight) return;
    if (following.current) {
      if (currentIdentity.current !== undefined) positionsRef.current?.set(currentIdentity.current, { following: true });
      captureReadingContinuity(readingOffset(viewport));
      return;
    }
    const bounds = viewport.getBoundingClientRect();
    const top = bounds.top;
    const index = entryIndex.current.refresh(viewport);
    const entry = index.at(top);
    // A long scroll brings rows to the top that the browser renders only in its next frame (content-visibility: auto): the first rendered
    // row is further down and holds no line the reader sees. The line is taken in the next frame, and nothing restores the line from
    // before the scroll meanwhile.
    // A line just restored (a reopen, a reload) is kept as it is: it is the reader's, and the rows at the top render around it.
    if (index.unrenderedAtTop && afterRestore && !pendingCapture.current) return;
    if (index.unrenderedAtTop && pendingCapture.current < MAX_CAPTURE_FRAMES) {
      if (!pendingCapture.current) anchor.current = undefined;
      pendingCapture.current++;
      cancelAnimationFrame(captureFrame.current);
      captureFrame.current = requestAnimationFrame(() => captureAnchor());
      return;
    }
    pendingCapture.current = 0;
    if (!entry?.dataset.entryKey) {
      // A reconnect can temporarily remove entries before the same epoch returns.
      if (!positionsRef.current) anchor.current = undefined;
      captureReadingContinuity();
      return;
    }
    // The reader is at a line of text, not at a message that only ends under the top: when no whole line of the top message's text shows,
    // only its foot (a line the top cuts, its time, its padding, however tall), the reader is at the message after it if that starts on the
    // screen, and that message is what the position is kept against (a message's height depends on how it wraps).
    let reading: HTMLElement = entry;
    let text = captureReadingText(reading, bounds);
    const next = text || !entry.querySelector('.agent-markdown') ? undefined : entryIndex.current.after(entry);
    if (next?.dataset.entryKey && next.getBoundingClientRect().top < bounds.bottom) { reading = next; text = captureReadingText(next, bounds); }
    anchorRow.current = reading;
    anchor.current = { key: reading.dataset.entryKey!, offset: reading.getBoundingClientRect().top - top, ...(text ? { text } : {}) };
    // A reader within reach of the end left at the latest message, whatever paused following there.
    const below = bottomDistance(viewport) > LATEST_DISTANCE ? latestRef.current : undefined;
    if (currentIdentity.current !== undefined) positionsRef.current?.set(currentIdentity.current, {
      following: following.current, anchor: anchor.current, ...(below !== undefined ? { latest: below } : {}),
    });
    captureReadingContinuity(readingOffset(viewport));
  }

  function updatePosition(): void {
    let anchorRestored = true;
    let textLineHeld = false;
    let anchorRendered = true;
    const viewport = viewportRef.current;
    if (!viewport || !isVisible.current || !viewport.clientHeight) return;
    positionedSize.current = { width: viewport.clientWidth, height: viewport.clientHeight };
    checkArrivals();
    if (following.current) {
      const bottom = scrollOrigin === 'bottom' ? 0 : Math.max(0, viewport.scrollHeight - viewport.clientHeight);
      // Native bottom bounce can exceed the scroll range; let it settle without corrective writes.
      if (bottom - viewport.scrollTop > 1) viewport.scrollTop = bottom;
      if (landOnUnread.current) landOnFirstUnread(viewport);
    }
    if (!following.current && anchor.current) {
      const saved = anchor.current;
      const entry = entryIndex.current.refresh(viewport).get(saved.key) ?? renamedAnchorRow(viewport);
      if (entry) {
        // A row of a turn the browser has not rendered (content-visibility: auto, as after a reload or a reopen) reports the turn's
        // collapsed box and has no text to measure (WebKit does not lay it out for a query): the scroll below only brings it near, and the
        // reader's line is restored once the turn renders and resizes the content.
        anchorRendered = rendered(entry);
        const textTop = saved.text ? readingTextTop(entry, saved.text) : undefined;
        textLineHeld = textTop !== undefined && entry.dataset.entryKey === saved.key;
        if (textLineHeld) anchorRow.current = entry;
        const adjustment = (textTop ?? entry.getBoundingClientRect().top) - viewport.getBoundingClientRect().top
          - (textTop !== undefined ? saved.text!.top : saved.offset);
        // A drift the screen shows is a device pixel or more; with no native scroll anchoring there is nothing else to take it up.
        const ratio = window.devicePixelRatio || 1;
        if (Math.round(Math.abs(adjustment) * ratio) >= 1) {
          const target = viewport.scrollTop + adjustment;
          viewport.scrollTop = target;
          // A write past the end of the scroll range is clamped by the browser and leaves the line displaced, and a browser that keeps the
          // scroll position in whole pixels (Linux WebKit) leaves the fraction: either way the line is kept, not taken from where the write
          // left it, so the next correction is measured from the line again and the fractions do not add up.
          anchorRestored = Math.round(Math.abs(viewport.scrollTop - target) * ratio) < 1;
        } else if (adjustment !== 0) {
          // A drift too small to show is left, but not taken as the reader's line: taken, drifts would add up to one that shows.
          anchorRestored = false;
        }
      } else if (viewport.querySelector('[data-entry-key]')) {
        // The row the reader was on is gone: a replacement kept only a window that starts after it. The reader lands on the
        // window's first row, and older history reads from there as before.
        viewport.scrollTop = scrollOrigin === 'bottom' ? -Math.max(0, viewport.scrollHeight - viewport.clientHeight) : 0;
      }
    } else if (!following.current && pendingScrollTop.current !== undefined && viewport.querySelector('[data-entry-key]')) {
      viewport.scrollTop = pendingScrollTop.current - (scrollOrigin === 'bottom' ? Math.max(0, viewport.scrollHeight - viewport.clientHeight) : 0);
      pendingScrollTop.current = undefined;
    }
    expectedScroll.current = viewport.scrollTop;
    lastScrollTop.current = viewport.scrollTop;
    // A reader's line is taken again only from a position that restored it: a clamped write (the viewport grew or shrank at the end of
    // the scroll range) leaves the line displaced, and taking that for the new line would keep the displacement.
    // A text line that was found again stays the reader's line: taking it anew from the reflowed text would name the line that now starts
    // at the same character, and a wrap that changes and changes back would then end a line away from where it began.
    // A position taken near an unrendered row would replace the reader's line with whatever line the approximate scroll shows.
    if (unreadAfter.current !== undefined) offerFirstUnread(viewport);
    keepLatestBelow();
    if (textLineHeld && anchorRestored) captureReadingContinuity(readingOffset(viewport));
    // While the line waits for the rows at the top to render, the frame it waits for takes it.
    else if (!pendingCapture.current && (following.current || !anchor.current || (anchorRestored && anchorRendered))) captureAnchor(!following.current && !!anchor.current);
    // Nor does a scroll range collapsed under unrendered rows say the reader reached the latest message: Back to latest stays.
    if (anchorRendered) updateLatest(viewport);
  }
  /**
   * Opening lands on the latest message unless nothing arrived since the reader left further back: a restored place is checked against
   * the latest message once rows show, and while a saved copy settles, a newer message that arrives before the reader moves sends them
   * to the latest too.
   */
  function checkArrivals(): void {
    const current = latestRef.current;
    if (current === undefined) return;
    if (restoreCheck.current !== undefined) {
      const left = restoreCheck.current;
      restoreCheck.current = undefined;
      if (left !== current) return openAtLatest(left);
      if (settlingRef.current) openedAt.current = left;
      return;
    }
    // The page that confirms the saved copy brings the newer messages with it: they are part of opening too.
    if (openedAt.current === undefined) return;
    if (openedAt.current !== current) openAtLatest(openedAt.current);
    else if (!settlingRef.current) openedAt.current = undefined;
  }

  function openAtLatest(left: string): void {
    openedAt.current = undefined;
    following.current = true;
    anchor.current = undefined;
    anchorRow.current = undefined;
    unreadAfter.current = left;
  }

  /**
   * An opening at the latest message whose "New messages" divider is above the screen lands on the divider instead: more is unread
   * than a screen holds. A divider on the screen leaves the reader at the latest.
   */
  function landOnFirstUnread(viewport: HTMLDivElement): void {
    const divider = contentRef.current?.querySelector<HTMLElement>('[data-unread-divider]');
    if (!divider) return;
    landOnUnread.current = false;
    const dividerTop = divider.getBoundingClientRect().top;
    const row = entryIndex.current.refresh(viewport).get(divider.dataset.unreadDivider!);
    if (!row || dividerTop - DIVIDER_ROOM >= viewport.getBoundingClientRect().top) return;
    following.current = false;
    unreadAfter.current = undefined;
    anchorRow.current = row;
    anchor.current = { key: row.dataset.entryKey!, offset: row.getBoundingClientRect().top - dividerTop + DIVIDER_ROOM };
  }

  /** The first message after the one the reader had seen, offered as a quiet way up when the opening put it above the screen. */
  function offerFirstUnread(viewport: HTMLDivElement): void {
    // The account's read position marks what is new where it has a divider: the divider is the way up.
    if (contentRef.current?.querySelector('[data-unread-divider]')) { unreadAfter.current = undefined; return; }
    const seen = entryIndex.current.refresh(viewport).get(unreadAfter.current!);
    unreadAfter.current = undefined;
    const next = seen ? entryIndex.current.next(seen) : undefined;
    if (next?.dataset.entryKey && next.getBoundingClientRect().top < viewport.getBoundingClientRect().top) offerFirstUnreadKey(next.dataset.entryKey);
  }

  function offerFirstUnreadKey(key: string | undefined): void {
    firstUnreadKey.current = key;
    setFirstUnread(key !== undefined && currentIdentity.current !== undefined ? { identity: currentIdentity.current, key } : undefined);
  }

  /** The reader scrolled up to the first unread message: it shows at or below the top. */
  function passedFirstUnread(viewport: HTMLDivElement): boolean {
    const row = entryIndex.current.refresh(viewport).get(firstUnreadKey.current!);
    return !row || row.getBoundingClientRect().top >= viewport.getBoundingClientRect().top;
  }

  /** A message that arrives while the reader is here, further back, is one they were present for: the saved place names it. */
  function keepLatestBelow(): void {
    const key = currentIdentity.current;
    const saved = key !== undefined ? positionsRef.current?.get(key) : undefined;
    if (!following.current && saved?.latest !== undefined && latestRef.current !== undefined && saved.latest !== latestRef.current) {
      positionsRef.current!.set(key!, { ...saved, latest: latestRef.current });
    }
  }

  /**
   * The reader moved: an arrival no longer counts as part of opening. Only the reader's input says so (a wheel, a touch, a scroll key,
   * the scrollbar), never a scroll event: the page's own restore and the browser's layout scroll too, by amounts a browser rounds.
   */
  function readerMoved(): void {
    openedAt.current = undefined;
    landOnUnread.current = false;
  }

  /**
   * The reader's row under a new key. A session served by the Controller has rows without item keys; once its journal serves it (smart
   * reading turned on, or the journal ready after the page opened) the same rows come with their item keys and every row key changes.
   * The row whose text is the anchored row's text, when exactly one has it, is the same row; otherwise there is none.
   */
  function renamedAnchorRow(viewport: HTMLDivElement): HTMLElement | undefined {
    const text = anchorRow.current?.textContent;
    if (!text) return;
    let match: HTMLElement | undefined;
    for (const candidate of Array.from(viewport.querySelectorAll<HTMLElement>('[data-entry-key]'))) {
      if (candidate.textContent !== text) continue;
      if (match) return;
      match = candidate;
    }
    return match;
  }

  const updateRef = useRef(updatePosition);
  updateRef.current = updatePosition;

  useLayoutEffect(() => {
    if (currentIdentity.current !== identity) {
      currentIdentity.current = identity;
      attemptedCursor.current = undefined;
      historyIntent.current = false;
      loading.current = undefined;
      cancelAnimationFrame(captureFrame.current);
      pendingCapture.current = 0;
      const restore = restoredReading(positionsRef.current?.get(identity), continuityRef.current?.positions.get(continuityRef.current.identity));
      following.current = restore.following;
      anchor.current = restore.anchor;
      restoreCheck.current = restore.latest;
      openedAt.current = undefined;
      unreadAfter.current = undefined;
      landOnUnread.current = true;
      firstUnreadKey.current = undefined;
      anchorRow.current = undefined;
      pendingScrollTop.current = restore.scrollTop;
      expectedScroll.current = undefined;
      draggingScrollbar.current = false;
    }
    updatePosition();
  }, [identity, visible, contentRevision]);

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    const content = contentRef.current;
    if (!viewport || !content || typeof ResizeObserver === 'undefined') return;
    // Correct width-driven text reflow during resize, before animation callbacks.
    // ResizeObserver remains responsible for later content and composer changes.
    const resize = () => updateRef.current();
    window.addEventListener('resize', resize);
    const observer = new ResizeObserver(resize);
    observer.observe(viewport);
    observer.observe(content);
    // A replacement can move the reading line without changing the outer height.
    const mutations = new MutationObserver(() => updateRef.current());
    mutations.observe(content, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['open', 'hidden'] });
    return () => { window.removeEventListener('resize', resize); observer.disconnect(); mutations.disconnect(); };
  }, []);

  function pauseFollowing(): void {
    const viewport = viewportRef.current;
    if (!viewport) return;
    readerMoved();
    following.current = false;
    expectedScroll.current = undefined;
    lastScrollTop.current = viewport.scrollTop;
    captureAnchor();
  }

  useLayoutEffect(() => () => { loading.current = undefined; currentIdentity.current = undefined; entryIndex.current.dispose(); cancelAnimationFrame(captureFrame.current); }, []);

  useLayoutEffect(() => {
    const end = () => { draggingScrollbar.current = false; };
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    return () => {
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
    };
  }, []);

  const onScroll = useCallback((): void => {
    const viewport = viewportRef.current;
    if (!viewport || !isVisible.current || !viewport.clientHeight) return;
    if (expectedScroll.current !== undefined && Math.abs(viewport.scrollTop - expectedScroll.current) < 1) return;
    // A hidden page has no reader: what scrolls it is the layout (the composer and the viewport change as the page leaves the screen, a
    // reload or a restart onto a new build follows), so the reader's line is restored, never taken from it.
    if (document.visibilityState === 'hidden') {
      updateRef.current();
      return;
    }
    // The viewport changed size since the rows were positioned: the text rewraps at a new width (a rotation, a narrower window), or the
    // composer dock or the keyboard takes or gives back height (a line in the dock appears, the composer grows, a reload lays the page
    // out again). The browser's own scroll anchoring, or the clamp of a scroll range that shrank, can move the scroll before the resize
    // reaches the page: that scroll keeps an element or an edge, not the reader's line, so the line is restored at its offset from the
    // top of the viewport instead of taken anew, as a chat keeps its place while the keyboard opens.
    const positioned = positionedSize.current;
    if (!following.current && positioned && (viewport.clientWidth !== positioned.width || viewport.clientHeight !== positioned.height)) {
      updateRef.current();
      return;
    }
    if (following.current) {
      // Browser focus and viewport resizing can scroll without a reading gesture.
      if (!draggingScrollbar.current || viewport.scrollTop >= lastScrollTop.current) {
        updateRef.current();
        return;
      }
      following.current = false;
      historyIntent.current = true;
    } else if (viewport.scrollTop > lastScrollTop.current && bottomDistance(viewport) <= 1) {
      following.current = true;
    }
    expectedScroll.current = undefined;
    lastScrollTop.current = viewport.scrollTop;
    captureAnchor();
    updateLatest(viewport);
    prefetchHistory();
  }, [scrollOrigin]);

  function scrollToLatest(): void {
    readerMoved();
    draggingScrollbar.current = false;
    historyIntent.current = false;
    following.current = true;
    updatePosition();
  }

  /** Scrolls an entry into view; topInset is the height of what floats over the top of the timeline, such as an open search panel. */
  function revealEntry(key: string, align: 'center' | 'start' = 'center', topInset = 0): boolean {
    const viewport = viewportRef.current;
    const entry = viewport ? entryIndex.current.refresh(viewport).get(key) : undefined;
    if (!viewport || !entry || !isVisible.current) return false;
    pauseFollowing();
    historyIntent.current = false;
    const bounds = entry.getBoundingClientRect();
    const inset = Math.max(0, Math.min(topInset, viewport.clientHeight / 2));
    const offset = inset + (align === 'start' ? 12 : Math.max(0, (viewport.clientHeight - inset - (bounds.bottom - bounds.top)) / 2));
    if (align === 'start' && !rendered(entry)) {
      // A skipped turn has only an estimated box. Restore the requested row as it renders instead of
      // taking a reading line from the temporary position, which can already be in the next message.
      cancelAnimationFrame(captureFrame.current);
      pendingCapture.current = 0;
      anchorRow.current = entry;
      anchor.current = { key, offset };
      updatePosition();
    } else {
      viewport.scrollTop += bounds.top - viewport.getBoundingClientRect().top - offset;
      lastScrollTop.current = viewport.scrollTop;
      expectedScroll.current = viewport.scrollTop;
      captureAnchor();
    }
    updateLatest(viewport);
    entry.focus({ preventScroll: true });
    return true;
  }

  function loadOlder(action: () => void | Promise<void>): Promise<void> {
    if (loading.current && loading.current.identity === currentIdentity.current) return loading.current.promise;
    const requestIdentity = currentIdentity.current ?? identity;
    following.current = false;
    captureAnchor();
    captureReadingContinuity();
    const from = historyRef.current?.cursor;
    attemptedCursor.current = from;
    setHistoryState({ identity: requestIdentity, pending: true, ...(from === undefined ? {} : { from }) });
    const promise = Promise.resolve().then(() => {
      if (currentIdentity.current === requestIdentity && loading.current?.promise === promise) return action();
    }).catch((error: unknown) => {
      if (currentIdentity.current === requestIdentity && loading.current?.promise === promise) setHistoryState({ identity: requestIdentity, pending: false, error: errorWords(error, t, 'timeline.history.failed') });
      throw error;
    }).finally(() => {
      if (loading.current?.promise !== promise) return;
      loading.current = undefined;
      if (currentIdentity.current === requestIdentity) setHistoryState((state) => state?.identity === requestIdentity ? { ...state, pending: false } : state);
    });
    loading.current = { identity: requestIdentity, promise };
    return promise;
  }

  function onPointerDown(event: PointerEvent<HTMLDivElement>): void {
    const viewport = event.currentTarget;
    if (event.pointerType !== 'mouse' || event.target !== viewport || event.clientX < viewport.getBoundingClientRect().right - 16) return;
    readerMoved();
    draggingScrollbar.current = true;
  }

  /** Takes the reader up to the first message that arrived while they were away. */
  function revealFirstUnread(): void {
    const key = firstUnreadKey.current;
    offerFirstUnreadKey(undefined);
    if (key) revealEntry(key, 'start');
  }

  function onWheel(event: WheelEvent<HTMLDivElement>): void {
    readerMoved();
    if (event.deltaY < 0) {
      historyIntent.current = true;
      if (following.current) pauseFollowing();
      prefetchHistory();
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.target instanceof HTMLElement && event.target.closest('input, textarea, select, [contenteditable="true"]')) return;
    if (scrollKeys.has(event.key)) readerMoved();
    const movesUp = ['ArrowUp', 'PageUp', 'Home'].includes(event.key) || (event.key === ' ' && event.shiftKey && event.target === event.currentTarget);
    if (movesUp) { historyIntent.current = true; pauseFollowing(); prefetchHistory(); }
  }

  function onTouchMove(event: TouchEvent<HTMLDivElement>): void {
    if (event.defaultPrevented) return;
    readerMoved();
    const y = event.touches[0]?.clientY;
    if (y !== undefined && touchY.current !== undefined && y > touchY.current) {
      historyIntent.current = true;
      if (following.current) pauseFollowing();
      prefetchHistory();
    }
    touchY.current = y;
  }

  function onFocus(event: FocusEvent<HTMLDivElement>): void {
    if (event.target === event.currentTarget) return;
    const viewport = event.currentTarget;
    const bounds = viewport.getBoundingClientRect();
    const control = event.target.getBoundingClientRect();
    if (viewport.scrollTop < lastScrollTop.current || control.top < bounds.top || control.bottom > bounds.bottom) pauseFollowing();
  }

  return {
    viewportRef, contentRef, onScroll, showLatest, scrollToLatest, revealEntry, loadOlder,
    firstUnread: firstUnread?.identity === identity ? firstUnread.key : undefined, revealFirstUnread,
    historyLoading: historyState?.identity === identity && historyState.pending,
    historyError: historyState?.identity === identity ? historyState.error : undefined,
    historyAtStart: historyState?.identity === identity && !historyState.pending && historyState.error === undefined
      && historyState.from !== undefined && historyState.from === history?.cursor,
    onWheel, onPointerDown, onKeyDown, onFocus,
    onTouchStart: (event: TouchEvent<HTMLDivElement>) => { touchY.current = event.touches[0]?.clientY; },
    onTouchMove,
  };
}
