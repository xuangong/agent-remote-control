import { markerCandidates, ownChildren, planReconcile, RECONCILE_INTERVAL_MS, type ReconcileRow } from './reconcile.js';
import type { LaunchMarker } from './launch-marker.js';
import type { EndOutcome } from './end-group.js';
import type { NativeProcessRegistry } from './registry.js';
import { formatLedger, ledgerAfter, parseLedger, planEarlierRun, type LedgerEntry } from './launch-ledger.js';

/**
 * Reconciler: the shell that carries out `reconcile.ts` every minute, and ends this run's children when the Controller stops.
 *
 * Contract.
 * - P1 `pass` reads the process table and the markers of the candidates, ends each untracked child and orphan the plan names, drops the registry
 *   entries whose process is gone, counts each case and logs one line per process ended. One pass runs at a time; a pass that fails changes nothing.
 * - P2 `endChildren` ends every child of this run that carries its marker, each with SIGTERM then SIGKILL on its group, and counts them as `restart`
 *   releases: what a stop or an update leaves behind is nothing.
 * - P3 `start` runs a pass at once and then every `RECONCILE_INTERVAL_MS`; `close` stops it. The first pass first ends what an earlier run left: each
 *   process its launch ledger names by pid and exact start time (`launch-ledger.ts`, R2), that process alone, never its group, so what a session
 *   started on purpose (a `nohup` gate, a runner) survives, and counts each as an `orphan`.
 * - P5 `record` writes the ledger: this run's session CLIs the registry lists now, by pid and the start time the table gives, and an earlier run's
 *   entry whose process could not be ended (R3). Every pass records, and the host records after each open or create, so a CLI is in the ledger
 *   from its launch. Writes run one at a time; a write that fails changes nothing else.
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
  /** The launch ledger in the Controller's state, and the reads it needs: start times by pid from the table, and the end of one process (not its group). */
  ledger?: { read(): Promise<string | undefined>; write(text: string): Promise<void>; startTimes(pids: readonly number[]): Promise<Map<number, number>>; endProcess(pid: number): Promise<EndOutcome> };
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

  let earlier: LedgerEntry[] = [];
  const unended = new Set<number>();
  let writing: Promise<void> = Promise.resolve();
  /** This run's CLIs by the start time the table gave when each was first seen; one whose start time changes is gone (its pid was reused). */
  const mine = new Map<number, number>();
  /** P3: the CLIs an earlier run recorded that still run as the same processes, each ended alone. */
  async function endEarlierRun(ledger: NonNullable<NativeReconcilerPorts['ledger']>): Promise<void> {
    earlier = parseLedger(await ledger.read().catch(() => undefined));
    const others = earlier.filter(entry => entry.launch !== ports.marker.launch);
    if (!others.length) return;
    const started = await ledger.startTimes(others.map(entry => entry.pid));
    for (const pid of planEarlierRun(earlier, started, ports.marker.launch)) {
      const outcome = await ledger.endProcess(pid).catch((): EndOutcome => 'alive');
      if (outcome === 'alive') { unended.add(pid); continue; }
      counts.orphan += 1;
      ports.registry.countRelease('reconciled');
      log({ event: 'native_process_reconciled', pid, why: 'orphan', outcome });
    }
  }
  /** P5 */
  function record(launches: readonly number[] = []): Promise<void> {
    const ledger = ports.ledger;
    if (!ledger) return Promise.resolve();
    writing = writing.then(async () => {
      const reported = [...launches, ...ports.registry.list().filter(entry => entry.kind === 'session' || entry.kind === 'one_shot').map(entry => entry.pid)]
        .filter(pid => Number.isSafeInteger(pid) && pid > 1);
      const pids = [...new Set([...reported, ...mine.keys(), ...unended])];
      const started = pids.length ? await ledger.startTimes(pids) : new Map<number, number>();
      for (const pid of reported) if (!mine.has(pid) && started.has(pid)) mine.set(pid, started.get(pid)!);
      for (const [pid, at] of mine) if (started.get(pid) !== at) mine.delete(pid);
      await ledger.write(formatLedger(ledgerAfter({ earlier, unended, mine, started, launch: ports.marker.launch })));
    }).catch(() => undefined);
    return writing;
  }
  async function once(first: boolean): Promise<void> {
    if (first && ports.ledger) await endEarlierRun(ports.ledger).catch(() => undefined);
    const rows = await ports.rows();
    const markers = await ports.markers(markerCandidates(rows, ports.controllerPid));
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
    await record();
  }
  const run = (first: boolean): Promise<void> => running ??= once(first).catch(() => undefined).finally(() => { running = undefined; });
  const pass = (): Promise<void> => run(false);
  return {
    pass,
    record,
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
