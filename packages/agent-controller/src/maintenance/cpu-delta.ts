import type { ProcessRow } from '../host-processes.js';

/**
 * CPU deltas: the current processor use of the machine and of process trees, from two readings of a cumulative counter a short interval apart.
 *
 * Contract.
 * - `parseCpuSeconds("[dd-][hh:]mm:ss[.cc]")` is the processor time `ps` prints, in seconds; undefined for text that is not that.
 * - `machineShare(previous, next)` is the share of all cores that was busy between two `{ busy, all }` readings of the machine's cumulative times, 0 to 1; undefined when no time passed.
 * - `treeSeconds(members, previous)` is the processor seconds the members of a tree used since `previous` (a map from pid to cumulative seconds): a process present in both readings counts the
 *   increase, one that started since counts all it has, and one that ended counts nothing. A counter that went backwards (a reused pid) counts nothing.
 * - `shareOfMachine(seconds, elapsedMs, cpuCount)` turns seconds over an interval into the share of the whole machine, at most 1.
 *
 * Ports: none; pure functions.
 */
export interface CpuTotals { busy: number; all: number }

export function parseCpuSeconds(text: string): number | undefined {
  const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/.exec(text);
  if (!match) return undefined;
  const [, days = '0', hours = '0', minutes = '0', seconds = '0'] = match;
  return Number(days) * 86_400 + Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds);
}

export function machineShare(previous: CpuTotals, next: CpuTotals): number | undefined {
  const all = next.all - previous.all;
  return all > 0 ? Math.min(1, Math.max(0, (next.busy - previous.busy) / all)) : undefined;
}

export function treeSeconds(members: readonly Pick<ProcessRow, 'pid' | 'seconds'>[], previous: ReadonlyMap<number, number>): number {
  let sum = 0;
  for (const member of members) {
    if (member.seconds === undefined) continue;
    const before = previous.get(member.pid);
    sum += before === undefined ? member.seconds : Math.max(0, member.seconds - before);
  }
  return sum;
}

export const shareOfMachine = (seconds: number, elapsedMs: number, cpuCount: number): number =>
  elapsedMs > 0 && cpuCount > 0 ? Math.min(1, Math.max(0, seconds / (elapsedMs / 1000) / cpuCount)) : 0;
