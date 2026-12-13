import { vi } from 'vitest';

/**
 * Holds every timer of the given delays on a clock the test runs out with pass(), in order of delay; every other timer runs as usual.
 * A deadline then passes at a chosen step of the test instead of after a real wait.
 */
export function holdTimers(delays: readonly number[]) {
  const nativeSetTimeout = globalThis.setTimeout, nativeClearTimeout = globalThis.clearTimeout;
  const held = new Map<object, { delay: number; run(): void }>();
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((callback: (...values: unknown[]) => void, delay?: number, ...args: unknown[]) => {
    if (delay === undefined || !delays.includes(delay)) return nativeSetTimeout(callback, delay, ...args);
    const handle = { ref() { return handle; }, unref() { return handle; }, hasRef: () => false };
    held.set(handle, { delay, run: () => callback(...args) });
    return handle;
  }) as typeof setTimeout);
  vi.spyOn(globalThis, 'clearTimeout').mockImplementation(handle => {
    if (handle && typeof handle === 'object' && held.delete(handle)) return;
    nativeClearTimeout(handle);
  });
  return {
    /** How many held timers are waiting, of one delay or of all. */
    count(delay?: number) { return [...held.values()].filter(timer => delay === undefined || timer.delay === delay).length; },
    /** Runs every held timer that is still waiting. */
    pass() {
      const due = [...held.values()].sort((a, b) => a.delay - b.delay);
      held.clear();
      for (const timer of due) timer.run();
    },
  };
}
