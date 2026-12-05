import { MACHINE_SAMPLE_INTERVAL_MS, MACHINE_STATUS_PROCESS_LIMIT, type MachineHistory } from '@orchardworks/agent-remote-protocol';
import type { ProcessRow } from '../host-processes.js';
import { machineShare, shareOfMachine, treeSeconds, type CpuTotals } from './cpu-delta.js';
import { groupPrograms, isSamplingCommand, programKey } from './program-groups.js';
import { programVerdict } from './program-protection.js';
import { createSampleRing, type RingPoint } from './sample-ring.js';
import type { TrackedProcess } from './types.js';

/**
 * Machine sampler: the figures of the machine now, measured between this sample and the one before it, with a short memory of the last two minutes, kept only while someone watches.
 *
 * Contract.
 * - One sample is one process-table read, one read of the machine's cumulative processor times and one memory read. CPU is the increase since the previous sample, so it is the current figure
 *   and needs no wait; the very first read takes a baseline, waits `bootstrapMs`, and takes the sample it reports.
 * - The rows are the Controller process and each tracked session tree, largest memory first and at most `MACHINE_STATUS_PROCESS_LIMIT`; `more` counts the session trees beyond that. The programs
 *   are the process groups of one program each (`program-groups.ts`): the helpers the Controller runs that are not sessions (at most 4), then the busiest eight and the largest eight of everything
 *   else, named by the program only; `morePrograms` counts the groups not listed. `others` is the remainder: `memory.used` less the listed rows' and programs' memory, and the machine's CPU less
 *   theirs, never below zero, so rows, programs and remainder add up to the meters. The commands that measure the machine are never listed. A row's CPU is the share of the whole machine (all cores = 1), the unit of the machine's own figure.
 * - `basis` is `current` when the CPU figures are deltas (or Windows' instantaneous counter) and `average` when the platform gave nothing to subtract and the operating system's running average is used.
 * - A watch lease: `read({ watch: true })` keeps sampling every `intervalMs` for `leaseMs` after the last such read, then stops by itself. A read without `watch` samples only when the newest sample is
 *   older than 1.5 intervals, and starts no loop. Nothing runs while nobody asks.
 * - A sample that fails leaves a gap (`null`) in the history, never a zero, and the next sample is measured from the last good one. The tracked sessions are re-read every `trackedEveryMs`, not each sample.
 * - `history` is the ring's content: at most `capacity` points. `stop()` ends the loop.
 *
 * Ports: now, cpu totals, memory, process rows, tracked sessions, timers (later, sleep). Mutable state: the previous and latest samples, the ring, the lease.
 */
export interface MachineSamplerPorts {
  platform: NodeJS.Platform;
  now(): number;
  cpuCount(): number;
  cpuTotals(): CpuTotals;
  memory(): Promise<{ total: number; used: number }>;
  processRows(): Promise<ProcessRow[]>;
  tracked(): Promise<TrackedProcess[]>;
  controllerPid: number;
  controllerRss(): number;
  /** Runs `work` once after `ms`; returns a function that cancels it. */
  later(ms: number, work: () => void): () => void;
  sleep(ms: number): Promise<void>;
}
export interface MachineSamplerOptions { intervalMs?: number; leaseMs?: number; bootstrapMs?: number; capacity?: number; trackedEveryMs?: number }

export interface DerivedRow { key: string; kind: 'controller' | 'native'; pid: number; providerId?: string; title?: string; address?: string; ageMs?: number; endable: boolean; rss: number; cpu: number }
export interface DerivedProgram { key: string; name: string; count: number; relation: 'helper' | 'other'; rss: number; cpu: number; endable?: boolean; warns?: 'connection' }
export interface DerivedSample {
  at: number; cpu: number; basis: 'current' | 'average'; memory: { total: number; used: number };
  rows: DerivedRow[]; more: number; programs: DerivedProgram[]; morePrograms: number; others: { rss: number; cpu: number };
}
interface RawSample { at: number; cpu: CpuTotals; memory: { total: number; used: number }; rows: ProcessRow[] }

/** The most program groups a sample lists: the busiest by processor and the largest by memory, and the Controller's own helpers. */
const PROGRAM_BY_CPU = 8, PROGRAM_BY_MEMORY = 8, HELPER_LIMIT = 4;

