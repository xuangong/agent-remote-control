import type { HistoryPage, ProjectedTimelineEntry } from '@orchardworks/agent-remote-protocol';
import { lastTurns } from './turn-reading.js';

/**
 * How a bot reads another session (read_sub_session, read_bot, read_main_session): content only by default, the same rule as the
 * conversation's content-only mode (conversation-column V17). Every message, in the order it was written, and the steps between two
 * messages (tool calls and their output, thinking, todos, notices) folded into one work line that names them and carries their seq
 * range. By default a reader gets only what it has not read yet of that session; `since`/`until` scope a read by time; `detail`
 * reads steps whole, by seq, turn or tool; `view: 'full'` returns the page's whole entries. Rules: bot-tools-reading.md.
 */

export type ReadCursor = { readonly epoch: string; readonly seq: number };
export type ReadPage = HistoryPage['payload'];
export type FetchReadPage = (request: { direction: 'tail' | 'before' | 'after'; cursor?: ReadCursor; limit: number }) => Promise<ReadPage>;

export interface ReadQuery {
  readonly view?: 'content' | 'full';
  /** Only what this reader has not read yet (the default); false reads the recent page again. */
  readonly unread?: boolean;
  readonly since?: string;
  readonly until?: string;
  readonly before?: ReadCursor;
  /** Keep only the last turns of what is read. */
  readonly turns?: number;
  readonly detail?: { readonly seq?: number; readonly to_seq?: number; readonly turn?: string; readonly tool?: string };
}

/** One line of a content read. */
export type ContentLine =
  | { seq: number; at: string; turn?: string; person: string }
  | { seq: number; at: string; turn?: string; input: string }
  | { seq: number; at: string; turn?: string; agent: string }
  | { seq: number; at: string; turn?: string; letter: string; from: string; to: string }
  | { seq: string; at: string; turn?: string; work: string; failed?: number };

/** The page a read starts from when it has no cursor, as before content reads. */
export const READ_PAGE_LIMIT = 20;
/** Rows per page when a reader catches up after its cursor. */
const AFTER_PAGE_LIMIT = 50;
/** Pages one read walks at most (catching up, going back to `since`, or looking for a detail). */
export const READ_MAX_PAGES = 10;
/** Characters one read returns at most. */
export const READ_BUDGET = 48000;
/** Turns a read without a place returns at most. */
export const PLACELESS_TURNS = 3;
/** What a read without a place says when it left earlier content out. */
export const SKIPPED_NOTE = `This read has no earlier place for you, so it gives the last ${PLACELESS_TURNS} turns only; earlier content was skipped. Read it with before (the older cursor), since, or detail.`;
/** Readers' cursors a Controller keeps; the oldest goes first. */
const CURSOR_LIMIT = 1000;

/** Where each reader stopped in each session it read, for this Controller's life. A reader without one reads the recent page. */
export class ReadCursors {
  private readonly cursors = new Map<string, ReadCursor>();
  get(key: string): ReadCursor | undefined { return this.cursors.get(key); }
  set(key: string, cursor: ReadCursor): void {
    this.cursors.delete(key);
    this.cursors.set(key, cursor);
    if (this.cursors.size > CURSOR_LIMIT) this.cursors.delete(this.cursors.keys().next().value as string);
  }
}

/** The key of a reader's cursor in one session. */
export const readCursorKey = (reader: { providerId: string; nativeSessionId: string }, target: { providerId: string; nativeSessionId: string }) =>
  JSON.stringify([reader.providerId, reader.nativeSessionId, target.providerId, target.nativeSessionId]);

const at = (timestamp: string) => timestamp.replace(/\.\d+Z$/, 'Z');
const stepName = (item: ProjectedTimelineEntry['item']): string => {
  switch (item.type) {
    case 'tool_call': return item.name;
    case 'reasoning': return 'thinking';
    case 'interaction': return 'request';
    case 'error': return 'notice';
    default: return item.type;
  }
};
const failedStep = (item: ProjectedTimelineEntry['item']) => item.type === 'error' || (item.type === 'tool_call' || item.type === 'compaction') && item.status === 'failed';

