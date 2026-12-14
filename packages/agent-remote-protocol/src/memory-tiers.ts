import { Type, type Static } from '@sinclair/typebox';
import { withFallback } from './tolerant-read.js';

/**
 * The tiers of a bot's memory and of the facts about the person (coordination gaps design 3). The profile is injected into every turn and
 * is held to a hard cap; the log is a dated record and the notes are short-lived; neither is injected, both are found with `recall`.
 * The profile is a prefix of the stored list: what does not fit is read as log, so a list saved before the tiers loads without migration.
 */
export const MEMORY_TIERS = ['profile', 'log', 'note'] as const;
export const MemoryTier = withFallback(Type.Union(MEMORY_TIERS.map(tier => Type.Literal(tier))), 'note');
export type MemoryTier = Static<typeof MemoryTier>;
export const PROFILE_ENTRIES = 24;
export const PROFILE_CHARS = 4000;
export const MEMORY_ENTRY_LIMIT = 300;
/** How many log entries and notes a bot and the person keep; the oldest log entries go first. */
export const MEMORY_KEEP = { bot: { log: 500, note: 100 }, person: { log: 200, note: 50 } } as const;
export const NOTE_DAYS_DEFAULT = 7;
export const NOTE_DAYS_MAX = 30;
export const RECALL_DEFAULT = 20;
export const RECALL_MAX = 50;
const DAY_MS = 24 * 60 * 60_000;

const strict = { additionalProperties: false } as const;
const time = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
/** One log entry or note: dated; a note carries when it expires. `by`: the bot that wrote a fact about the person. */
export const MemoryEntry = Type.Object({ id: Type.String({ pattern: '^f[0-9a-f]{8}$' }), text: Type.String({ minLength: 1, maxLength: MEMORY_ENTRY_LIMIT }), at: time,
  expiresAt: Type.Optional(time), by: Type.Optional(Type.String({ minLength: 1, maxLength: 60 })), via: Type.Optional(Type.Literal('review')) }, strict);
export type MemoryEntry = Static<typeof MemoryEntry>;
/** The tiers kept apart from the profile: a bot's in its inbox, the person's in the account library. */
export const MemoryShelf = Type.Object({ log: Type.Array(MemoryEntry, { maxItems: MEMORY_KEEP.bot.log }), notes: Type.Array(MemoryEntry, { maxItems: MEMORY_KEEP.bot.note }) }, strict);
export type MemoryShelf = Static<typeof MemoryShelf>;
/** One entry `recall` answers. */
export interface RecalledEntry { id: string; tier: MemoryTier; at?: number; expiresAt?: number; text: string }

/** The profile part of a stored list: the longest prefix within the entry and character caps; the rest is read as log. */
export function fitProfile<T extends { text: string }>(entries: readonly T[]): { profile: T[]; overflow: T[] } {
  let chars = 0, count = 0;
  for (const entry of entries) {
    if (count >= PROFILE_ENTRIES || chars + entry.text.length > PROFILE_CHARS) break;
    chars += entry.text.length; count++;
  }
  return { profile: entries.slice(0, count), overflow: entries.slice(count) };
}
/** When a note written now for `days` expires (1 to 30 days, 7 when not given). */
export function noteExpiry(now: number, days: number | undefined): number {
  const kept = Math.min(NOTE_DAYS_MAX, Math.max(1, Math.round(days ?? NOTE_DAYS_DEFAULT)));
  return now + kept * DAY_MS;
}
