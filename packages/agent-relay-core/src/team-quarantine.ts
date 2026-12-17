import { createHash } from 'node:crypto';

/**
 * Teams stored that this Relay does not accept as valid (a record a later or earlier version wrote, an over-cap board after a rollback).
 * Such a Team is kept as stored and readable; it blocks only writes to itself, never the account's other writes. A Team is tolerated
 * by its id and exact content, so any change to it is checked in full and must make it valid.
 */
const tolerated = new Map<string, Set<string>>();
/** Bounded: a Relay holds at most `ACCOUNT_TEAM_LIMIT` Teams per account; this is a safety ceiling, never a working limit. */
const QUARANTINE_LIMIT = 4096;
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value) ?? '').digest('hex');
const idOf = (value: unknown) => value !== null && typeof value === 'object' && typeof (value as { id?: unknown }).id === 'string' ? (value as { id: string }).id : undefined;

/**
 * Keeps a Team that failed validation at load, and logs it once by id and failing field (never content). False when it cannot be kept:
 * a value with no id is no Team record.
 */
export function quarantineTeam(team: unknown, problem: string | undefined, write: (line: string) => void = line => console.error(line)): boolean {
  const id = idOf(team);
  if (id === undefined) return false;
  const seen = tolerated.get(id);
  if (!seen && tolerated.size >= QUARANTINE_LIMIT) return false;
  const hash = digest(team);
  if (seen?.has(hash)) return true;
  if (!seen) write(JSON.stringify({ event: 'relay_team_quarantined', teamId: id, problem: (problem ?? 'unknown field').slice(0, 200) }));
  (seen ?? tolerated.set(id, new Set()).get(id)!).add(hash);
  return true;
}
/** Whether this exact Team content was kept at load though invalid. */
export function quarantinedTeam(team: unknown): boolean {
  const id = idOf(team), seen = id === undefined ? undefined : tolerated.get(id);
  return !!seen && seen.has(digest(team));
}
/** The ids of the Teams kept invalid, for diagnostics and tests. */
export function quarantinedTeamIds(): string[] { return [...tolerated.keys()]; }
/** Forgets every kept Team; tests only. */
export function clearTeamQuarantine(): void { tolerated.clear(); }
