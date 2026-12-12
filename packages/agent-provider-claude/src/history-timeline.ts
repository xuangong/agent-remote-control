import type { AgentNativeTimelinePage, ProviderObservation } from '@orchardworks/agent-provider-sdk';
import { unknownNativeEventLine } from '@orchardworks/agent-provider-sdk';
import type { ClaudeTimelineMessage } from './catalog.js';
import { ClaudeImageRegistry } from './images.js';
import { unknownClaudeMessage, unknownClaudeRecord } from './native-kinds.js';
import { ClaudeEventProjector, record } from './projector.js';

/** The page size of `readNativeTimeline` when the caller names none, and the most it gives. */
export const DEFAULT_TIMELINE_PAGE_ITEMS = 200;
const MAX_TIMELINE_PAGE_ITEMS = 1000;

export class ClaudeTimelineError extends Error {}

/** Whether the adapter knows a native message or transcript record; one it does not know is a diagnostic and no row (gap 10). */
export function claudeNativeKnown(message: unknown, delivery: 'live' | 'history', onDiagnostic?: (line: string) => void): boolean {
  const kind = delivery === 'live' ? unknownClaudeMessage(message) : unknownClaudeRecord(message);
  if (kind === undefined) return true;
  try { onDiagnostic?.(unknownNativeEventLine('claude', kind, delivery, kind === '(unreadable)' ? 'unreadable' : 'unknown_kind')); } catch { /* Diagnostics cannot interrupt native observation. */ }
  return false;
}

/**
 * The history observations of a session's transcript rows, in transcript order: what a resumed session shows before its history
 * boundary. A row names the turn it belongs to, and its observations carry it.
 */
export function projectClaudeHistory(sessionId: string, messages: readonly ClaudeTimelineMessage[], images: ClaudeImageRegistry,
  onDiagnostic?: (line: string) => void): ProviderObservation[] {
  const projector = new ClaudeEventProjector(sessionId, 'history', images);
  return messages.flatMap(message => claudeNativeKnown(message, 'history', onDiagnostic) ? projector.project(message).map(observation => message.turnId && observation.type === 'observation'
    && observation.event.type !== 'runtime_updated' && observation.event.type !== 'thread_started' ? { ...observation, event: { ...observation.event, turnId: message.turnId } } : observation) : []);
}

interface TimelineCursor { version: 1; sessionId: string; /** Observations before the page that holds the cursor's newer neighbour. */ end: number; sourceKey: string }

/**
 * One page of a session's timeline newest first, from the transcript rows alone. Every observation of an item stays in one page, so a
 * tool's start and its result are never apart; a page holds `limit` items, or more when items of one page interleave beyond it.
 */
export function pageClaudeTimeline(sessionId: string, observations: readonly ProviderObservation[], options: { cursor?: string; limit?: number } = {}): AgentNativeTimelinePage {
  const limit = options.limit ?? DEFAULT_TIMELINE_PAGE_ITEMS;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_TIMELINE_PAGE_ITEMS) throw new ClaudeTimelineError('Invalid Claude timeline page limit.');
  const end = options.cursor === undefined ? observations.length : readCursor(sessionId, options.cursor, observations);
  const identity = (observation: ProviderObservation, at: number) => observation.itemIdentity?.key ?? `\u0000${at}`;
  const first = new Map<string, number>(), last = new Map<string, number>();
  for (let at = 0; at < end; at++) { const key = identity(observations[at]!, at); if (!first.has(key)) first.set(key, at); last.set(key, at); }
  // A cut before `at` is whole when no item starts before it and goes on after it.
  const open = new Array<number>(end + 1).fill(0);
  for (const [key, start] of first) { const stop = last.get(key)!; for (let at = start + 1; at <= stop; at++) open[at] = 1; }
  let start = end;
  const items = new Set<string>();
  while (start > 0) {
    start--;
    items.add(identity(observations[start]!, start));
    if (items.size >= limit && !open[start]) break;
  }
  const page = observations.slice(start, end);
  if (start === 0) return { observations: page };
  return { observations: page, olderCursor: Buffer.from(JSON.stringify({ version: 1, sessionId, end: start, sourceKey: observations[start]!.sourceKey } satisfies TimelineCursor)).toString('base64url') };
}

function readCursor(sessionId: string, cursor: string, observations: readonly ProviderObservation[]): number {
  let parsed: TimelineCursor;
  try {
    parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (!record(parsed) || parsed.version !== 1 || parsed.sessionId !== sessionId || !Number.isSafeInteger(parsed.end) || parsed.end < 1 || typeof parsed.sourceKey !== 'string') throw new Error();
  } catch { throw new ClaudeTimelineError('Invalid Claude timeline cursor.'); }
  // Rows only ever append to a transcript, so a cursor still names the same observation unless the transcript was rewritten.
  if (observations[parsed.end]?.sourceKey !== parsed.sourceKey) throw new ClaudeTimelineError('Claude timeline changed; start a new read.');
  return parsed.end;
}

/** The session's history observations, read from its transcript rows by a catalog and projected as a resume does; no process runs. */
export function readClaudeTimelineObservations(sessionId: string, messages: readonly ClaudeTimelineMessage[], onDiagnostic?: (line: string) => void): ProviderObservation[] {
  const images = new ClaudeImageRegistry(sessionId);
  try { return projectClaudeHistory(sessionId, messages, images, onDiagnostic); } finally { images.stop(); }
}