/** The pure part: what a sample means against the one before it. */
export function deriveSample(previous: RawSample | undefined, current: RawSample, context: { platform: NodeJS.Platform; cpuCount: number; controllerPid: number; controllerRss: number; tracked: readonly TrackedProcess[] }): DerivedSample {
  // The commands that measure the machine are the Controller's children while they run; they never appear in the list.
  const rows = current.rows.filter(row => !(row.ppid === context.controllerPid && isSamplingCommand(row.command)));
  const cpus = Math.max(1, context.cpuCount);
  const children = new Map<number, ProcessRow[]>();
  for (const row of rows) children.set(row.ppid, [...children.get(row.ppid) ?? [], row]);
  const byPid = new Map(rows.map(row => [row.pid, row]));
  const covered = new Set<number>();
  const members = (root: number, include = true): ProcessRow[] => {
    const found: ProcessRow[] = [], stack = [root];
    while (stack.length) {
      const pid = stack.pop()!;
      if (covered.has(pid)) continue;
      covered.add(pid);
      const row = byPid.get(pid);
      if (row && (include || pid !== root)) found.push(row);
      for (const child of children.get(pid) ?? []) stack.push(child.pid);
    }
    return found;
  };
  const elapsed = previous ? current.at - previous.at : 0;
  const before = new Map((previous?.rows ?? []).flatMap(row => row.seconds === undefined ? [] : [[row.pid, row.seconds] as const]));
  const deltas = !!previous && elapsed > 0 && rows.some(row => row.seconds !== undefined);
  const basis: DerivedSample['basis'] = deltas || context.platform === 'win32' ? 'current' : 'average';
  const cpuOf = (list: readonly ProcessRow[]) => deltas ? shareOfMachine(treeSeconds(list, before), elapsed, cpus) : Math.min(1, list.reduce((sum, row) => sum + row.cpu, 0) / cpus);
  const sum = (list: readonly ProcessRow[]) => list.reduce((total, row) => total + row.memory, 0);
  // Sessions first, so a session's own processes are not folded into the Controller's helpers.
  const trees = context.tracked.filter(item => item.pid !== context.controllerPid && !!byPid.get(item.pid)).map(item => ({ item, list: members(item.pid) }));
  covered.add(context.controllerPid);
  const self = byPid.get(context.controllerPid);
  const helperRows = (children.get(context.controllerPid) ?? []).flatMap(child => members(child.pid));
  const controllerRow: DerivedRow = { key: 'controller', kind: 'controller', pid: context.controllerPid, endable: false, rss: self?.memory ?? context.controllerRss, cpu: self ? cpuOf([self]) : 0 };
  const sessions: DerivedRow[] = trees.map(({ item, list }) => ({ key: `p${item.pid}`, kind: 'native' as const, pid: item.pid, providerId: item.providerId, ...(item.title ? { title: item.title.slice(0, 200) } : {}),
    address: item.address, ...(item.ageMs === undefined ? {} : { ageMs: Math.max(0, Math.round(item.ageMs)) }), endable: item.alive, rss: sum(list), cpu: cpuOf(list) }));
  const ranked = [controllerRow, ...sessions].sort((a, b) => b.rss - a.rss);
  const listed = ranked.slice(0, MACHINE_STATUS_PROCESS_LIMIT);
  const groupRows = new Map<string, readonly ProcessRow[]>();
  const groupOf = (list: readonly ProcessRow[], relation: DerivedProgram['relation']): DerivedProgram[] => groupPrograms(list, context.platform)
    .map(group => { const key = programKey(group.name, relation); groupRows.set(key, group.rows); return { key, name: group.name.slice(0, 120), count: group.rows.length, relation, rss: sum(group.rows), cpu: cpuOf(group.rows) }; });
  // Whether `end-program` would take a listed program, by the same verdict it applies: a program the Controller runs has no such action.
  const trackedPids = context.tracked.map(item => item.pid);
  const withVerdict = (program: DerivedProgram): DerivedProgram => {
    if (program.relation !== 'other') return program;
    const verdict = programVerdict(groupRows.get(program.key) ?? [], { platform: context.platform, controllerPid: context.controllerPid, table: rows, trackedPids });
    return { ...program, endable: verdict.ok, ...(verdict.ok && verdict.warns ? { warns: verdict.warns } : {}) };
  };
  const helpers = groupOf(helperRows, 'helper').sort((a, b) => b.rss - a.rss);
  const rest = groupOf(rows.filter(row => !covered.has(row.pid)), 'other');
  const byCpu = [...rest].sort((a, b) => b.cpu - a.cpu || b.rss - a.rss), byMemory = [...rest].sort((a, b) => b.rss - a.rss);
  const chosen = new Map<string, DerivedProgram>();
  for (const program of [...byCpu.slice(0, PROGRAM_BY_CPU), ...byMemory.slice(0, PROGRAM_BY_MEMORY)]) chosen.set(program.key, program);
  const programs = [...helpers.slice(0, HELPER_LIMIT), ...[...chosen.values()].sort((a, b) => b.rss - a.rss).map(withVerdict)];
  // Without a previous sample the machine's figure is the average of the table; with one it is the machine's own counter.
  const machine = previous ? machineShare(previous.cpu, current.cpu) : undefined;
  const cpu = machine ?? Math.min(1, rows.reduce((total, row) => total + row.cpu, 0) / cpus);
  const shown = [...listed, ...programs];
  return { at: current.at, cpu, basis, memory: current.memory, rows: listed, more: ranked.length - listed.length, programs, morePrograms: helpers.length - Math.min(helpers.length, HELPER_LIMIT) + rest.length - chosen.size,
    others: { rss: Math.max(0, current.memory.used - shown.reduce((total, row) => total + row.rss, 0)), cpu: Math.max(0, cpu - shown.reduce((total, row) => total + row.cpu, 0)) } };
}

