import { describe, expect, it, vi } from 'vitest';
import { afterPaint, subscribeAfterPaint, type PaintScheduler } from './after-paint.js';

/** A scheduler whose frames and tasks run when the test says. */
function manualScheduler({ hidden = false } = {}) {
  const frames = new Map<number, () => void>(), tasks = new Map<number, () => void>();
  let next = 1;
  const scheduler: PaintScheduler = {
    frame: callback => { frames.set(next, callback); return next++; },
    cancelFrame: handle => { frames.delete(handle); },
    later: callback => { tasks.set(next, callback); return next++; },
    cancelLater: handle => { tasks.delete(handle); },
    hidden: () => hidden,
  };
  const drain = (queue: Map<number, () => void>) => { const due = [...queue.values()]; queue.clear(); for (const callback of due) callback(); };
  return { scheduler, paint: () => drain(frames), task: () => drain(tasks), pending: () => frames.size + tasks.size };
}

describe('afterPaint', () => {
  it('runs the work once after the frame paints, however often it was requested', () => {
    const clock = manualScheduler(), work = vi.fn();
    const pending = afterPaint(work, clock.scheduler);
    pending.request(); pending.request(); pending.request();
    expect(work).not.toHaveBeenCalled();
    clock.paint();
    expect(work).not.toHaveBeenCalled();
    clock.task();
    expect(work).toHaveBeenCalledTimes(1);
    pending.request(); clock.paint(); clock.task();
    expect(work).toHaveBeenCalledTimes(2);
  });

  it('runs after the current task on a hidden page, which paints no frames', () => {
    const clock = manualScheduler({ hidden: true }), work = vi.fn();
    afterPaint(work, clock.scheduler).request();
    clock.task();
    expect(work).toHaveBeenCalledTimes(1);
  });

  it('drops a requested run on cancel, before and after the frame', () => {
    const clock = manualScheduler(), work = vi.fn();
    const pending = afterPaint(work, clock.scheduler);
    pending.request(); pending.cancel();
    expect(clock.pending()).toBe(0);
    pending.request(); clock.paint(); pending.cancel(); clock.task();
    expect(work).not.toHaveBeenCalled();
  });
});

describe('subscribeAfterPaint', () => {
  const feed = () => {
    const listeners = new Set<() => void>();
    return { subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); }, push: () => { for (const listener of listeners) listener(); }, listeners };
  };

  it('follows a burst of pushes with one run after their paint', () => {
    const clock = manualScheduler(), source = feed(), work = vi.fn();
    subscribeAfterPaint(source.subscribe, work, { scheduler: clock.scheduler });
    expect(clock.pending()).toBe(0);
    source.push(); source.push(); source.push();
    clock.paint(); clock.task();
    expect(work).toHaveBeenCalledTimes(1);
  });

  it('with initial, runs once after the first paint without a push', () => {
    const clock = manualScheduler(), source = feed(), work = vi.fn();
    subscribeAfterPaint(source.subscribe, work, { initial: true, scheduler: clock.scheduler });
    expect(work).not.toHaveBeenCalled();
    clock.paint(); clock.task();
    expect(work).toHaveBeenCalledTimes(1);
  });

  it('unsubscribes and drops a run still waiting', () => {
    const clock = manualScheduler(), source = feed(), work = vi.fn();
    const stop = subscribeAfterPaint(source.subscribe, work, { initial: true, scheduler: clock.scheduler });
    stop();
    clock.paint(); clock.task(); source.push(); clock.paint(); clock.task();
    expect(work).not.toHaveBeenCalled();
    expect(source.listeners.size).toBe(0);
  });
});
