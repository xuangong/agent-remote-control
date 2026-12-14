/**
 * The work of bots' main sessions that a Controller restart would end (sub-session results R9): which session runs a turn now, and which has background
 * work its last finished turn left. Stopping or updating the Controller ends every CLI of the run with that work (native process lifecycle L13), and no
 * record of a main session says it ran, so the Controller keeps one, in a file that outlives the run. The next run turns what the file still holds into
 * reports, which stay in the file until the Relay took them.
 */
import { isNativeSessionRef, nativeSessionRefKey, type NativeSessionRef } from '@orchardworks/agent-remote-protocol';

/** What ended with an earlier run, for one session: since when the Controller runs again, and what ended. */
export interface RestartReport { ref: NativeSessionRef; at: number; turn: boolean; background: number }
export interface WorkInFlightStore { read(): Promise<string | undefined>; write(text: string): Promise<void> }
interface Running { ref: NativeSessionRef; turn?: true; background?: number }
interface Saved { running: Running[]; reports: RestartReport[] }

const BACKGROUND_MAX = 1000, KEPT = 256;
const count = (value: unknown) => typeof value === 'number' && Number.isInteger(value) && value > 0 ? Math.min(value, BACKGROUND_MAX) : 0;
function parse(text: string | undefined): Saved {
  if (!text) return { running: [], reports: [] };
  try {
    const value = JSON.parse(text) as Partial<Saved>;
    const running = (Array.isArray(value.running) ? value.running : []).filter(item => isNativeSessionRef(item?.ref)).map(item => ({ ref: item.ref, ...(item.turn === true ? { turn: true as const } : {}), ...(count(item.background) ? { background: count(item.background) } : {}) }));
    const reports = (Array.isArray(value.reports) ? value.reports : []).filter(item => isNativeSessionRef(item?.ref) && Number.isInteger(item.at) && typeof item.turn === 'boolean')
      .map(item => ({ ref: item.ref, at: item.at, turn: item.turn, background: count(item.background) }));
    return { running, reports };
  } catch { return { running: [], reports: [] }; }
}

export class WorkInFlight {
  private readonly running = new Map<string, Running>();
  private reports: RestartReport[] = [];
  /** The sessions a turn started in during this run. */
  private readonly started = new Set<string>();
  private writing: Promise<void> = Promise.resolve();
  readonly ready: Promise<void>;
  constructor(private readonly store: WorkInFlightStore, private readonly startedAt = Date.now()) {
    this.ready = this.load();
  }
  /** What the earlier run left running becomes a report of this restart; reports the Relay did not take yet stay. */
  private async load(): Promise<void> {
    const saved = parse(await this.store.read().catch(() => undefined));
    const ended = saved.running.filter(item => item.turn || item.background).map(item => ({ ref: item.ref, at: this.startedAt, turn: item.turn === true, background: item.background ?? 0 }));
    const fresh = new Set(ended.map(report => nativeSessionRefKey(report.ref)));
    this.reports = [...saved.reports.filter(report => !fresh.has(nativeSessionRefKey(report.ref))), ...ended].slice(-KEPT);
    if (saved.running.length || ended.length) await this.save();
  }
  private save(): Promise<void> {
    const text = JSON.stringify({ running: [...this.running.values()], reports: this.reports } satisfies Saved);
    this.writing = this.writing.then(() => this.store.write(text)).catch(() => undefined);
    return this.writing;
  }
  /** A turn of the session started; `record` false only counts it as started in this run, for a session that is no bot's main session. */
  turnStarted(ref: NativeSessionRef, record = true): Promise<void> {
    const key = nativeSessionRefKey(ref), was = this.running.get(key);
    this.started.add(key);
    if (!record || was?.turn) return this.writing;
    if (this.running.size >= KEPT && !was) return this.writing;
    this.running.set(key, { ...was, ref, turn: true });
    return this.save();
  }
  /** A turn of the session ended, leaving `background` tasks running (none when absent). */
  turnEnded(ref: NativeSessionRef, background = 0): Promise<void> {
    const key = nativeSessionRefKey(ref), was = this.running.get(key), left = count(background);
    if (!was && !left) return this.writing;
    if (left) this.running.set(key, { ref, background: left }); else this.running.delete(key);
    return this.save();
  }
  /** The background work of the session ended, or is no longer waited for. */
  backgroundEnded(ref: NativeSessionRef): Promise<void> {
    const key = nativeSessionRefKey(ref), was = this.running.get(key);
    if (!was?.background) return this.writing;
    if (was.turn) this.running.set(key, { ref, turn: true }); else this.running.delete(key);
    return this.save();
  }
  /** Whether a turn of the session started in this run. */
  startedHere(ref: NativeSessionRef): boolean { return this.started.has(nativeSessionRefKey(ref)); }
  /** The reports of what earlier runs ended that the Relay has not taken yet. */
  pending(): readonly RestartReport[] { return [...this.reports]; }
  /** The Relay took the report, or it no longer concerns a bot: it is never sent again. */
  done(report: RestartReport): Promise<void> {
    const before = this.reports.length;
    this.reports = this.reports.filter(item => !(item.at === report.at && nativeSessionRefKey(item.ref) === nativeSessionRefKey(report.ref)));
    return this.reports.length === before ? this.writing : this.save();
  }
}
