import { machineRowKey, type MachineHistory, type MachineStatus } from '@orchardworks/agent-remote-protocol';

/**
 * Machine view: what the "What uses this machine" panel shows of a status, as pure functions.
 *
 * Contract.
 * - `viewRows(status)` is every row the status lists: the Controller, each session, and the programs (the Controller's helpers and the other programs), as `{ key, kind, cpu, rss, ... }`.
 * - `stableOrder(previous, rows, metric)` orders row keys by the metric, largest first, but keeps the order of `previous` unless a row is clearly ahead of the one above it: by more than
 *   `CLEAR_SHARE` of that row's value and by more than `CLEAR_STEP[metric]` in absolute terms. Rows that are new join at the end and rise only as far as they are clearly ahead; rows that
 *   are gone leave. With no `previous` the order is the plain sort. A tick therefore reorders rows only on a clear cross.
 * - `shownRows(order, rows, limit)` keeps every row except the other programs beyond the first `limit` of the order, so a program row does not appear and vanish at the edge.
 * - `remainderOf(status, shown)` is the row that closes the sum: the status's remainder plus every program not shown, with how many programs that is.
 * - `seriesOf(history, key)` is a row's CPU series, and `remainderSeries` the remainder's, summing the programs not shown: aligned with `history.at`, `null` for a gap.
 * - `chartPoints(at, values, ...)` turns a series into line segments in the chart's own coordinates: one segment per run of numbers, broken at a gap or a missing interval.
 *
 * Ports: none; pure functions.
 */
export type SortMetric = 'cpu' | 'memory';
export interface ViewRow { key: string; kind: 'controller' | 'session' | 'helper' | 'program'; cpu: number; rss: number; pid?: number; count?: number; name?: string; providerId?: string; title?: string;
  endable?: boolean; address?: string; ageMs?: number;
  /** A program that `end-program` would take, and whether ending it may cut the owner's own connection. */
  warns?: 'connection' }

/** A row passes the one above it only when it leads by this share of that row's value and by this much besides. */
export const CLEAR_SHARE = 0.2;
export const CLEAR_STEP: Record<SortMetric, number> = { cpu: 0.01, memory: 64 * 2 ** 20 };
/** How many of the other programs are listed; the rest are in the remainder row. */
export const PROGRAM_ROWS = 8;

export function viewRows(status: MachineStatus): ViewRow[] {
  return [
    ...status.processes.map((process): ViewRow => ({ key: machineRowKey(process), kind: process.kind === 'controller' ? 'controller' : 'session', cpu: process.cpu, rss: process.rss, pid: process.pid,
      ...(process.providerId ? { providerId: process.providerId } : {}), ...(process.title ? { title: process.title } : {}), ...(process.address ? { address: process.address } : {}),
      ...(process.ageMs === undefined ? {} : { ageMs: process.ageMs }), endable: process.endable })),
    ...status.programs.map((program): ViewRow => ({ key: program.key, kind: program.relation === 'helper' ? 'helper' : 'program', cpu: program.cpu, rss: program.rss, count: program.count, name: program.name, ...(program.endable === undefined ? {} : { endable: program.endable }), ...(program.warns ? { warns: program.warns } : {}) })),
  ];
}

const value = (row: Pick<ViewRow, 'cpu' | 'rss'>, metric: SortMetric) => metric === 'cpu' ? row.cpu : row.rss;

export function stableOrder(previous: readonly string[] | undefined, rows: readonly ViewRow[], metric: SortMetric): string[] {
  const byKey = new Map(rows.map(row => [row.key, row]));
  if (!previous) return [...rows].sort((a, b) => value(b, metric) - value(a, metric) || a.key.localeCompare(b.key)).map(row => row.key);
  const order = [...previous.filter(key => byKey.has(key)), ...rows.map(row => row.key).filter(key => !previous.includes(key))];
  const clearlyAhead = (upper: string, lower: string) => {
    const a = value(byKey.get(upper)!, metric), b = value(byKey.get(lower)!, metric);
    return b - a > Math.max(CLEAR_STEP[metric], a * CLEAR_SHARE);
  };
  for (let pass = 0, moved = true; moved && pass < order.length; pass++) {
    moved = false;
    for (let index = order.length - 1; index > 0; index--) {
      if (clearlyAhead(order[index - 1]!, order[index]!)) { [order[index - 1], order[index]] = [order[index]!, order[index - 1]!]; moved = true; }
    }
  }
  return order;
}

