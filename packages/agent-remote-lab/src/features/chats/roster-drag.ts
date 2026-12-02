import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';

/**
 * Dragging in the Chats sidebar with pointer events: an assistant onto a group moves it there, and a group header between two
 * groups reorders them. The rules (`resolveDrop`) are pure over measured rectangles; the hook reads the rectangles, follows the
 * pointer and reports the drop. A mouse drags from the row or the header; a finger drags only from a handle, so the list still scrolls.
 */

/** What is dragged: an assistant (its row) or a group made by people (its header). */
export type DragSubject = { readonly kind: 'bot'; readonly key: string; readonly name: string; readonly groupId: string; readonly note?: string }
  | { readonly kind: 'group'; readonly groupId: string; readonly title: string };

/** A section of the list as measured on screen; `groupId` is absent for the default group, which is always last and never moves. */
export interface Slot { readonly key: string; readonly groupId?: string; readonly top: number; readonly bottom: number }

/** Where a drop would land: onto a group (`groupId` absent: the default group), or into a position among the groups people made. */
export type Drop = { readonly kind: 'into'; readonly groupId: string | undefined } | { readonly kind: 'place'; readonly index: number; readonly before?: string };

/**
 * The drop under a pointer at `y`. An assistant lands in the group whose section holds the pointer (the nearest one above or below
 * when it is between sections), and nothing when that is its own group. A group lands among the other groups people made, after
 * every one whose middle is above the pointer, and never below the default group; nothing when that is where it already is.
 */
export function resolveDrop(subject: DragSubject, y: number, slots: readonly Slot[], current?: { index: number }): Drop | undefined {
  if (!slots.length) return undefined;
  if (subject.kind === 'bot') {
    const inside = slots.find(slot => y >= slot.top && y <= slot.bottom)
      ?? slots.reduce((best, slot) => Math.min(Math.abs(y - slot.top), Math.abs(y - slot.bottom)) < Math.min(Math.abs(y - best.top), Math.abs(y - best.bottom)) ? slot : best);
    return inside.groupId === subject.groupId || inside.groupId === undefined && subject.groupId === '' ? undefined : { kind: 'into', groupId: inside.groupId };
  }
  const others = slots.filter(slot => slot.groupId !== undefined && slot.groupId !== subject.groupId);
  const index = others.filter(slot => (slot.top + slot.bottom) / 2 < y).length;
  if (current && index === current.index) return undefined;
  return { kind: 'place', index, ...(others[index] ? { before: others[index]!.groupId! } : {}) };
}

/** The nearest ancestor that scrolls. */
function scrollParent(node: HTMLElement | null): HTMLElement | undefined {
  for (let parent = node?.parentElement; parent; parent = parent.parentElement) if (/auto|scroll/.test(getComputedStyle(parent).overflowY) && parent.scrollHeight > parent.clientHeight) return parent;
  return undefined;
}
const THRESHOLD = 6;
const EDGE = 56;
export interface DragState { readonly subject: DragSubject; readonly x: number; readonly y: number; readonly drop?: Drop }

/** The sections of `list` as slots, read from `[data-chat-group]` (`data-group-id` when it is a stored group). */
export function measureSlots(list: HTMLElement): Slot[] {
  return [...list.querySelectorAll<HTMLElement>('[data-chat-group]')].map(section => { const box = section.getBoundingClientRect();
    return { key: section.dataset.chatGroup!, ...(section.dataset.groupId ? { groupId: section.dataset.groupId } : {}), top: box.top, bottom: box.bottom }; });
}

/**
 * `begin` goes on the `onPointerDown` of a row, a header or a handle. The list's scrolling ancestor scrolls under a drag held near its edges.
 * `currentIndex` is the position of a dragged group now, so dropping it there is no drop.
 */
export function useRosterDrag({ list, enabled, currentIndex, onBot, onGroup }: {
  list: RefObject<HTMLElement | null>; enabled: boolean; currentIndex(groupId: string): number;
  onBot(subject: Extract<DragSubject, { kind: 'bot' }>, target: string | undefined): void; onGroup(groupId: string, index: number): void;
}) {
  const [state, setState] = useState<DragState>();
  const stop = useRef<(() => void) | undefined>(undefined);
  const latest = useRef({ onBot, onGroup, currentIndex }); latest.current = { onBot, onGroup, currentIndex };
  useEffect(() => () => stop.current?.(), []);
  useEffect(() => { if (!enabled) stop.current?.(); }, [enabled]);

  function begin(subject: DragSubject, event: ReactPointerEvent, handle: boolean) {
    if (!enabled || stop.current) return;
    if (event.pointerType === 'mouse' ? event.button !== 0 : !handle) return;
    const pointerId = event.pointerId, origin = { x: event.clientX, y: event.clientY };
    let started = false, point = origin, frame = 0;
    const drop = (y: number) => list.current ? resolveDrop(subject, y, measureSlots(list.current), subject.kind === 'group' ? { index: latest.current.currentIndex(subject.groupId) } : undefined) : undefined;
    const paint = () => setState({ subject, x: point.x, y: point.y, ...(drop(point.y) ? { drop: drop(point.y)! } : {}) });
    // Near an edge the list scrolls under the pointer while it is held.
    const follow = () => {
      const scroller = scrollParent(list.current), area = scroller?.getBoundingClientRect();
      if (scroller && area) {
        const speed = point.y < area.top + EDGE ? -(1 - Math.max(0, point.y - area.top) / EDGE) : point.y > area.bottom - EDGE ? 1 - Math.max(0, area.bottom - point.y) / EDGE : 0;
        if (speed) { scroller.scrollTop += Math.round(speed * 14); paint(); }
      }
      frame = requestAnimationFrame(follow);
    };
    const move = (next: PointerEvent) => {
      if (next.pointerId !== pointerId) return;
      point = { x: next.clientX, y: next.clientY };
      if (!started) {
        if (Math.hypot(point.x - origin.x, point.y - origin.y) < THRESHOLD) return;
        started = true; document.documentElement.setAttribute('data-roster-dragging', ''); getSelection()?.removeAllRanges(); frame = requestAnimationFrame(follow);
      }
      next.preventDefault(); paint();
    };
    const finish = (commit: boolean) => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', cancel); window.removeEventListener('keydown', key, true);
      cancelAnimationFrame(frame); document.documentElement.removeAttribute('data-roster-dragging'); stop.current = undefined;
      if (!started) return;
      // The click that ends a drag opens nothing.
      const swallow = (click: Event) => { click.stopPropagation(); click.preventDefault(); };
      window.addEventListener('click', swallow, { capture: true, once: true }); setTimeout(() => window.removeEventListener('click', swallow, true), 0);
      const landed = commit ? drop(point.y) : undefined;
      setState(undefined);
      if (!landed) return;
      if (subject.kind === 'bot' && landed.kind === 'into') latest.current.onBot(subject, landed.groupId);
      else if (subject.kind === 'group' && landed.kind === 'place') latest.current.onGroup(subject.groupId, landed.index);
    };
    const up = (next: PointerEvent) => { if (next.pointerId === pointerId) finish(true); };
    const cancel = (next: PointerEvent) => { if (next.pointerId === pointerId) finish(false); };
    const key = (next: KeyboardEvent) => { if (next.key === 'Escape') { next.stopPropagation(); finish(false); } };
    window.addEventListener('pointermove', move, { passive: false }); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', cancel); window.addEventListener('keydown', key, true);
    stop.current = () => finish(false);
  }
  return { state, begin };
}
