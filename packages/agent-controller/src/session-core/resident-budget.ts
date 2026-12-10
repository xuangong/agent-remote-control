/**
 * Resident budget: how many session runtimes this Host keeps resident, when its memory is under pressure, and which runtimes give way. Pure: the
 * memory figures, the runtimes and the time are the caller's.
 *
 * Contract.
 * - B1 The cap comes from the installed memory: one runtime per `RESIDENT_BYTES_PER_RUNTIME` (2 GiB) above `RESIDENT_BASE_BYTES` (6 GiB), at least
 *   `RESIDENT_MIN` (1). 16 GiB gives 5, 24 GiB gives 9. A cap the owner configured for the Host replaces it (a positive integer).
 * - B2 Pressure is any of: available memory (free, inactive and purgeable) under `PRESSURE.availableShare` (15%) of the installed memory; swap used
 *   over `PRESSURE.swapShare` (50%) of the swap in use, once it is at least `PRESSURE.swapMinBytes` (512 MiB); the compressor holding over
 *   `PRESSURE.compressorShare` (25%) of the installed memory. A figure the platform does not give is no pressure.
 * - B3 Release order: idle runtimes that are not warm members, least recently used first; then idle warm members, lowest rank first. A busy runtime
 *   (a running turn, a pending interaction, or work its CLI still runs between turns: background commands, monitors, subagents) is never released,
 *   and nor is one the caller marks `kept` (an attach or release in progress). Releasing a runtime ends its CLI's process group, and with it that work.
 * - B3a A runtime in use (a page shows it, or something holds it) is counted but never chosen, under pressure too: releasing it took the
 *   session from the person mid-conversation (2026-12-07).
 * - B4 Each pass releases what exceeds the cap (`budget`), and, under pressure, one more (`pressure`), so a Host under pressure gives back
 *   memory one runtime a pass and is not emptied at once.
 * - B5 `hold` says whether to start nothing new ahead of the person (the warm keeper's starts): under pressure, or at the cap with no idle runtime
 *   that is not a warm member left to give way.
 */
export const GIB = 1024 ** 3;
export const RESIDENT_BASE_BYTES = 6 * GIB;
export const RESIDENT_BYTES_PER_RUNTIME = 2 * GIB;
export const RESIDENT_MIN = 1;
export const PRESSURE = { availableShare: 0.15, swapShare: 0.5, swapMinBytes: 512 * 1024 ** 2, compressorShare: 0.25 } as const;

export type PressureReason = 'available' | 'swap' | 'compressor';
export type ResidentReleaseReason = 'budget' | 'pressure';

export interface MemoryFacts {
  /** Installed memory, bytes. */
  total: number;
  /** Free, inactive and purgeable memory, bytes (Linux: `MemAvailable`). */
  available?: number;
  swap?: { total: number; used: number };
  /** What the memory compressor holds, bytes (macOS). */
  compressed?: number;
}

export interface ResidentRuntime {
  key: string;
  /** A turn runs, an interaction waits for the person, or work the CLI started still runs between turns (`residentBusy`). */
  busy: boolean;
  /** An attach or a release of it is under way; it is counted but never chosen. */
  kept?: boolean;
  /** A page shows it or something holds it: the person or a bot is using it, so it is counted but never chosen (B3a). */
  inUse?: boolean;
  /** Its rank in the keep-warm set, 0 best; undefined when it is no warm member. */
  warmRank?: number;
  /** When a page, a holder or a turn last used it (ms). */
  lastUsedAt: number;
}

export interface ResidentPlan {
  cap: number;
  resident: number;
  pressure: PressureReason[];
  release: Array<{ key: string; reason: ResidentReleaseReason }>;
  hold: boolean;
}

/**
 * B3: whether a runtime is busy. `state` is the session's live state; `quiet` is what its provider says of the runtime between turns, false while work it
 * started runs (Claude Code's background tasks and subagents), undefined when the provider does not say.
 */
export function residentBusy(facts: { state: string | undefined; quiet: boolean | undefined }): boolean {
  return facts.state === 'running' || facts.state === 'waiting' || facts.quiet === false;
}

