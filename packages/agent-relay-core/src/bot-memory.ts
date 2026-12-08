/**
 * A bot's memory (bots step 8c): short facts it learned, kept beside its mission. Only the bot's own sessions and the person write
 * it; a call here always acts on the bot that made it, so no other bot is ever named.
 */
import { randomUUID } from 'node:crypto';
import { BOT_MEMORY_FACTS, MEMORY_ENTRY_LIMIT, PROFILE_CHARS, PROFILE_ENTRIES, RECALL_DEFAULT, RECALL_MAX, fitProfile, noteExpiry, scanWrite,
  type BotFact, type MemoryEntry, type MemoryTier, type RecalledEntry, type WriteKind } from '@orchardworks/agent-remote-protocol';

const fail = (message: string): never => { throw new Error(message); };
const fold = (text: string) => text.replace(/\s+/g, ' ').trim().toLocaleLowerCase('en');
export const newFactId = () => 'f' + randomUUID().replaceAll('-', '').slice(0, 8);
/** Refuses a bot's text that fails the write scan, telling it why; the person's own writes never come here. */
export function assertWritable(kind: WriteKind, text: string): void {
  const verdict = scanWrite(kind, text);
  if (!verdict.ok) fail(verdict.reason);
}
/** The fact a reference means: its id, or its exact text. */
const find = (memory: readonly BotFact[], ref: string) => memory.find(fact => fact.id === ref) ?? memory.find(fact => fold(fact.text) === fold(ref));

/** Adds a fact, or replaces the one `replace` names; the same text twice is one fact. */
export function remembered(memory: readonly BotFact[], text: string, replace?: string, id: () => string = newFactId, limit = BOT_MEMORY_FACTS): { memory: BotFact[]; fact: BotFact } {
  const clean = text.replace(/\s+/g, ' ').trim() || fail('A fact needs some text.');
  if (replace !== undefined) {
    const old = find(memory, replace) ?? fail('No fact of yours has that id or text; read your memory in your standing instructions.');
    const fact = { id: old.id, text: clean };
    return { memory: memory.map(item => item === old ? fact : item).filter(item => item === fact || fold(item.text) !== fold(clean)), fact };
  }
  const same = memory.find(fact => fold(fact.text) === fold(clean));
  if (same) return { memory: [...memory], fact: same };
  if (memory.length >= limit) fail(`Your memory holds ${limit} facts; forget one first.`);
  const fact = { id: id(), text: clean };
  return { memory: [...memory, fact], fact };
}
/** Removes the fact a reference names. */
export function forgotten(memory: readonly BotFact[], ref: string): { memory: BotFact[]; fact: BotFact } {
  const fact = find(memory, ref) ?? fail('No fact of yours has that id or text.');
  return { memory: memory.filter(item => item !== fact), fact };
}

/** A profile entry as the tiers read it: a bot's fact or a fact about the person. */
export interface TierFact { id: string; text: string; at?: number; via?: 'review'; by?: string }
/** One bot's or the person's memory, by tier: the profile in stored order, the log oldest first, the notes oldest first. */
export interface TierList { profile: TierFact[]; log: MemoryEntry[]; notes: MemoryEntry[] }
export interface TierLimits { readonly log: number; readonly note: number }
export interface RememberInput { text: string; tier?: MemoryTier; days?: number; replace?: string }

const tierOrder: readonly MemoryTier[] = ['profile', 'log', 'note'];
const listOf = (tiers: TierList, tier: MemoryTier): ReadonlyArray<TierFact | MemoryEntry> => tier === 'profile' ? tiers.profile : tier === 'log' ? tiers.log : tiers.notes;
const located = (tiers: TierList, ref: string): { tier: MemoryTier; entry: TierFact | MemoryEntry } | undefined => {
  for (const match of [(entry: TierFact) => entry.id === ref, (entry: TierFact) => fold(entry.text) === fold(ref)])
    for (const tier of tierOrder) { const entry = listOf(tiers, tier).find(match); if (entry) return { tier, entry }; }
  return undefined;
};
const withoutId = (tiers: TierList, id: string): TierList => ({ profile: tiers.profile.filter(item => item.id !== id), log: tiers.log.filter(item => item.id !== id), notes: tiers.notes.filter(item => item.id !== id) });
const recalled = (tier: MemoryTier, entry: TierFact | MemoryEntry): RecalledEntry =>
  ({ id: entry.id, tier, ...(entry.at !== undefined ? { at: entry.at } : {}), ...('expiresAt' in entry && entry.expiresAt !== undefined ? { expiresAt: entry.expiresAt } : {}), text: entry.text });
const dated = (entry: TierFact, at: number): MemoryEntry => ({ id: entry.id, text: entry.text, at: entry.at ?? at, ...(entry.by ? { by: entry.by } : {}), ...(entry.via ? { via: entry.via } : {}) });

/**
 * The tiers as they stand at `now`: the profile is the prefix within its caps and the rest of a stored profile becomes dated log entries
 * (nothing is dropped), expired notes are gone, and the log and the notes keep their newest entries within their limits.
 */
