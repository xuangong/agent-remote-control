import type { RequestScope } from './request-scope.js';

/**
 * Watchdog: a request still open past its deadline is a hang, reported once, while it keeps running; the existing deadlines and fallbacks (resume,
 * release, rollback, force-end) are what end it.
 *
 * Contract.
 * - D1 A registered request is a hang once `deadlineOf(scope)` ms have passed since it started; `onHang` is called once for it, then never again.
 * - D2 A request that finishes before its deadline is never reported.
 * - D3 The watchdog scans every `scanMs` (default 1 s) and only while a request is open: with none open it holds no timer.
 * - D4 `onHang` failing, or throwing, changes nothing.
 *
 * Ports: the clock and the scan timer.
 */
export interface WatchdogTimer { every(callback: () => void, ms: number): () => void }
const intervalTimer: WatchdogTimer = { every(callback, ms) { const timer = setInterval(callback, ms); timer.unref?.(); return () => clearInterval(timer); } };

export interface Watchdog { watch(scope: RequestScope): () => void; open(): number }

export function createWatchdog(options: { now(): number; deadlineOf(scope: RequestScope): number; onHang(scope: RequestScope): void; scanMs?: number; timer?: WatchdogTimer }): Watchdog {
  const timer = options.timer ?? intervalTimer;
  const open = new Set<RequestScope>();
  let stop: (() => void) | undefined;
  const scan = () => {
    const at = options.now();
    for (const scope of open) {
      if (scope.hung || at - scope.startedAt < options.deadlineOf(scope)) continue;
      scope.hung = true;
      try { options.onHang(scope); } catch { /* A report that fails cannot change the request. */ }
    }
  };
  return {
    open: () => open.size,
    watch(scope) {
      open.add(scope);
      stop ??= timer.every(scan, options.scanMs ?? 1000);
      return () => { open.delete(scope); if (!open.size) { stop?.(); stop = undefined; } };
    },
  };
}