/** "Bash ×2, Read": the step names of a work line in the order they first came, counted. */
function workWords(names: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  return [...counts].map(([name, count]) => count > 1 ? `${name} ×${count}` : name).join(', ');
}

/** The content lines of entries: every message in order, each run of steps between them one work line. */
export function contentLines(entries: readonly ProjectedTimelineEntry[]): ContentLine[] {
  const lines: ContentLine[] = [];
  let run: ProjectedTimelineEntry[] = [], lastTurn: string | undefined;
  const turnOf = (entry: ProjectedTimelineEntry) => {
    if (!entry.turnId || entry.turnId === lastTurn) return {};
    lastTurn = entry.turnId;
    return { turn: entry.turnId };
  };
  const flush = () => {
    if (!run.length) return;
    const first = run[0]!, last = run.at(-1)!, failed = run.filter(entry => failedStep(entry.item)).length;
    lines.push({ seq: `${first.seqStart}-${last.seqEnd}`, at: at(first.timestamp), ...turnOf(first), work: workWords(run.map(entry => stepName(entry.item))), ...(failed ? { failed } : {}) });
    run = [];
  };
  for (const entry of entries) {
    const item = entry.item, head = () => ({ seq: entry.seqStart, at: at(entry.timestamp), ...turnOf(entry) });
    if (item.type === 'user_message') { flush(); lines.push(item.background ? { ...head(), input: item.text } : { ...head(), person: item.text }); }
    else if (item.type === 'assistant_message') { flush(); lines.push({ ...head(), agent: item.text }); }
    else if (item.type === 'agent_communication') { flush(); lines.push({ ...head(), letter: item.text, from: item.sender, to: item.recipient }); }
    else run.push(entry);
  }
  flush();
  return lines;
}

/** Entries from the oldest, up to the budget: the served ones and whether some were left out. */
function withinBudget<T>(items: readonly T[]): { served: T[]; more: boolean } {
  let remaining = READ_BUDGET;
  const served: T[] = [];
  for (const item of items) {
    remaining -= JSON.stringify(item).length;
    if (remaining < 0 && served.length) return { served, more: true };
    served.push(item);
  }
  return { served, more: false };
}

/** Merges pages that may repeat an entry still growing at their seam: the later copy wins. */
function merged(entries: readonly ProjectedTimelineEntry[]): ProjectedTimelineEntry[] {
  const bySeq = new Map<number, ProjectedTimelineEntry>();
  for (const entry of entries) bySeq.set(entry.seqStart, entry);
  return [...bySeq.values()].sort((a, b) => a.seqStart - b.seqStart);
}

/** Reads the pages back from the tail while `more` holds for the oldest entry read, at most READ_MAX_PAGES. */
async function readBack(fetch: FetchReadPage, more: (oldest: ProjectedTimelineEntry, entries: readonly ProjectedTimelineEntry[]) => boolean): Promise<{ page: ReadPage; entries: ProjectedTimelineEntry[] }> {
  const first = await fetch({ direction: 'tail', limit: READ_PAGE_LIMIT });
  let entries = first.entries, page = first;
  for (let pages = 1; pages < READ_MAX_PAGES && page.hasOlder && page.startCursor && entries[0] && more(entries[0], entries); pages++) {
    page = await fetch({ direction: 'before', cursor: page.startCursor, limit: READ_PAGE_LIMIT });
    if (!page.entries.length) break;
    entries = [...page.entries, ...entries];
  }
  return { page: { ...first, startCursor: page.startCursor, hasOlder: page.hasOlder }, entries };
}

