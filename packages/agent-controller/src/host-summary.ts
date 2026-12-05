import { HOST_SUMMARY_MIN_SAMPLES, HOST_SUMMARY_SAMPLE_MS, HOST_SUMMARY_SESSION_LIMIT, HOST_SUMMARY_WINDOW_MS, type HostSummary, type HostTrendDirection } from '@orchardworks/agent-remote-protocol';
import type { MachineSample } from './host-status.js';
import type { SessionFigure } from './host-processes.js';

/**
 * The Controller's low-rate memory of its machine: a ring of background samples, independent of any page watching, from which the
 * summary bots read is computed.
 *
 * Contract:
 * - `start` takes a first sample at once and then one every `intervalMs` (30 s); a sample still running when the next tick comes makes
 *   that tick a no-op, so samples never overlap. `stop` ends the timer. A sample that fails is skipped.
 * - The ring keeps `windowMs` (15 minutes) of samples. Only the latest sample keeps per-session figures; older ones keep their totals.
 * - `read` is the summary of the ring and of the drops: the latest figures, the trend, the sessions and the stability. `trend` waits for
 *   `HOST_SUMMARY_MIN_SAMPLES`. Direction compares the later half of the samples with the earlier half: CPU moving by 0.10 or memory by
 *   0.05 of the machine is a move; a rise in either is `rising`, else a fall in either is `falling`, else `steady`.
 * - Only machine aggregates and this Controller's own sessions pass through: the sample ports never hand over another program.
 *
 * Ports: clock, the machine sample, the session figures, the drop history, the timer.
 */
export interface HostSummaryPorts {
  now?(): number;
  machine(): Promise<MachineSample>;
  sessions(): Promise<readonly SessionFigure[]>;
  drops(): ReadonlyArray<{ at: number; reason: string }>;
  intervalMs?: number;
  windowMs?: number;
  schedule?(tick: () => void, ms: number): () => void;
}
export const CPU_MOVE = 0.10;
export const MEMORY_MOVE = 0.05;

interface Stored { at: number; cpu?: number; memory?: number; sample: MachineSample; count: number; sessionCpu: number; sessionMemory: number }

const average = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
const round = (value: number) => Math.round(value * 1000) / 1000;
const rangeOf = (values: readonly number[]) => values.length ? { min: round(Math.min(...values)), avg: round(average(values)), max: round(Math.max(...values)) } : undefined;

/** Which way the later half of the values moved against the earlier half. */
export function directionOf(cpu: readonly number[], memory: readonly number[]): HostTrendDirection {
  const move = (values: readonly number[]) => values.length < 2 ? 0 : average(values.slice(Math.ceil(values.length / 2))) - average(values.slice(0, Math.floor(values.length / 2)));
  const cpuMove = move(cpu), memoryMove = move(memory);
  if (cpuMove >= CPU_MOVE || memoryMove >= MEMORY_MOVE) return 'rising';
  if (cpuMove <= -CPU_MOVE || memoryMove <= -MEMORY_MOVE) return 'falling';
  return 'steady';
}

/** Drops of the last `spanMs` by reason, most frequent first, at most eight reasons. */
export function stabilityCounts(drops: ReadonlyArray<{ at: number; reason: string }>, now: number, spanMs: number): HostSummary['stability']['drops1h'] {
  const counts = new Map<string, number>();
  for (const drop of drops) if (now - drop.at < spanMs) counts.set(drop.reason, (counts.get(drop.reason) ?? 0) + 1);
  const total = [...counts.values()].reduce((sum, count) => sum + count, 0);
  return { total, byReason: [...counts].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([reason, count]) => ({ reason, count })) };
}

export function createHostSummary(ports: HostSummaryPorts) {
  const now = ports.now ?? Date.now, intervalMs = ports.intervalMs ?? HOST_SUMMARY_SAMPLE_MS, windowMs = ports.windowMs ?? HOST_SUMMARY_WINDOW_MS;
  const schedule = ports.schedule ?? ((tick, ms) => { const timer = setInterval(tick, ms); timer.unref?.(); return () => clearInterval(timer); });
  let ring: Stored[] = [], latest: SessionFigure[] = [], running = false, cancel: (() => void) | undefined;

  async function sample(): Promise<void> {
    if (running) return;
    running = true;
    try {
      const [machine, sessions] = await Promise.all([ports.machine(), ports.sessions().catch(() => [] as readonly SessionFigure[])]);
      const at = now();
      latest = [...sessions].sort((a, b) => b.memory - a.memory);
      ring = [...ring.filter(item => at - item.at < windowMs), { at, ...(machine.cpu === undefined ? {} : { cpu: machine.cpu }),
        ...(machine.memory && machine.memory.total > 0 ? { memory: machine.memory.used / machine.memory.total } : {}), sample: machine, count: sessions.length,
        sessionCpu: sessions.reduce((sum, item) => sum + item.cpu, 0), sessionMemory: sessions.reduce((sum, item) => sum + item.memory, 0) }];
    } catch { /* A reading that failed leaves a gap; the next tick tries again. */ } finally { running = false; }
  }

  return {
    start(): void { if (cancel) return; void sample(); cancel = schedule(() => { void sample(); }, intervalMs); },
    stop(): void { cancel?.(); cancel = undefined; },
    /** One sample now; used by tests and by a first read before the first tick has ended. */
    sample,
    read(): HostSummary | undefined {
      const at = now(), fresh = ring.filter(item => at - item.at < windowMs), last = fresh.at(-1);
      if (!last) return undefined;
      const cpu = fresh.flatMap(item => item.cpu === undefined ? [] : [item.cpu]), memory = fresh.flatMap(item => item.memory === undefined ? [] : [item.memory]);
      const drops = ports.drops();
      const lastDropAt = drops.length ? Math.max(...drops.map(drop => drop.at)) : undefined;
      const { sample: machine } = last;
      return {
        sampledAt: last.at,
        now: { ...(machine.cpu === undefined ? {} : { cpu: round(machine.cpu) }), ...(machine.memory ? { memory: machine.memory } : {}), ...(machine.swap ? { swap: machine.swap } : {}), ...(machine.loadAverage ? { loadAverage: machine.loadAverage } : {}) },
        ...(fresh.length >= HOST_SUMMARY_MIN_SAMPLES ? { trend: { samples: fresh.length, spanMs: last.at - fresh[0]!.at, ...(cpu.length ? { cpu: rangeOf(cpu)! } : {}), ...(memory.length ? { memory: rangeOf(memory)! } : {}), direction: directionOf(cpu, memory) } } : {}),
        sessions: { count: last.count, cpu: round(last.sessionCpu), memory: Math.round(last.sessionMemory),
          top: latest.slice(0, HOST_SUMMARY_SESSION_LIMIT).map(item => ({ providerId: item.providerId, nativeSessionId: item.nativeSessionId, ...(item.title ? { title: item.title.slice(0, 120) } : {}), cpu: round(item.cpu), memory: item.memory })) },
        stability: { drops1h: stabilityCounts(drops, at, 3_600_000), drops24h: stabilityCounts(drops, at, 24 * 3_600_000), ...(lastDropAt === undefined ? {} : { lastDropAt }) },
      };
    },
  };
}
