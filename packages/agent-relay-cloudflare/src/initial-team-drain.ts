/** Select a reviewed set of installations without exposing raw registration IDs in Worker configuration. */
import { createHash } from 'node:crypto';
import { createRelayState, hostedRecordEncodingCosts, type HostedAuthOptions, type HostedRelayState } from '@orchardworks/agent-relay-core';
import type { SqliteRelayStore } from './storage.js';

const hash = (parts: string[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
function invalid(): never { throw new Error('Invalid or unmatched initial Team drain configuration.'); }

function selection(value: string) {
  if (typeof value !== 'string') invalid();
  const [version, checksum, ...writers] = value.split(':');
  if (version !== 'v1' || !writers.length || writers.length > 128 || !writers.every(id => /^[0-9a-f]{64}$/.test(id))
    || new Set(writers).size !== writers.length || hash(writers) !== checksum) invalid();
  return new Set(writers);
}

function pending(state: HostedRelayState, selected: Set<string>) {
  const found = new Set<string>();
  const additions: { tenant: number; hostId: string }[] = [];
  state.tenants.forEach(({ broker }, tenant) => {
    for (const host of broker.hosts) {
      const key = hash([hash([host.id]), hash([host.installationId])]);
      if (!selected.has(key)) continue;
      if (found.has(key)) invalid();
      found.add(key);
      const hold = broker.teamHolds?.find(row => row.hostId === host.id);
      if (!hold) additions.push({ tenant, hostId: host.id });
      // Never overwrite an existing fence, whole-Host drain or revision pin after release.
      else if (hold.seats || (hold.phase === 'open' && !hold.revision)) invalid();
    }
  });
  if (found.size !== selected.size) invalid();
  return additions;
}

/** Complete the durable mutation and read it back before creating brokers or scheduling work. */
export async function initialTeamDrain(value: string, auth: HostedAuthOptions, open: () => SqliteRelayStore) {
  const selected = selection(value);
  const storage = open();
  const additions = pending(storage.initial, selected);
  if (!additions.length) return storage;
  const state = createRelayState(auth, storage, () => {}, () => {}, hostedRecordEncodingCosts(auth));
  await state.mutate(draft => {
    for (const { tenant, hostId } of additions) {
      const broker = draft.tenants[tenant]!.broker;
      (broker.teamHolds ??= []).push({ hostId, generation: 1, phase: 'drain' });
    }
  });
  const restored = open();
  if (pending(restored.initial, selected).length) invalid();
  return restored;
}