/** Steps read whole: the entries a detail names, from the tail back. */
async function readDetail(fetch: FetchReadPage, detail: NonNullable<ReadQuery['detail']>) {
  const from = detail.seq, to = detail.to_seq ?? detail.seq;
  const matches = (entry: ProjectedTimelineEntry) => (from === undefined || entry.seqEnd >= from && entry.seqStart <= to!)
    && (detail.turn === undefined || entry.turnId === detail.turn)
    && (detail.tool === undefined || entry.item.type === 'tool_call' && (entry.item.name === detail.tool || entry.item.callId === detail.tool));
  const { page, entries } = await readBack(fetch, (oldest, read) => {
    if (from !== undefined) return oldest.seqEnd >= from;
    if (detail.turn !== undefined) return !read.some(entry => entry.turnId === detail.turn) || oldest.turnId === detail.turn;
    return true;
  });
  const found = entries.filter(matches);
  const { served, more } = withinBudget(found);
  return { epoch: page.epoch, detail, entries: served, ...(more ? { more: true } : {}), ...(found.length ? {} : { note: 'No step of the recent pages matches.' }) };
}

/**
 * One read of a session: content lines (or whole entries with view full) of what the reader has not read yet, of a time range, or of
 * the page before a cursor. Moves the reader's cursor to the last entry served when the read reaches the session's end.
 */
export async function readSession(fetch: FetchReadPage, query: ReadQuery, cursors?: ReadCursors, key?: string): Promise<Record<string, unknown>> {
  if (query.detail) return readDetail(fetch, query.detail);
  const full = query.view === 'full';
  let entries: ProjectedTimelineEntry[], page: ReadPage, unread = false, reset = false, placeless = false;
  if (query.before) {
    page = await fetch({ direction: 'before', cursor: query.before, limit: READ_PAGE_LIMIT });
    entries = page.entries;
  } else {
    const seen = query.unread !== false && query.since === undefined && key ? cursors?.get(key) : undefined;
    let caughtUp: { page: ReadPage; entries: ProjectedTimelineEntry[] } | undefined;
    if (seen) {
      const read: ProjectedTimelineEntry[] = [];
      let cursor: ReadCursor = seen, last: ReadPage | undefined;
      for (let pages = 0; pages < READ_MAX_PAGES; pages++) {
        last = await fetch({ direction: 'after', cursor, limit: AFTER_PAGE_LIMIT });
        if (last.reset || last.staleCursor || last.gap || last.error) { last = undefined; reset = true; break; }
        read.push(...last.entries);
        if (!last.hasNewer || !last.endCursor || last.endCursor.seq <= cursor.seq) break;
        cursor = last.endCursor;
      }
      if (last) caughtUp = { page: last, entries: merged(read) };
    }
    if (caughtUp) ({ page, entries } = caughtUp), unread = true;
    else if (query.since !== undefined) {
      const since = query.since;
      ({ page, entries } = await readBack(fetch, oldest => oldest.timestamp >= since));
      entries = entries.filter(entry => entry.timestamp >= since);
    } else {
      page = await fetch({ direction: 'tail', limit: READ_PAGE_LIMIT });
      entries = page.entries;
      // Without a place (a first read, a restarted or moved Controller) a read gives the last turns only, never the whole history.
      placeless = true;
    }
  }
  if (query.until !== undefined) entries = entries.filter(entry => entry.timestamp <= query.until!);
  const turns = query.turns ?? (placeless ? PLACELESS_TURNS : undefined);
  const before = entries.length;
  if (turns !== undefined) entries = lastTurns(entries.map(entry => ({ ...entry, type: entry.item.type })), turns).map(({ type: _type, ...entry }) => entry);
  const skipped = placeless && (entries.length < before || page.hasOlder);
  const { served, more } = withinBudget<ProjectedTimelineEntry | ContentLine>(full ? entries : contentLines(entries));
  // The cursor moves only past what was served, and only by a read that reached the end: a read back or up to a time leaves it.
  if (cursors && key && !query.before && query.until === undefined) {
    const lastServed = full ? (served.at(-1) as ProjectedTimelineEntry | undefined)?.seqEnd : lastSeq(served as readonly ContentLine[], entries);
    const seq = lastServed ?? (unread ? cursors.get(key)?.seq : page.window.maxSeq);
    if (seq !== undefined) cursors.set(key, { epoch: page.epoch, seq });
  }
  return {
    epoch: page.epoch,
    ...(unread ? { unread: true } : {}), ...(reset ? { reset: true } : {}),
    ...(full ? { view: 'full', entries: served } : { lines: served }),
    ...(more ? { more: true } : {}),
    ...(unread && !served.length ? { note: 'Nothing new since your last read.' } : {}),
    ...(skipped ? { skipped: SKIPPED_NOTE } : {}),
    ...(!unread && (entries[0] ?? page.startCursor) ? { older: entries[0] ? { epoch: page.epoch, seq: entries[0].seqStart } : page.startCursor, hasOlder: page.hasOlder || skipped } : {}),
  };
}

