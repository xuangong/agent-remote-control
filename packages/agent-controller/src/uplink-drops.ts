import { monitorEventLoopDelay } from 'node:perf_hooks';
import { freemem, loadavg, totalmem } from 'node:os';
import type { HostFlapping } from '@orchardworks/agent-remote-protocol';

/**
 * What the Controller records about each drop of its uplink, and when repeated drops become an incident.
 *
 * Contract:
 * - `dropped(drop)` is called for each uplink drop with its reason and how long the connection had lasted. It returns the facts to log
 *   beside the drop: the longest event-loop stall since the previous drop, the load averages, the free-memory share and the length
 *   of the previous connection, and it remembers the drop.
 * - When `threshold` drops fall within `windowMs` (default 5 within 10 minutes), `flapping` is called once with the counts by reason, and
 *   not again until a full window has passed since, so a long storm leaves one record per window and not one per drop.
 * - Nothing here throws into the uplink: a failing port is ignored.
 *
 * Ports: the clock, the event-loop stall meter, the machine meter, the incident sink.
 */
export const FLAPPING_WINDOW_MS = 10 * 60_000;
export const FLAPPING_DROPS = 5;
/** Drops are kept this long, at most this many, for the stability a bot reads. */
export const DROP_HISTORY_MS = 24 * 3_600_000;
export const DROP_HISTORY_LIMIT = 500;

/** A drop's reason as a short label: the code the uplink names (`heartbeat_timeout`), its first word if it is a message, else `other`; a message never travels whole. */
export function dropReasonLabel(reason: string): string {
  return /^[a-z][a-z0-9_]{0,39}/i.exec(reason.trim())?.[0].toLowerCase() || 'other';
}

export interface UplinkDropFacts {
  eventLoopLagMs?: number;
  loadAverage?: number[];
  freeMemoryRatio?: number;
  previousConnectionMs?: number;
}
export interface UplinkDrop { reason: string; connectionMs?: number }
export interface UplinkDropPorts {
  now?: () => number;
  /** The longest event-loop stall in milliseconds since the last call, then starts over. */
  eventLoopLag?: () => number | undefined;
  machine?: () => { loadAverage: number[]; freeMemoryRatio: number };
  flapping?: (flapping: HostFlapping) => void;
  windowMs?: number;
  threshold?: number;
}
export interface UplinkDropWatch { dropped(drop: UplinkDrop): UplinkDropFacts; /** The drops of the last 24 hours, oldest first, with their reasons as labels. */ history(): Array<{ at: number; reason: string }>; stop(): void }

/** A meter of this process's event loop; histogram sampling every 20 ms costs one timer. */
export function eventLoopLagMeter(): { read(): number | undefined; stop(): void } {
  const histogram = monitorEventLoopDelay({ resolution: 20 });
  histogram.enable();
  return {
    read() { const max = histogram.max; histogram.reset(); return Number.isFinite(max) && max > 0 ? Math.round(max / 1e6) : undefined; },
    stop() { histogram.disable(); },
  };
}

const machineNow = () => ({ loadAverage: loadavg().map(value => Math.round(value * 100) / 100).slice(0, 3), freeMemoryRatio: Math.round(freemem() / Math.max(1, totalmem()) * 1000) / 1000 });

export function createUplinkDropWatch(ports: UplinkDropPorts = {}): UplinkDropWatch {
  const now = ports.now ?? Date.now, windowMs = ports.windowMs ?? FLAPPING_WINDOW_MS, threshold = ports.threshold ?? FLAPPING_DROPS;
  const meter = ports.eventLoopLag ? undefined : eventLoopLagMeter();
  const lag = ports.eventLoopLag ?? meter!.read, machine = ports.machine ?? machineNow;
  let drops: Array<{ at: number; reason: string }> = [];
  let reportedAt: number | undefined;
  let log: Array<{ at: number; reason: string }> = [];
  const safe = <T>(read: () => T): T | undefined => { try { return read(); } catch { return undefined; } };
  return {
    dropped({ reason, connectionMs }) {
      const at = now(), eventLoopLagMs = safe(lag), meterReading = safe(machine);
      log = [...log.filter(drop => at - drop.at < DROP_HISTORY_MS), { at, reason: dropReasonLabel(reason) }].slice(-DROP_HISTORY_LIMIT);
      drops = [...drops.filter(drop => at - drop.at < windowMs), { at, reason }];
      if (drops.length >= threshold && (reportedAt === undefined || at - reportedAt >= windowMs)) {
        reportedAt = at;
        const counts = new Map<string, number>();
        for (const drop of drops) counts.set(drop.reason, (counts.get(drop.reason) ?? 0) + 1);
        const flapping: HostFlapping = { windowMs, drops: drops.length, byReason: [...counts].map(([name, count]) => ({ reason: name.slice(0, 200), count })).slice(0, 20),
          ...(eventLoopLagMs === undefined ? {} : { eventLoopLagMs }), ...(connectionMs === undefined ? {} : { previousConnectionMs: connectionMs }) };
        safe(() => ports.flapping?.(flapping));
      }
      return { ...(eventLoopLagMs === undefined ? {} : { eventLoopLagMs }), ...(meterReading ? { loadAverage: meterReading.loadAverage, freeMemoryRatio: meterReading.freeMemoryRatio } : {}),
        ...(connectionMs === undefined ? {} : { previousConnectionMs: connectionMs }) };
    },
    history() { const at = now(); return log.filter(drop => at - drop.at < DROP_HISTORY_MS); },
    stop() { meter?.stop(); },
  };
}