export function createMachineSampler(ports: MachineSamplerPorts, options: MachineSamplerOptions = {}) {
  const intervalMs = options.intervalMs ?? MACHINE_SAMPLE_INTERVAL_MS, leaseMs = options.leaseMs ?? 10_000, bootstrapMs = options.bootstrapMs ?? 300;
  const trackedEveryMs = options.trackedEveryMs ?? 10_000;
  const ring = createSampleRing(options.capacity ?? 60);
  let latest: { raw: RawSample; derived: DerivedSample } | undefined;
  let leaseUntil = 0, cancel: (() => void) | undefined, looping = false, running: Promise<void> | undefined, stopped = false;
  let tracked: { at: number; list: TrackedProcess[] } | undefined;

  async function trackedNow(): Promise<TrackedProcess[]> {
    if (!tracked || ports.now() - tracked.at >= trackedEveryMs) tracked = { at: ports.now(), list: await ports.tracked().catch(() => tracked?.list ?? []) };
    return tracked.list;
  }
  async function measure(): Promise<RawSample> {
    const [rows, memory] = await Promise.all([ports.processRows(), ports.memory()]);
    return { at: ports.now(), cpu: ports.cpuTotals(), memory, rows };
  }
  /** Takes one sample against the last good one, and records it, or a gap when it fails. */
  async function take(): Promise<void> {
    try {
      const raw = await measure();
      const derived = deriveSample(latest?.raw, raw, { platform: ports.platform, cpuCount: ports.cpuCount(), controllerPid: ports.controllerPid, controllerRss: ports.controllerRss(), tracked: await trackedNow() });
      latest = { raw, derived };
      const point: RingPoint = { at: raw.at, cpu: derived.cpu, memory: derived.memory.used, rows: { ...Object.fromEntries([...derived.rows, ...derived.programs].map(row => [row.key, row.cpu])), others: derived.others.cpu } };
      ring.push(point);
    } catch { ring.push({ at: ports.now(), cpu: null, memory: null, rows: {} }); }
  }
  const once = (work: () => Promise<void>): Promise<void> => running ??= work().finally(() => { running = undefined; });
  function schedule(): void {
    cancel = ports.later(intervalMs, () => {
      cancel = undefined;
      if (stopped || ports.now() >= leaseUntil) { looping = false; return; }
      void once(take).finally(() => { if (!stopped) schedule(); else looping = false; });
    });
  }
  async function refresh(): Promise<void> {
    const age = latest ? ports.now() - latest.raw.at : Infinity;
    if (age <= intervalMs * 1.5) return;
    if (age <= intervalMs * 4) { await once(take); return; }
    // No baseline close enough to subtract from: take one, wait a moment, and report the second.
    await once(async () => {
      try { latest = undefined; const raw = await measure(); latest = { raw, derived: deriveSample(undefined, raw, { platform: ports.platform, cpuCount: ports.cpuCount(), controllerPid: ports.controllerPid, controllerRss: ports.controllerRss(), tracked: await trackedNow() }) }; await ports.sleep(bootstrapMs); } catch { /* The sample below records the failure. */ }
      await take();
    });
  }
  return {
    async read(request: { watch: boolean }): Promise<{ derived: DerivedSample; history?: MachineHistory }> {
      if (request.watch) { leaseUntil = ports.now() + leaseMs; if (!looping && !stopped) { looping = true; schedule(); } }
      await refresh();
      if (!latest) throw new Error('The machine could not be sampled.');
      return { derived: latest.derived, ...(request.watch ? { history: ring.history(intervalMs) } : {}) };
    },
    /** The rows of the latest sample, for the actions that name a program group of it. */
    rows(): readonly ProcessRow[] | undefined { return latest?.raw.rows; },
    /** Whether a lease is running: samples are taken without anyone asking. */
    get watching(): boolean { return looping; },
    stop(): void { stopped = true; looping = false; cancel?.(); cancel = undefined; },
  };
}
