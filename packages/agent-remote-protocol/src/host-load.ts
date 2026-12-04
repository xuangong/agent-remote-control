/**
 * How much room a Host has, in one word, from the figures its Controller reports.
 *
 * Contract: overloaded is free memory under 10% or CPU over 85%; busy is free memory under 25% or CPU over 60%; otherwise idle.
 * `cpu.usage` is the share of all cores busy (0 to 1). No figure at all is unknown (undefined), never idle.
 */
export type HostLoad = 'idle' | 'busy' | 'overloaded';
export interface HostLoadFigures { memory?: { used: number; total: number } | undefined; cpu?: { usage: number } | undefined }

export const freeMemoryShare = (figures: HostLoadFigures): number | undefined => figures.memory && figures.memory.total > 0 ? 1 - figures.memory.used / figures.memory.total : undefined;

export function hostLoad(figures: HostLoadFigures): HostLoad | undefined {
  const free = freeMemoryShare(figures), cpu = figures.cpu?.usage;
  if (free === undefined && cpu === undefined) return undefined;
  if ((free !== undefined && free < 0.1) || (cpu !== undefined && cpu > 0.85)) return 'overloaded';
  if ((free !== undefined && free < 0.25) || (cpu !== undefined && cpu > 0.6)) return 'busy';
  return 'idle';
}
