import { markerCandidates, ownChildren, planReconcile, RECONCILE_INTERVAL_MS, type ReconcileRow } from './reconcile.js';
import type { LaunchMarker } from './launch-marker.js';
import type { EndOutcome } from './end-group.js';
import type { NativeProcessRegistry } from './registry.js';

/**
 * Reconciler: the shell that carries out `reconcile.ts` every minute, and ends this run's children when the Controller stops.
 *
 * Contract.
 * - P1 `pass` reads the process table and the markers of the candidates, ends each untracked child and orphan the plan names, drops the registry
 *   entries whose process is gone, counts each case and logs one line per process ended. One pass runs at a time; a pass that fails changes nothing.
 * - P2 `endChildren` ends every child of this run that carries its marker, each with SIGTERM then SIGKILL on its group, and counts them as `restart`
 *   releases: what a stop or an update leaves behind is nothing.
 * - P3 `start` runs a pass at once (an earlier run's orphans go first), which reads the marker of every process so it also finds those a subreaper
 *   adopted, and then a pass every `RECONCILE_INTERVAL_MS` that reads only the candidates' markers; `close` stops it.
 * - P4 `earlierRunEnded` resolves once that first pass is over (at once before `start`, and whether the pass ended anything or failed), so a session
 *   open that waits for it never finds a CLI an earlier run left writing and takes it for a terminal outside the Controller.
 *
 * Ports: the table, the markers, the end of one process, the registry, the clock, the diagnostic line and the timer.
 */
export interface NativeReconcilerPorts {
  controllerPid: number;
  marker: LaunchMarker;
  registry: NativeProcessRegistry;
  rows(): Promise<ReconcileRow[]>;
  markers(pids: readonly number[]): Promise<Map<number, string>>;
  end(pid: number): Promise<EndOutcome>;
  now(): number;
  diagnostic?(event: { event: 'native_process_reconciled'; pid: number; why: 'untracked' | 'orphan' | 'restart'; outcome: EndOutcome }): void;
  graceMs?: number;
  schedule?(pass: () => void, ms: number): () => void;
}
export interface ReconcileCounts { untracked: number; orphan: number; gone: number; passes: number }

export function createNativeReconciler(ports: NativeReconcilerPorts) {
  const counts: ReconcileCounts = { untracked: 0, orphan: 0, gone: 0, passes: 0 };
  let running: Promise<void> | undefined;
  let cancel: (() => void) | undefined;
  let firstPass: Promise<void> = Promise.resolve();
  const log = (event: Parameters<NonNullable<NativeReconcilerPorts['diagnostic']>>[0]) => { try { ports.diagnostic?.(event); } catch { /* Logging never changes what is ended. */ } };

  async function once(every: boolean): Promise<void> {
    const rows = await ports.rows();
    const markers = await ports.markers(markerCandidates(rows, ports.controllerPid, every));
    const registered = new Set(ports.registry.list().map(entry => entry.pid));
    const plan = planReconcile({ rows, markers, controllerPid: ports.controllerPid, marker: ports.marker, registered, now: ports.now(), ...(ports.graceMs === undefined ? {} : { graceMs: ports.graceMs }) });
    for (const pid of plan.gone) { ports.registry.unregister(pid); counts.gone += 1; }
    for (const { pid, why } of plan.end) {
      const outcome = await ports.end(pid).catch((): EndOutcome => 'alive');
      if (outcome === 'alive') continue;
      counts[why] += 1;
      ports.registry.countRelease('reconciled');
      log({ event: 'native_process_reconciled', pid, why, outcome });
    }
    counts.passes += 1;
  }
  const run = (every: boolean): Promise<void> => running ??= once(every).catch(() => undefined).finally(() => { running = undefined; });
  const pass = (): Promise<void> => run(false);
  return {
    pass,
    async endChildren(): Promise<number> {
      const rows = await ports.rows().catch(() => []);
      const pids = ownChildren(rows, await ports.markers(rows.filter(row => row.ppid === ports.controllerPid).map(row => row.pid)).catch(() => new Map<number, string>()), ports.controllerPid, ports.marker);
      const outcomes = await Promise.all(pids.map(async pid => ({ pid, outcome: await ports.end(pid).catch((): EndOutcome => 'alive') })));
      let ended = 0;
      for (const { pid, outcome } of outcomes) {
        if (outcome === 'alive') continue;
        if (outcome !== 'exited') { ended += 1; ports.registry.countRelease('restart'); }
        ports.registry.unregister(pid);
        log({ event: 'native_process_reconciled', pid, why: 'restart', outcome });
      }
      return ended;
    },
    counts: (): ReconcileCounts => ({ ...counts }),
    earlierRunEnded: (): Promise<void> => firstPass,
    start(): void {
      if (cancel) return;
      firstPass = run(true);
      const schedule = ports.schedule ?? ((run, ms) => { const timer = setInterval(run, ms); timer.unref?.(); return () => clearInterval(timer); });
      cancel = schedule(() => { void pass(); }, RECONCILE_INTERVAL_MS);
    },
    close(): void { cancel?.(); cancel = undefined; },
  };
}
export type NativeReconciler = ReturnType<typeof createNativeReconciler>;
