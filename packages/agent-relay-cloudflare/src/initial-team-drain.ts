/** Select a reviewed set of installations without exposing raw registration IDs in Worker configuration. */
import { createHash } from 'node:crypto';
import { createRelayState, hostedRecordEncodingCosts, type HostedAuthOptions, type HostedRelayState } from '@orchardworks/agent-relay-core';
import type { SqliteRelayStore } from './storage.js';

const hash = (parts: string[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
function invalid(): never { throw new Error('Invalid or unmatched initial Team drain configuration.'); }

function selection(value: string) {
  if (typeof value !== 'string') invalid();
  const [version, checksum, ...writers] = value.split(':');
  const legacy = version === 'v1';
  const format = legacy ? /^[0-9a-f]{64}$/ : /^[0-9a-f]{128}$/;
  if ((!legacy && version !== 'v2') || !writers.length || writers.length > 128 || !writers.every(id => format.test(id))
    || new Set(writers).size !== writers.length || hash(writers) !== checksum) invalid();
  const selected = new Set(writers);
  const hosts = new Set(writers.map(id => id.slice(0, 64)));
  const installations = new Set(writers.map(id => id.slice(64)));
  if (!legacy && (hosts.size !== writers.length || installations.size !== writers.length)) invalid();
  const key = (host: string, installation: string) => legacy ? hash([host, installation]) : host + installation;
  const ambiguous = new Set<string>();
  const teamRegistration = (id: string, installationId: string) => {
    const host = hash([id]), installation = hash([installationId]);
    const pair = key(host, installation);
    if (ambiguous.has(pair)) return 'conflict' as const;
    if (selected.has(pair)) return 'selected' as const;
    if (!legacy && (hosts.has(host) || installations.has(installation))) return 'conflict' as const;
  };
  return { selected, key, legacy, ambiguous, teamRegistration };
}

function pending(state: HostedRelayState, scope: ReturnType<typeof selection>) {
  const found = new Set<string>();
  let conflict = false;
  const additions: { tenant: number; hostId: string }[] = [];
  state.tenants.forEach(({ broker }, tenant) => {
    for (const host of broker.hosts) {
      const key = scope.key(hash([host.id]), hash([host.installationId]));
      if (!scope.selected.has(key)) continue;
      if (found.has(key)) {
        if (scope.legacy) invalid();
        scope.ambiguous.add(key);
        conflict = true;
        continue;
      }
      found.add(key);
      const hold = broker.teamHolds?.find(row => row.hostId === host.id);
      if (!hold) additions.push({ tenant, hostId: host.id });
      // Never overwrite an existing fence, whole-Host drain or revision pin after release.
      else if (hold.seats || (hold.phase === 'open' && !hold.revision)) {
        if (scope.legacy) invalid();
        conflict = true;
      }
    }
  });
  if (conflict || found.size !== scope.selected.size) {
    if (scope.legacy) invalid();
    console.error('Team registration drift. Reconcile the initial drain inventory before release.');
  }
  return additions;
}

/** Complete the durable mutation and read it back before creating brokers or scheduling work. */
export async function initialTeamDrain(value: string, auth: HostedAuthOptions, open: () => SqliteRelayStore) {
  const scope = selection(value);
  const storage = open();
  const additions = pending(storage.initial, scope);
  if (!additions.length) return { storage, teamRegistration: scope.teamRegistration };
  const state = createRelayState(auth, storage, () => {}, () => {}, hostedRecordEncodingCosts(auth));
  await state.mutate(draft => {
    for (const { tenant, hostId } of additions) {
      const broker = draft.tenants[tenant]!.broker;
      (broker.teamHolds ??= []).push({ hostId, generation: 1, phase: 'drain' });
    }
  });
  const restored = open();
  if (pending(restored.initial, scope).length) invalid();
  return { storage: restored, teamRegistration: scope.teamRegistration };
}
