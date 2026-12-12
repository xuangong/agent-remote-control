import type { AgentNativeTimelineFollow, ProviderObservation } from '@orchardworks/agent-provider-sdk';
import type { CodexAppServerTransport } from './app-server-transport.js';
import { CodexCommunicationHistory } from './communication-history.js';
import { projectCodexThreadHistory } from './history.js';
import { CodexImageRegistry } from './images.js';
import { COMMUNICATION_SEEK_SLACK_MS, communicationFileSize, communicationOffsetAtTime } from './communication-segment.js';
import { isRecord, readString } from './native.js';

/** Turns one native page holds while the follow catches up from the beginning of a thread. */
const CATCH_UP_TURNS = 10;
/** Turns the first read after a cursor asks for: the newest turn, and the one the cursor names, which is usually the next. */
const FIRST_FOLLOW_TURNS = 2;
const FOLLOW_PAGE_TURNS = 10;

/**
 * What the cursor holds, opaque to the caller: the newest turn already given and, while a follow started from the beginning of a thread is
 * still catching up, the native cursor of the next older-to-newer page.
 */
interface CodexFollowState {
  v: 1; s: string; /** the last turn given; null before the first */ t: string | null; /** native cursor of the next page of an ascending catch-up */ a?: string;
  /** the byte of the thread's rollout where the next turns' records begin: the next scan starts there, and never before */ k?: number;
}

const encode = (state: CodexFollowState): string => Buffer.from(JSON.stringify(state)).toString('base64url');
function decode(threadId: string, cursor: string): CodexFollowState | undefined {
  try {
    const state = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as CodexFollowState;
    return isRecord(state) && state.v === 1 && state.s === threadId && (state.t === null || typeof state.t === 'string') && (state.a === undefined || typeof state.a === 'string') && (state.k === undefined || Number.isSafeInteger(state.k) && state.k >= 0) ? state : undefined;
  } catch { return undefined; }
}

interface TurnPage { turns: Record<string, unknown>[]; next?: string }
const finished = (turn: Record<string, unknown>): boolean => turn.status !== 'inProgress';
const turnId = (turn: Record<string, unknown>): string | undefined => typeof turn.id === 'string' ? turn.id : undefined;

async function turnPage(transport: Pick<CodexAppServerTransport, 'request'>, threadId: string, params: Record<string, unknown>): Promise<TurnPage> {
  const page = await transport.request('thread/turns/list', { threadId, ...params });
  if (!isRecord(page) || !Array.isArray(page.data) || page.data.some(turn => !isRecord(turn) || typeof turn.id !== 'string' || !Array.isArray(turn.items))) throw new Error('Codex returned an invalid turn history page');
  return { turns: page.data as Record<string, unknown>[], ...(typeof page.nextCursor === 'string' && page.nextCursor ? { next: page.nextCursor } : {}) };
}

/**
 * The turns of a thread written after a cursor, from the Host's app-server with `thread/read` (metadata) and `thread/turns/list`; the thread
 * is never resumed and no turn starts. A turn is given once it is no longer in progress, whole, projected as the resumed session projects it
 * (`projectCodexThreadHistory`, then the communication supplement), so the observations equal what a reread gives for those turns.
 *
 * - No cursor: the cursor is the newest finished turn; only that page, without its items, is read. `fromStart`: the follow begins before the
 *   thread's first turn and catches up in ascending pages of ten turns, `more` while pages are left.
 * - A cursor: newest-first pages are read until the turn the cursor names; the turns before it are never read. A server that no longer holds
 *   that turn answers `reset`, as does a cursor this adapter did not make.
 */
