import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { contextMenuEvents, LONG_PRESS_MS } from './ContextMenu.js';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

const target = document.createElement('button');
const pointer = (pointerType: string, x = 10, y = 20, pointerId = 1) => ({ pointerType, pointerId, clientX: x, clientY: y, target }) as never;
const click = () => { const event = { preventDefault: vi.fn(), stopPropagation: vi.fn() }; return event; };

it('opens the menu at a finger held still for a long press, and the lift after it opens nothing', () => {
  const open = vi.fn(() => true), events = contextMenuEvents(open, { longPress: true });
  events.onPointerDown!(pointer('touch'));
  vi.advanceTimersByTime(LONG_PRESS_MS - 1);
  expect(open).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(open).toHaveBeenCalledWith({ target, point: { x: 10, y: 20 } });
  events.onPointerUp!();
  const lift = click();
  events.onClickCapture!(lift as never);
  expect(lift.preventDefault).toHaveBeenCalled();
  expect(lift.stopPropagation).toHaveBeenCalled();
  // The next tap is a tap.
  const tap = click();
  events.onClickCapture!(tap as never);
  expect(tap.preventDefault).not.toHaveBeenCalled();
});

it('opens nothing for a finger that moves (a scroll), lifts early, or a mouse; nor without longPress', () => {
  const open = vi.fn(() => true), events = contextMenuEvents(open, { longPress: true });
  events.onPointerDown!(pointer('touch'));
  events.onPointerMove!(pointer('touch', 10, 40));
  vi.advanceTimersByTime(LONG_PRESS_MS);
  events.onPointerDown!(pointer('touch'));
  events.onPointerMove!(pointer('touch', 14, 24));
  events.onPointerUp!();
  vi.advanceTimersByTime(LONG_PRESS_MS);
  events.onPointerDown!(pointer('mouse'));
  vi.advanceTimersByTime(LONG_PRESS_MS);
  expect(open).not.toHaveBeenCalled();
  expect(contextMenuEvents(open)).not.toHaveProperty('onPointerDown');
});

it('takes the browser\'s own long-press menu for the press, at once, and keeps it away', () => {
  const open = vi.fn(() => true), events = contextMenuEvents(open, { longPress: true });
  events.onPointerDown!(pointer('touch'));
  const preventDefault = vi.fn();
  events.onContextMenu({ defaultPrevented: false, nativeEvent: { pointerType: 'touch' }, target, preventDefault } as never);
  expect(preventDefault).toHaveBeenCalled();
  expect(open).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(LONG_PRESS_MS);
  expect(open).toHaveBeenCalledTimes(1);
});