export function shownRows(order: readonly string[], rows: readonly ViewRow[], limit = PROGRAM_ROWS): ViewRow[] {
  const byKey = new Map(rows.map(row => [row.key, row]));
  let programs = 0;
  return order.flatMap(key => {
    const row = byKey.get(key);
    if (!row) return [];
    if (row.kind === 'program' && ++programs > limit) return [];
    return [row];
  });
}

export function remainderOf(status: MachineStatus, shown: readonly ViewRow[]): { rss: number; cpu: number; count: number } {
  const keys = new Set(shown.map(row => row.key));
  const hidden = status.programs.filter(program => !keys.has(program.key));
  return { rss: status.others.rss + hidden.reduce((sum, program) => sum + program.rss, 0), cpu: status.others.cpu + hidden.reduce((sum, program) => sum + program.cpu, 0),
    count: status.morePrograms + hidden.length };
}

export const seriesOf = (history: MachineHistory | undefined, key: string): Array<number | null> => history?.rows[key] ?? [];

export function remainderSeries(history: MachineHistory | undefined, status: MachineStatus, shown: readonly ViewRow[]): Array<number | null> {
  if (!history) return [];
  const keys = new Set(shown.map(row => row.key)), hidden = status.programs.filter(program => !keys.has(program.key)).map(program => history.rows[program.key] ?? []);
  return (history.rows.others ?? []).map((base, index) => base === null ? null : Math.min(1, base + hidden.reduce((sum, series) => sum + (series[index] ?? 0), 0)));
}

export interface ChartGeometry { width: number; height: number; /** User units per second. */ perSecond: number; /** The time at x = 0. */ origin: number }
/** Segments of a series as `[x, y][]` runs: broken at a gap (`null`) and where more than 2.5 intervals passed between points. `max` is the value at the top. */
export function chartPoints(at: readonly number[], values: ReadonlyArray<number | null>, geometry: ChartGeometry, max: number, intervalMs: number): Array<Array<[number, number]>> {
  const runs: Array<Array<[number, number]>> = [];
  let run: Array<[number, number]> | undefined, last = Number.NEGATIVE_INFINITY;
  at.forEach((time, index) => {
    const item = values[index];
    if (item === null || item === undefined || !Number.isFinite(item)) { run = undefined; return; }
    if (!run || time - last > intervalMs * 2.5) { run = []; runs.push(run); }
    last = time;
    const clamped = Math.max(0, Math.min(1, max > 0 ? item / max : 0));
    run.push([Math.round((time - geometry.origin) / 1000 * geometry.perSecond * 100) / 100, Math.round((geometry.height - clamped * geometry.height) * 100) / 100]);
  });
  return runs;
}
/** The path of the runs: a line through each, or a lone point as a short dash so a single sample is still visible. */
export const linePath = (runs: Array<Array<[number, number]>>): string => runs.map(run => run.length === 1 ? `M${run[0]![0] - 0.5} ${run[0]![1]}L${run[0]![0]} ${run[0]![1]}` : `M${run.map(([x, y]) => `${x} ${y}`).join('L')}`).join('');
/** The same runs closed down to the baseline, for the soft area under a curve. */
export const areaPath = (runs: Array<Array<[number, number]>>, height: number): string => runs.filter(run => run.length > 1).map(run => `M${run[0]![0]} ${height}L${run.map(([x, y]) => `${x} ${y}`).join('L')}L${run.at(-1)![0]} ${height}Z`).join('');
