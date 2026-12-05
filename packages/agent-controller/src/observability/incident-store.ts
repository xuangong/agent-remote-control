import { appendFile, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { isSessionIncident, summarizeIncident, type SessionIncident as Incident, type SessionIncidentStats, type SessionIncidentSummary } from '@orchardworks/agent-remote-protocol';

/**
 * Incident store: the records on disk, and the one line kept of every open.
 *
 * Contract.
 * - T1 A record is `<dir>/<id>.json`, written whole (temporary file, then rename), so a reader never sees half of one.
 * - T2 At most 50 records and none older than 7 days are kept; older and surplus ones are deleted when a record is written and when the store starts.
 * - T3 The same session and code inside 10 minutes of the first record's time write no new record: the first one's `repeats` grows and `lastRepeatAt` is set.
 *   A manual report, and a record with no session, are never deduplicated.
 * - T4 `read` and `list` return only records that pass the protocol's check; a file that does not is ignored.
 * - T5 `opens.jsonl` keeps one line per finished open and per hang, at most 2000 lines and 24 hours; `stats` is computed from those lines only (T6).
 * - T6 Opens are the finished ones plus the hung ones that never finished; the success rate and p95 time are absent when there are none, p95 is of the
 *   opens that succeeded.
 * - T7 Writes are one at a time; a failure to write is reported to the caller, which swallows it.
 *
 * Ports: the clock and the directory.
 */
export const MAX_INCIDENTS = 50;
export const INCIDENT_MAX_AGE_MS = 7 * 24 * 3_600_000;
export const INCIDENT_DEDUP_MS = 10 * 60_000;
export const OPENS_WINDOW_MS = 24 * 3_600_000;
export const MAX_OPEN_LINES = 2000;

export type OpenLine =
  | { t: 'done'; id: string; op: string; ok: boolean; ms: number; at: number; code?: string; hung?: true; warm?: true }
  | { t: 'hang'; id: string; op: string; at: number };

export interface IncidentStore {
  /** Writes a record, or counts it as a repeat of an earlier one; returns the id of the record that holds it. */
  write(incident: Incident, options?: { manual?: boolean }): Promise<{ id: string; repeated: boolean }>;
  list(): Promise<SessionIncidentSummary[]>;
  read(id: string): Promise<Incident | undefined>;
  /** The record of a request, if one was captured for it. */
  forRequest(requestId: string): Promise<Incident | undefined>;
  recordOpen(line: OpenLine): Promise<void>;
  stats(windowMs?: number): Promise<SessionIncidentStats>;
  newId(): string;
}

const OPEN_OPERATIONS = new Set(['session_attach', 'takeover']);

export function createIncidentStore(options: { dir: string; now(): number }): IncidentStore {
  const { dir, now } = options;
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>): Promise<T> => { const next = chain.then(work, work); chain = next.catch(() => undefined); return next; };
  const file = (id: string) => join(dir, `${id}.json`);
  const opensFile = join(dir, 'opens.jsonl');
  let sequence = 0;
  const newId = () => `inc-${now().toString(36)}-${(sequence++ % 1296).toString(36)}${randomBytes(2).toString('hex')}`;

  async function all(): Promise<Incident[]> {
    let names: string[];
    try { names = await readdir(dir); } catch { return []; }
    const rows = await Promise.all(names.filter(name => /^inc-[a-z0-9-]+\.json$/.test(name)).map(async name => {
      try { const value: unknown = JSON.parse(await readFile(join(dir, name), 'utf8')); return isSessionIncident(value) && `${value.id}.json` === name ? value : undefined; } catch { return undefined; }
    }));
    return rows.filter((row): row is Incident => !!row).sort((a, b) => b.capturedAt - a.capturedAt);
  }
  async function prune(): Promise<void> {
    const rows = await all();
    const cutoff = now() - INCIDENT_MAX_AGE_MS;
    await Promise.all(rows.filter((row, index) => row.capturedAt < cutoff || index >= MAX_INCIDENTS).map(row => rm(file(row.id), { force: true })));
  }
  async function trimOpens(): Promise<void> {
    let text: string;
    try { text = await readFile(opensFile, 'utf8'); } catch { return; }
    const cutoff = now() - OPENS_WINDOW_MS;
    const lines = text.split('\n').filter(Boolean).filter(line => { try { return (JSON.parse(line) as { at?: number }).at! >= cutoff; } catch { return false; } });
    const kept = lines.slice(-MAX_OPEN_LINES);
    if (kept.length !== text.split('\n').filter(Boolean).length) await writeFile(opensFile, kept.length ? `${kept.join('\n')}\n` : '');
  }
  const starting = serial(async () => { await mkdir(dir, { recursive: true }); await prune(); await trimOpens(); }).catch(() => undefined);
  let appended = 0;

  return {
    newId,
    write: (incident, writeOptions) => serial(async () => {
      await starting;
      await mkdir(dir, { recursive: true });
      if (!writeOptions?.manual && incident.sessionRef) {
        const first = (await all()).filter(row => row.trigger !== 'manual' && row.sessionRef === incident.sessionRef && row.code === incident.code && incident.capturedAt - row.capturedAt < INCIDENT_DEDUP_MS)
          .sort((a, b) => a.capturedAt - b.capturedAt)[0];
        if (first) {
          const updated = { ...first, repeats: first.repeats + 1, lastRepeatAt: incident.capturedAt };
          await atomic(first.id, updated);
          return { id: first.id, repeated: true };
        }
      }
      await atomic(incident.id, incident);
      await prune();
      return { id: incident.id, repeated: false };
    }),
    list: async () => (await all()).map(summarizeIncident),
    async read(id) {
      if (!/^inc-[a-z0-9-]{8,60}$/.test(id)) return undefined;
      try { const value: unknown = JSON.parse(await readFile(file(id), 'utf8')); return isSessionIncident(value) ? value : undefined; } catch { return undefined; }
    },
    forRequest: async requestId => (await all()).find(row => row.requestId === requestId),
    recordOpen: line => serial(async () => {
      await starting;
      await mkdir(dir, { recursive: true });
      await appendFile(opensFile, `${JSON.stringify(line)}\n`);
      if (++appended % 200 === 0) await trimOpens();
    }),
    async stats(windowMs = OPENS_WINDOW_MS) {
      let text = '';
      try { text = await readFile(opensFile, 'utf8'); } catch { /* No opens recorded yet. */ }
      const since = now() - windowMs;
      const lines = text.split('\n').filter(Boolean).flatMap(line => { try { const value = JSON.parse(line) as OpenLine; return value.at >= since ? [value] : []; } catch { return []; } });
      const done = lines.filter((line): line is Extract<OpenLine, { t: 'done' }> => line.t === 'done' && OPEN_OPERATIONS.has(line.op));
      const finished = new Set(done.map(line => line.id));
      const hung = lines.filter((line): line is Extract<OpenLine, { t: 'hang' }> => line.t === 'hang' && OPEN_OPERATIONS.has(line.op));
      const neverFinished = hung.filter(line => !finished.has(line.id)).length;
      const opens = done.length + neverFinished, succeeded = done.filter(line => line.ok).length;
      const times = done.filter(line => line.ok).map(line => line.ms).sort((a, b) => a - b);
      const codes = new Map<string, number>();
      for (const line of done) if (!line.ok) codes.set(line.code ?? 'session_attach_failed', (codes.get(line.code ?? 'session_attach_failed') ?? 0) + 1);
      if (neverFinished) codes.set('hang', (codes.get('hang') ?? 0) + neverFinished);
      const warmHits = done.filter(line => line.ok && line.warm === true).length;
      return { windowMs, opens, succeeded, ...(opens ? { successRate: Math.round(succeeded / opens * 1000) / 1000, warmHits, warmHitRate: Math.round(warmHits / opens * 1000) / 1000 } : {}),
        ...(times.length ? { p95Ms: times[Math.min(times.length - 1, Math.ceil(times.length * 0.95) - 1)]! } : {}), hangs: hung.length,
        topCodes: [...codes].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 5).map(([code, count]) => ({ code, count })) };
    },
  };

  async function atomic(id: string, incident: Incident): Promise<void> {
    if (!isSessionIncident(incident)) throw new Error('An invalid incident cannot be stored.');
    const temporary = `${file(id)}.${randomBytes(3).toString('hex')}.tmp`;
    await writeFile(temporary, JSON.stringify(incident), { mode: 0o600 });
    await rename(temporary, file(id));
  }
}
