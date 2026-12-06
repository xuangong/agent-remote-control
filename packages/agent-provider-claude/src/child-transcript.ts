/**
 * Whether a native Claude subagent still works, read from its own transcript (`<session>/subagents/agent-<id>.jsonl` and the
 * `.meta.json` beside it) rather than from the parent: a background subagent outlives the Agent call that started it and the turn
 * that called it. Pure: the reader passes in what the files say and the time.
 */

/** What the files of one subagent say. */
export interface ClaudeChildTranscriptFacts {
  id: string;
  /** The task the subagent was given, from its meta record or its first prompt. */
  title?: string;
  /** Started by another subagent rather than by the session itself. */
  nested: boolean;
  /** The CLI marked the subagent finished in its meta record. */
  finished?: boolean;
  /** When its transcript was last written, in milliseconds since the epoch. */
  modifiedAt: number;
  /** Its last transcript entry: the final answer, work in flight (a tool call, its result or a model request), or something else. */
  last?: ClaudeChildLastEntry;
}
export type ClaudeChildLastEntry = 'answer' | 'in_flight' | 'other';

/** A transcript written this recently belongs to a subagent at work. */
export const CHILD_RECENT_WRITE_MS = 2 * 60_000;
/** A tool call may run this long without the transcript growing; after that the subagent is taken as stopped (its process was ended). */
export const CHILD_IN_FLIGHT_MS = 30 * 60_000;

/** The subagent's state: working until its transcript says it finished, or it fell silent for longer than any call takes. */
export function childTranscriptStatus(facts: Pick<ClaudeChildTranscriptFacts, 'finished' | 'modifiedAt' | 'last'>, now: number): 'running' | 'closed' {
  if (facts.finished || facts.last === 'answer') return 'closed';
  const silent = now - facts.modifiedAt;
  if (silent < CHILD_RECENT_WRITE_MS) return 'running';
  return facts.last === 'in_flight' && silent < CHILD_IN_FLIGHT_MS ? 'running' : 'closed';
}

const record = (value: unknown): value is Record<string, any> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The kind of a transcript entry, as `childTranscriptStatus` reads the last one. */
export function lastEntryKind(entry: unknown): ClaudeChildLastEntry {
  if (!record(entry)) return 'other';
  if (entry.type === 'api-request') return 'in_flight';
  const message = record(entry.message) ? entry.message : undefined;
  const content = Array.isArray(message?.content) ? message.content : [];
  if (entry.type === 'assistant') {
    if (content.some((part: unknown) => record(part) && part.type === 'tool_use')) return 'in_flight';
    return message?.stop_reason === 'end_turn' || message?.stop_reason === 'stop_sequence' ? 'answer' : 'in_flight';
  }
  if (entry.type === 'user' && content.some((part: unknown) => record(part) && part.type === 'tool_result')) return 'in_flight';
  return 'other';
}

/** The facts of a meta record (`agent-<id>.meta.json`), when it is one. */
export function metaFacts(meta: unknown): { title?: string; nested: boolean; finished?: boolean } {
  if (!record(meta)) return { nested: false };
  const title = typeof meta.description === 'string' && meta.description.trim() ? meta.description.trim() : undefined;
  return { ...(title ? { title } : {}), nested: (typeof meta.spawnDepth === 'number' && meta.spawnDepth > 1) || typeof meta.parentAgentId === 'string',
    ...(meta.finished === true ? { finished: true } : {}) };
}

/** The first prompt of a transcript entry, as a title. */
export function promptTitle(entry: unknown): string | undefined {
  if (!record(entry) || entry.type !== 'user' || !record(entry.message)) return undefined;
  const content = entry.message.content;
  const text = typeof content === 'string' ? content : Array.isArray(content)
    ? content.filter(part => record(part) && part.type === 'text' && typeof part.text === 'string').map(part => part.text).join('\n') : '';
  return text.trim() ? text.trim().slice(0, 160) : undefined;
}