export async function followCodexNativeTimeline(transport: Pick<CodexAppServerTransport, 'request'>, threadId: string,
  options: { cursor?: string; maxBytes?: number; fromStart?: true } = {}, communication = new CodexCommunicationHistory(id => transport.request('thread/read', { threadId: id, includeTurns: false }))): Promise<AgentNativeTimelineFollow> {
  if (options.maxBytes !== undefined && (!Number.isSafeInteger(options.maxBytes) || options.maxBytes < 1)) throw new Error('Invalid Codex timeline follow size.');
  if (options.cursor !== undefined && (typeof options.cursor !== 'string' || !options.cursor || options.cursor.length > 4096)) throw new Error('Invalid Codex timeline cursor.');
  const metadata = await transport.request('thread/read', { threadId, includeTurns: false });
  if (!isRecord(metadata) || !isRecord(metadata.thread) || metadata.thread.id !== threadId) throw new Error('Codex session metadata is unavailable.');
  const rolloutPath = readString(metadata.thread.path);
  const atEnd = async (): Promise<CodexFollowState> => {
    const newest = await turnPage(transport, threadId, { limit: FIRST_FOLLOW_TURNS, sortDirection: 'desc', itemsView: 'notLoaded' });
    const done = newest.turns.find(finished);
    // The rollout is followed from where the first unfinished turn began, or from its end when none runs.
    const path = rolloutPath;
    const running = newest.turns[0] && !finished(newest.turns[0]) ? newest.turns[0] : undefined;
    let k: number | undefined;
    if (path) {
      try { k = typeof running?.startedAt === 'number' ? await communicationOffsetAtTime(path, running.startedAt * 1000 - COMMUNICATION_SEEK_SLACK_MS) : await communicationFileSize(path); } catch { k = undefined; }
    }
    return { v: 1, s: threadId, t: done ? turnId(done)! : null, ...(k === undefined ? {} : { k }) };
  };
  const reset = async (): Promise<AgentNativeTimelineFollow> => ({ observations: [], cursor: encode(await atEnd()), reset: true });

  let state: CodexFollowState;
  if (options.cursor === undefined) {
    if (!options.fromStart) return { observations: [], cursor: encode(await atEnd()) };
    state = { v: 1, s: threadId, t: null, k: 0 };
  } else {
    const decoded = decode(threadId, options.cursor);
    if (!decoded) return reset();
    state = decoded;
  }

  let turns: Record<string, unknown>[];
  let catchUp: string | undefined;
  if (state.a !== undefined || options.cursor === undefined) {
    const page = await turnPage(transport, threadId, { limit: CATCH_UP_TURNS, sortDirection: 'asc', itemsView: 'full', ...(state.a === undefined ? {} : { cursor: state.a }) });
    turns = page.turns; catchUp = page.next;
  } else {
    // Newest first until the turn the cursor names; the turns found are those after it.
    const found: Record<string, unknown>[] = [];
    let known = state.t === null;
    for (let cursor: string | undefined, first = true; !known; first = false) {
      const page = await turnPage(transport, threadId, { limit: first ? FIRST_FOLLOW_TURNS : FOLLOW_PAGE_TURNS, sortDirection: 'desc', itemsView: 'full', ...(cursor === undefined ? {} : { cursor }) });
      for (const turn of page.turns) { if (turnId(turn) === state.t) { known = true; break; } found.push(turn); }
      cursor = page.next;
      if (!known && !cursor) return reset();
    }
    turns = found.reverse();
  }
  // A turn still in progress waits; only the newest turn can be.
  const complete = turns.findIndex(turn => !finished(turn));
  const given = complete < 0 ? turns : turns.slice(0, complete);
  const waiting = complete >= 0;
  const last = given.length ? turnId(given.at(-1)!)! : state.t;
  const next: CodexFollowState = { v: 1, s: threadId, t: last, ...(catchUp !== undefined && !waiting ? { a: catchUp } : {}), ...(state.k === undefined ? {} : { k: state.k }) };
  if (!given.length) return { observations: [], cursor: options.cursor ?? encode(next), ...(catchUp !== undefined && !waiting ? { more: true as const } : {}) };

  const images = new CodexImageRegistry(threadId);
  let observations: ProviderObservation[];
  try {
    const page = { ...metadata, thread: { ...metadata.thread, turns: given } };
    const supplemented = await communication.follow(page, projectCodexThreadHistory(page, threadId, { images }), state.k);
    observations = supplemented.observations;
    if (supplemented.next !== undefined) next.k = supplemented.next;
  } finally { images.stop(); }
  return { observations, cursor: encode(next), ...(next.a !== undefined ? { more: true as const } : {}) };
}
