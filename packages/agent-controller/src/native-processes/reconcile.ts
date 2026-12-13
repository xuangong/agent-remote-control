import { parseLaunchMarker, type LaunchMarker } from './launch-marker.js';

/**
 * Reconciliation: which native processes this Controller started that its registry does not know, and which registry entries outlived their process.
 * Pure: the process table, the markers and the time are the caller's.
 *
 * Contract.
 * - Q1 A process is ours only by parent pid and launch marker, never by name: an `untracked` child has this Controller as its parent, carries this
 *   run's marker, is not in the registry, and has run at least `graceMs` (so a spawn whose registration is under way is left alone). A child whose
 *   start time is unknown is left alone.
 * - Q2 An `orphan` carries this Controller's marker and has lost the process that started it. From an earlier run (a Controller that crashed or
 *   updated) it is ended at once whatever adopted it: pid 1, no process of the table, or a process without that run's marker, as a Linux subreaper
 *   (`systemd --user`) adopts what a killed Controller left; one whose parent carries the same marker goes with its parent's group. From this run
 *   (what a CLI that died left behind), it must be parentless (pid 1 or no process of the table) and unregistered past `graceMs`.
 * - Q3 A process with no marker, another Controller's marker, this Controller's own pid, or a pid under 2 is never chosen.
 * - Q4 `gone` lists the registered pids the table no longer shows.
 */
export interface ReconcileRow { pid: number; ppid: number; started?: number }
export interface ReconcilePlan { end: Array<{ pid: number; why: 'untracked' | 'orphan' }>; gone: number[] }

/** Reconciliation looks again every minute. An untracked process is left alone for as long as an idle runtime is (`IDLE_RELEASE_GRACE_MS`): nothing needs one longer. */
export const RECONCILE_INTERVAL_MS = 60_000;
export const UNTRACKED_GRACE_MS = 10 * 60_000;

export function planReconcile(input: { rows: readonly ReconcileRow[]; markers: ReadonlyMap<number, string>; controllerPid: number; marker: LaunchMarker;
  registered: ReadonlySet<number>; now: number; graceMs?: number }): ReconcilePlan {
  const graceMs = input.graceMs ?? UNTRACKED_GRACE_MS;
  const present = new Set(input.rows.map(row => row.pid));
  const end: ReconcilePlan['end'] = [];
  for (const row of input.rows) {
    if (row.pid < 2 || row.pid === input.controllerPid) continue;
    const marker = parseLaunchMarker(input.markers.get(row.pid));
    if (!marker || marker.controller !== input.marker.controller) continue;
    const thisRun = marker.launch === input.marker.launch;
    const unregisteredPastGrace = !input.registered.has(row.pid) && row.started !== undefined && input.now - row.started >= graceMs;
    const parentless = row.ppid === 1 || !present.has(row.ppid);
    if (row.ppid === input.controllerPid) { if (thisRun && unregisteredPastGrace) end.push({ pid: row.pid, why: 'untracked' }); }
    else if (thisRun ? parentless && unregisteredPastGrace : parentless || input.markers.get(row.ppid) !== input.markers.get(row.pid)) end.push({ pid: row.pid, why: 'orphan' });
  }
  return { end, gone: [...input.registered].filter(pid => !present.has(pid)) };
}

/**
 * The pids whose marker is worth reading: this Controller's children and processes whose parent is gone; `every` reads every process but the
 * Controller, which the first pass does, so an earlier run's CLI a subreaper adopted is found too (the platform reads only the markers it may).
 */
export function markerCandidates(rows: readonly ReconcileRow[], controllerPid: number, every = false): number[] {
  const present = new Set(rows.map(row => row.pid));
  return rows.filter(row => row.pid > 1 && row.pid !== controllerPid && (every || row.ppid === controllerPid || row.ppid === 1 || !present.has(row.ppid))).map(row => row.pid);
}

/** The children of this run of the Controller that carry its marker: what a clean stop ends. */
export function ownChildren(rows: readonly ReconcileRow[], markers: ReadonlyMap<number, string>, controllerPid: number, marker: LaunchMarker): number[] {
  return rows.filter(row => row.ppid === controllerPid && row.pid > 1 && row.pid !== controllerPid).filter(row => {
    const own = parseLaunchMarker(markers.get(row.pid));
    return own?.controller === marker.controller && own.launch === marker.launch;
  }).map(row => row.pid);
}
