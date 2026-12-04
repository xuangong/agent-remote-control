import type { MachineHistory } from '@orchardworks/agent-remote-protocol';

/**
 * Sample ring: the last few minutes of machine samples, kept small and in order.
 *
 * Contract.
 * - `push(point)` keeps the newest `capacity` points, oldest dropped first. A point is `{ at, cpu, memory, rows }`; a failed sample is `{ at, cpu: null, memory: null, rows: {} }`: a gap, never a zero.
 * - `history(intervalMs)` is the public `MachineHistory`: aligned arrays over the points' times, one series per row key that any point has, `null` where a point lacks it.
 * - `latestAt()` is the time of the newest point, or undefined when the ring is empty.
 *
 * Ports: none. Mutable state: the points.
 */
export interface RingPoint { at: number; cpu: number | null; memory: number | null; rows: Record<string, number> }

export function createSampleRing(capacity: number) {
  const points: RingPoint[] = [];
  return {
    push(point: RingPoint): void { points.push(point); if (points.length > capacity) points.splice(0, points.length - capacity); },
    latestAt: (): number | undefined => points.at(-1)?.at,
    history(intervalMs: number): MachineHistory {
      const keys = new Set(points.flatMap(point => Object.keys(point.rows)));
      return { intervalMs, at: points.map(point => point.at), cpu: points.map(point => point.cpu), memory: points.map(point => point.memory),
        rows: Object.fromEntries([...keys].map(key => [key, points.map(point => point.rows[key] ?? null)])) };
    },
  };
}
