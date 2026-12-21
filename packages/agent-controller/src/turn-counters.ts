import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AgentTurnCounter } from '@orchardworks/agent-provider-sdk';
import type { TeamSeat } from '@orchardworks/agent-remote-protocol';
import type { NativeTurn } from './session-core/chain-turns.js';

type Counter = NonNullable<NativeTurn['cumulative']>;
export const fields = ['input', 'cachedInput', 'cacheCreation', 'output'] as const;
export function validCounter(value: Counter): boolean {
  return !!value && Number.isSafeInteger(value.tokens) && value.tokens >= 0 && !!value.parts &&
    fields.every(k => value.parts[k] === undefined || Number.isSafeInteger(value.parts[k]) && value.parts[k]! >= 0) &&
    fields.reduce((n, k) => n + (value.parts[k] ?? 0), 0) === value.tokens;
}
export function advances(before: Counter, after: Counter): boolean {
  return validCounter(after) && after.tokens >= before.tokens && fields.every(k => (after.parts[k] ?? 0) >= (before.parts[k] ?? 0));
}
export function reportIdentity(team: string, member: string, provider: string, session: string, turn: string): string {
  return createHash('sha256').update(JSON.stringify([JSON.stringify([team, member]), provider, session, turn])).digest('hex');
}

/** Older Controllers kept no native receipt. Only independently reconciled, seat-bound entries can supply those missing identities. */
export async function recoverUsage(directory: string, controller: string, seat: TeamSeat, history: AgentTurnCounter[], known: string[],
  pending: string[], previous?: Counter) {
  const m = seat.member, session = m.nativeSessionId!;
  const binding = [controller, m.hostId, seat.teamId, m.id, m.providerId, session];
  if (!history.length || history.some((t, i) => !t.id || !validCounter(t) || i > 0 && !advances(history[i - 1]!, t))) return;
  const identities = history.map(t => reportIdentity(seat.teamId, m.id, m.providerId, session, t.id));
  if (new Set(identities).size !== history.length) return;
  const accepted = new Set(known);
  if (known.some((id, i) => identities[i] !== id)) return;
  const path = join(directory, 'usage-reconciliation.json');
  const evidence = await readFile(path, 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  });
  if (evidence !== undefined) {
    const ledger = JSON.parse(evidence);
    if (ledger.version !== 1 || !Array.isArray(ledger.seats)) return;
    const matches = ledger.seats.filter((s: { binding: string[] }) => JSON.stringify(s.binding) === JSON.stringify(binding));
    if (matches.length > 1) return;
    if (matches.length) {
      const turns = matches[0].turns;
      if (!Array.isArray(turns) || !turns.length || turns.length > history.length) return;
      for (const [i, row] of turns.entries()) {
        const t = history[i]!;
        const delta = t.tokens - (history[i - 1]?.tokens ?? 0);
        if (row.id !== t.id || row.tokens !== t.tokens || fields.some(k => row.parts?.[k] !== t.parts[k]) ||
          row.chainTokens !== delta || row.unattendedTokens !== delta) return;
        accepted.add(identities[i]!);
      }
    }
  }
  const n = accepted.size;
  if (!n || identities.slice(0, n).some(id => !accepted.has(id))) return;
  const tail = pending.filter(id => !accepted.has(id));
  if (JSON.stringify(tail) !== JSON.stringify(identities.slice(n))) return;
  const baseline = history[n - 1]!;
  // The saved counter belongs to the locally acknowledged prefix. Independent proof can extend that prefix.
  const saved = known.length ? history[known.length - 1]! : baseline;
  if (previous && (!validCounter(previous) || previous.tokens !== saved.tokens || fields.some(k => (previous.parts[k] ?? 0) !== saved.parts[k]))) return;
  return { counter: { session, tokens: baseline.tokens, parts: baseline.parts }, accepted: [...accepted], tail: history.slice(n) };
}
