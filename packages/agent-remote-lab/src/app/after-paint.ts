// Work that follows the shared feeds but shows nothing in a conversation's rows (the app badge, a Host list refresh, a roster read
// again) runs after the frame it was asked for has painted, once however many pushes asked for it, so the first rows and each
// push's rows paint first.

export interface PaintScheduler {
  /** Calls back before the next paint (requestAnimationFrame). */
  frame(callback: () => void): number;
  cancelFrame(handle: number): void;
  /** Calls back after the current task (a zero-delay timer): after the frame's paint when called from `frame`. */
  later(callback: () => void): number;
  cancelLater(handle: number): void;
  /** A hidden page paints no frames, so its work runs after the current task instead. */
  hidden(): boolean;
}

export const browserPaintScheduler: PaintScheduler = {
  frame: callback => requestAnimationFrame(callback),
  cancelFrame: handle => cancelAnimationFrame(handle),
  later: callback => setTimeout(callback, 0) as unknown as number,
  cancelLater: handle => clearTimeout(handle),
  hidden: () => typeof document !== 'undefined' && document.visibilityState === 'hidden',
};

export interface AfterPaint {
  /** Asks for the work; requests before it runs are one run. */
  request(): void;
  /** Drops a requested run; a later request asks again. */
  cancel(): void;
}

/** `work` once after the next paint, however often it is requested before then. */
export function afterPaint(work: () => void, scheduler: PaintScheduler = browserPaintScheduler): AfterPaint {
  let frame: number | undefined, task: number | undefined;
  const run = () => { frame = task = undefined; work(); };
  return {
    request() {
      if (frame !== undefined || task !== undefined) return;
      if (scheduler.hidden()) task = scheduler.later(run);
      else frame = scheduler.frame(() => { frame = undefined; task = scheduler.later(run); });
    },
    cancel() {
      if (frame !== undefined) scheduler.cancelFrame(frame);
      if (task !== undefined) scheduler.cancelLater(task);
      frame = task = undefined;
    },
  };
}

/**
 * Subscribes `work` to a feed so it runs after the paint of each change, coalesced; with `initial`, also once after the next paint
 * without a change. Returns the unsubscription, which also drops a run still waiting.
 */
export function subscribeAfterPaint(subscribe: (listener: () => void) => () => void, work: () => void,
  { initial = false, scheduler = browserPaintScheduler }: { initial?: boolean; scheduler?: PaintScheduler } = {}): () => void {
  const pending = afterPaint(work, scheduler);
  const unsubscribe = subscribe(pending.request);
  if (initial) pending.request();
  return () => { unsubscribe(); pending.cancel(); };
}