export function settledTiers(tiers: TierList, now: number, limits: TierLimits): TierList {
  const { profile, overflow } = fitProfile(tiers.profile);
  const log = [...overflow.map(entry => dated(entry, now)), ...tiers.log].sort((a, b) => a.at - b.at).slice(-limits.log);
  const notes = tiers.notes.filter(note => (note.expiresAt ?? Infinity) > now).slice(-limits.note);
  return { profile, log, notes };
}
/**
 * Writes one entry: a note unless a tier is named. `replace` names an entry of any tier, which keeps its id and moves to the tier named
 * (its own when none is); the same text twice is one entry, moved when another tier is named. A profile write past its caps is refused.
 */
export function rememberIn(current: TierList, input: RememberInput, now: number, limits: TierLimits, id: () => string = newFactId, stamp: { by?: string; via?: 'review' } = {}): { tiers: TierList; entry: RecalledEntry } {
  const text = input.text.replace(/\s+/g, ' ').trim() || fail('An entry needs some text.');
  if (text.length > MEMORY_ENTRY_LIMIT) fail(`An entry is at most ${MEMORY_ENTRY_LIMIT} characters.`);
  const tiers = settledTiers(current, now, limits);
  const old = input.replace !== undefined ? located(tiers, input.replace) ?? fail('No entry of yours has that id or text; find it with recall.') : located(tiers, text);
  if (old && input.replace === undefined && (input.tier === undefined || input.tier === old.tier) && old.tier !== 'note') return { tiers, entry: recalled(old.tier, old.entry) };
  const tier = input.tier ?? old?.tier ?? 'note', entryId = old?.entry.id ?? id();
  const rest = withoutId(tiers, entryId), same = (item: TierFact) => fold(item.text) !== fold(text);
  const kept: TierList = { profile: rest.profile.filter(same), log: rest.log.filter(same), notes: rest.notes.filter(same) };
  const by = stamp.by ? { by: stamp.by } : {}, via = stamp.via ? { via: stamp.via } : {};
  if (tier === 'profile') {
    const profile = [...kept.profile, { id: entryId, text, at: now, ...by, ...via }];
    if (profile.length > PROFILE_ENTRIES) fail(`Your profile holds ${PROFILE_ENTRIES} entries; forget one or write it to the log first.`);
    if (fitProfile(profile).overflow.length) fail(`Your profile holds ${PROFILE_CHARS.toLocaleString('en')} characters; forget one or write it to the log first.`);
    return { tiers: { ...kept, profile }, entry: { id: entryId, tier, at: now, text } };
  }
  const entry: MemoryEntry = { id: entryId, text, at: now, ...(tier === 'note' ? { expiresAt: noteExpiry(now, input.days) } : {}), ...by, ...via };
  const next = tier === 'log' ? { ...kept, log: [...kept.log, entry].slice(-limits.log) } : { ...kept, notes: [...kept.notes, entry].slice(-limits.note) };
  return { tiers: next, entry: recalled(tier, entry) };
}
/** Removes the entry of any tier that a reference names: its id, or its exact text. */
export function forgetIn(current: TierList, ref: string, now: number, limits: TierLimits): { tiers: TierList; entry: RecalledEntry } {
  const tiers = settledTiers(current, now, limits);
  const found = located(tiers, ref) ?? fail('No entry of yours has that id or text; find it with recall.');
  return { tiers: withoutId(tiers, found.entry.id), entry: recalled(found.tier, found.entry) };
}
const words = (text: string) => fold(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
/**
 * The entries that match a query, best first: each word of the query found in an entry counts, the whole query found counts once more,
 * and newer wins a tie (the profile, which carries no date, counts as newest). An empty query lists everything, newest first.
 */
export function recallIn(current: TierList, query: string, options: { tier?: MemoryTier; limit?: number }, now: number): RecalledEntry[] {
  return rankedIn(current, query, options.tier, now).slice(0, recallLimit(options.limit)).map(item => item.entry);
}
/** How many entries recall answers: 20 unless asked, at most 50. */
export const recallLimit = (limit: number | undefined) => Math.min(RECALL_MAX, Math.max(1, Math.round(limit ?? RECALL_DEFAULT)));
/** Every matching entry with its score, best first; two lists ranked this way merge by the same order (`byRank`). */
export function rankedIn(current: TierList, query: string, tier: MemoryTier | undefined, now: number): Array<{ entry: RecalledEntry; score: number }> {
  const tiers = settledTiers(current, now, { log: Infinity, note: Infinity }), wanted = fold(query), terms = [...new Set(words(query))];
  const scored = tierOrder.filter(item => !tier || tier === item).flatMap(item => listOf(tiers, item).map(entry => {
    const text = fold(entry.text);
    return { entry: recalled(item, entry), score: wanted ? terms.filter(term => text.includes(term)).length + (text.includes(wanted) ? 1 : 0) : 1 };
  })).filter(item => item.score > 0);
  return scored.sort(byRank);
}
export const byRank = (a: { entry: RecalledEntry; score: number }, b: { entry: RecalledEntry; score: number }) => b.score - a.score || (b.entry.at ?? Infinity) - (a.entry.at ?? Infinity);