/** B1. */
export function residentCap(totalBytes: number, configured?: number): number {
  if (configured !== undefined && Number.isSafeInteger(configured) && configured > 0) return configured;
  if (!Number.isFinite(totalBytes) || totalBytes <= 0) return RESIDENT_MIN;
  return Math.max(RESIDENT_MIN, Math.floor((totalBytes - RESIDENT_BASE_BYTES) / RESIDENT_BYTES_PER_RUNTIME));
}

/** B2. */
export function memoryPressure(memory: MemoryFacts | undefined): PressureReason[] {
  if (!memory || !(memory.total > 0)) return [];
  const reasons: PressureReason[] = [];
  if (memory.available !== undefined && memory.available < PRESSURE.availableShare * memory.total) reasons.push('available');
  const swap = memory.swap;
  if (swap && swap.total > 0 && swap.used >= PRESSURE.swapMinBytes && swap.used > PRESSURE.swapShare * swap.total) reasons.push('swap');
  if (memory.compressed !== undefined && memory.compressed > PRESSURE.compressorShare * memory.total) reasons.push('compressor');
  return reasons;
}

/** B3: the runtimes that may give way, in the order they do. */
export function releaseOrder(runtimes: readonly ResidentRuntime[]): ResidentRuntime[] {
  const idle = runtimes.filter(runtime => !runtime.busy && !runtime.kept && !runtime.inUse);
  const cold = idle.filter(runtime => runtime.warmRank === undefined).sort((a, b) => a.lastUsedAt - b.lastUsedAt || a.key.localeCompare(b.key));
  const warm = idle.filter(runtime => runtime.warmRank !== undefined).sort((a, b) => b.warmRank! - a.warmRank! || a.key.localeCompare(b.key));
  return [...cold, ...warm];
}

/** B3 to B5. */
export function planResidentRelease(input: { runtimes: readonly ResidentRuntime[]; cap: number; memory?: MemoryFacts }): ResidentPlan {
  const cap = Math.max(RESIDENT_MIN, Math.floor(input.cap));
  const pressure = memoryPressure(input.memory);
  const order = releaseOrder(input.runtimes);
  const over = Math.max(0, input.runtimes.length - cap);
  const release: ResidentPlan['release'] = order.slice(0, over).map(runtime => ({ key: runtime.key, reason: 'budget' as const }));
  const next = order[release.length];
  if (pressure.length && next) release.push({ key: next.key, reason: 'pressure' });
  const left = input.runtimes.length - release.length;
  const coldLeft = order.slice(release.length).some(runtime => runtime.warmRank === undefined);
  return { cap, resident: input.runtimes.length, pressure, release, hold: pressure.length > 0 || (left >= cap && !coldLeft) };
}

/** macOS `vm_stat`: available is free, inactive and purgeable pages (speculative pages are counted in free); compressed is what the compressor occupies. */
export function macMemoryFacts(vmStat: string, total: number): Pick<MemoryFacts, 'available' | 'compressed'> {
  const page = /page size of (\d+) bytes/.exec(vmStat);
  if (!page) return {};
  const pageSize = Number(page[1]);
  const field = (name: string) => { const match = new RegExp(`${name}:\\s+(\\d+)`).exec(vmStat); return match ? Number(match[1]) : undefined; };
  const free = field('Pages free'), inactive = field('Pages inactive'), purgeable = field('Pages purgeable'), compressor = field('Pages occupied by compressor');
  return {
    ...(free === undefined || inactive === undefined ? {} : { available: Math.min(total, (free + inactive + (purgeable ?? 0)) * pageSize) }),
    ...(compressor === undefined ? {} : { compressed: compressor * pageSize }),
  };
}

/** Linux `/proc/meminfo`: available is `MemAvailable`; there is no compressor figure. */
export function linuxMemoryFacts(meminfo: string): Pick<MemoryFacts, 'available'> {
  const match = /^MemAvailable:\s+(\d+)/m.exec(meminfo);
  return match ? { available: Number(match[1]) * 1024 } : {};
}
