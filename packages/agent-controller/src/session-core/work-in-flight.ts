/**
 * The work of bots' main sessions that a Controller restart would end (sub-session results R9): which session runs a turn now, and which has background
 * work its last finished turn left. Stopping or updating the Controller ends every CLI of the run with that work (native process lifecycle L13), and no
 * record of a main session says it ran, so the Controller keeps one, in a file that outlives the run. The next run turns what the file still holds into
 * reports, which stay in the file until the Relay took them.
 *
 * It also keeps the words of the reply a running turn is writing, which the person reads as they stream: a CLI killed with its Controller never
 * writes them to its history, so the resumed runtime would not know them (IM audit N26). What the earlier run left of them is a cut reply, which
 * the session's next input carries once (`cut-reply.ts`).
 */
import { cutReplyWords, isNativeSessionRef, nativeSessionRefKey, type NativeSessionRef } from '@orchardworks/agent-remote-protocol';

/** What ended with an earlier run, for one session: since when the Controller runs again, and what ended. */
export interface RestartReport { ref: NativeSessionRef; at: number; turn: boolean; background: number }
export interface WorkInFlightStore { read(): Promise<string | undefined>; write(text: string): Promise<void> }
interface Running { ref: NativeSessionRef; turn?: true; background?: number; words?: string }
/** The words of a reply a restart cut, that the session's runtime has not been given yet. */
interface Cut { ref: NativeSessionRef; words: string }
interface Saved { running: Running[]; reports: RestartReport[]; cuts: Cut[] }

const BACKGROUND_MAX = 1000, KEPT = 256;
/** How long the words of a streaming reply wait before they are written down, so a stream is written a few times a second at most. */
export const REPLY_SAVE_MS = 250;
const count = (value: unknown) => typeof value === 'number' && Number.isInteger(value) && value > 0 ? Math.min(value, BACKGROUND_MAX) : 0;
function parse(text: string | undefined): Saved {
  if (!text) return { running: [], reports: [], cuts: [] };
  try {
    const value = JSON.parse(text) as Partial<Saved>;
    const running = (Array.isArray(value.running) ? value.running : []).filter(item => isNativeSessionRef(item?.ref)).map(item => ({ ref: item.ref, ...(item.turn === true ? { turn: true as const } : {}), ...(count(item.background) ? { background: count(item.background) } : {}),
      ...(item.turn === true && typeof item.words === 'string' && cutReplyWords(item.words) ? { words: cutReplyWords(item.words)! } : {}) }));
    const reports = (Array.isArray(value.reports) ? value.reports : []).filter(item => isNativeSessionRef(item?.ref) && Number.isInteger(item.at) && typeof item.turn === 'boolean')
      .map(item => ({ ref: item.ref, at: item.at, turn: item.turn, background: count(item.background) }));
    const cuts = (Array.isArray(value.cuts) ? value.cuts : []).filter(item => isNativeSessionRef(item?.ref) && typeof item.words === 'string' && !!cutReplyWords(item.words)).map(item => ({ ref: item.ref, words: cutReplyWords(item.words)! }));
    return { running, reports, cuts };
  } catch { return { running: [], reports: [], cuts: [] }; }
}

export class WorkInFlight {
  private readonly running = new Map<string, Running>();
  private reports: RestartReport[] = [];
  private cuts = new Map<string, Cut>();
  private replySave: ReturnType<typeof setTimeout> | undefined;
  private repliesSavedAt = 0;
  /** The sessions a turn started in during this run. */
  private readonly started = new Set<string>();
  private writing: Promise<void> = Promise.resolve();
  readonly ready: Promise<void>;
  constructor(private readonly store: WorkInFlightStore, private readonly startedAt = Date.now()) {
    this.ready = this.load();
  }
  maintenanceStatus() {
    return { running: this.running.size, restartReports: this.reports.length, interruptedReplies: this.cuts.size };
  }
  /** What the earlier run left running becomes a report of this restart; reports the Relay did not take yet stay. */
  private async load(): Promise<void> {
    const saved = parse(await this.store.read().catch(() => undefined));
    const ended = saved.running.filter(item => item.turn || item.background).map(item => ({ ref: item.ref, at: this.startedAt, turn: item.turn === true, background: item.background ?? 0 }));
    const fresh = new Set(ended.map(report => nativeSessionRefKey(report.ref)));
    this.reports = [...saved.reports.filter(report => !fresh.has(nativeSessionRefKey(report.ref))), ...ended].slice(-KEPT);
    for (const cut of [...saved.cuts, ...saved.running.flatMap(item => item.words ? [{ ref: item.ref, words: item.words }] : [])].slice(-KEPT)) this.cuts.set(nativeSessionRefKey(cut.ref), cut);
    if (saved.running.length || ended.length) await this.save();
  }
  private save(): Promise<void> {
    if (this.replySave) { clearTimeout(this.replySave); this.replySave = undefined; }
    const text = JSON.stringify({ running: [...this.running.values()], reports: this.reports, cuts: [...this.cuts.values()] } satisfies Saved);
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
  /** The reply the session's running turn writes now reads `words` (all of it so far); a turn that is not recorded keeps none. */
  replying(ref: NativeSessionRef, words: string): void {
    const was = this.running.get(nativeSessionRefKey(ref)), kept = cutReplyWords(words);
    if (!was?.turn || was.words === kept) return;
    if (kept) was.words = kept; else delete was.words;
    // The first words are written at once, as the person reads them; later ones wait for the next write.
    if (this.replySave) return;
    if (Date.now() - this.repliesSavedAt >= REPLY_SAVE_MS) { this.repliesSavedAt = Date.now(); void this.save(); return; }
    this.replySave = setTimeout(() => { this.replySave = undefined; this.repliesSavedAt = Date.now(); void this.save(); }, REPLY_SAVE_MS);
    this.replySave.unref?.();
  }
  /** The words of the session's reply an earlier run's restart cut, that its runtime has not been given yet; read once the record is loaded. */
  async cutReply(ref: NativeSessionRef): Promise<string | undefined> { await this.ready; return this.cuts.get(nativeSessionRefKey(ref))?.words; }
  /** The runtime took input that carried the cut reply, or its reply was never cut (its turn outlived the restart): it is not given again. */
  cutGiven(ref: NativeSessionRef): Promise<void> {
    return this.cuts.delete(nativeSessionRefKey(ref)) ? this.save() : this.writing;
  }
  /** The input that carried the cut reply was withdrawn before the runtime read it: the next input carries it. */
  cutWithdrawn(ref: NativeSessionRef, words: string): Promise<void> {
    const key = nativeSessionRefKey(ref);
    if (this.cuts.has(key)) return this.writing;
    this.cuts.set(key, { ref, words });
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