/** The seq of the last entry the served lines cover. */
function lastSeq(lines: readonly ContentLine[], entries: readonly ProjectedTimelineEntry[]): number | undefined {
  const line = lines.at(-1);
  if (!line) return undefined;
  if (typeof line.seq === 'string') return Number(line.seq.split('-')[1]);
  return entries.find(entry => entry.seqStart === line.seq)?.seqEnd ?? line.seq;
}

/** What a read tool says about reading, the same for every one. */
export const READ_HELP = 'By default a read is content only: every message, in order, with the steps between two messages (tool calls and their output, thinking, notices) folded into one work line that names them and gives their seq range; and only what you have not read yet of this session since your last read (unread false reads the recent page again). A read with no earlier place of yours (a first read, or after the Controller restarted or moved) gives the last 3 turns only and says when earlier content was skipped. since and until (ISO times) keep a time range. detail reads steps whole when you need them: seq (to_seq for a range), turn, or tool (a tool\'s name or call id). view full returns whole entries. Pass older from a previous result as before to read further back.';

/** The read arguments every read tool takes. */
export const READ_PROPERTIES = {
  view: { type: 'string', enum: ['content', 'full'] },
  unread: { type: 'boolean' },
  since: { type: 'string', minLength: 1, maxLength: 40 },
  until: { type: 'string', minLength: 1, maxLength: 40 },
  detail: { type: 'object', properties: { seq: { type: 'integer', minimum: 0 }, to_seq: { type: 'integer', minimum: 0 }, turn: { type: 'string', minLength: 1, maxLength: 300 }, tool: { type: 'string', minLength: 1, maxLength: 300 } }, additionalProperties: false },
  before: { type: 'object', properties: { epoch: { type: 'string' }, seq: { type: 'integer' } }, required: ['epoch', 'seq'], additionalProperties: false },
} as const;

/** A time a reader passed, as the timeline writes times; refused when it is none. */
function readTime(value: unknown, name: string): string | undefined {
  if (value === undefined) return undefined;
  const time = typeof value === 'string' ? Date.parse(value) : NaN;
  if (Number.isNaN(time)) throw new Error(`${name} is not a time; pass an ISO time such as 2026-12-11T05:40:00Z.`);
  return new Date(time).toISOString();
}

/** The read query of a read tool's arguments. */
export function readQuery(args: Record<string, unknown>): ReadQuery {
  const since = readTime(args.since, 'since'), until = readTime(args.until, 'until');
  const detail = args.detail as ReadQuery['detail'] | undefined;
  if (detail && detail.seq === undefined && detail.turn === undefined && detail.tool === undefined) throw new Error('detail names a seq, a turn or a tool.');
  return {
    ...(args.view === 'full' ? { view: 'full' as const } : {}),
    ...(args.unread === false ? { unread: false } : {}),
    ...(since ? { since } : {}), ...(until ? { until } : {}),
    ...(detail ? { detail } : {}),
    ...(args.before ? { before: args.before as ReadCursor } : {}),
  };
}
