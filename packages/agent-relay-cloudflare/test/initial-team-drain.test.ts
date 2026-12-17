import { createHash } from 'node:crypto';
import { expect, test } from 'vitest';
import { emptyRelayState, hostedAuthNamespace } from '@orchardworks/agent-relay-core';
import { initialDrainBinding } from '../scripts/initial-team-drain.mjs';
import { initialTeamDrain } from '../src/initial-team-drain.js';
import { SqliteRelayStore } from '../src/storage.js';
import { sqliteStorage } from './sqlite-storage.js';

const auth = { origin: 'https://relay.example', issuer: 'https://issuer.example', secret: 'fixture'.repeat(6) };
const hash = (...parts: string[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const writer = hash(hash('host'), hash('installation'));
const scope = (...writers: string[]) => ['v1', hash(...writers), ...writers].join(':');

async function saved() {
  const { storage } = sqliteStorage();
  const open = () => new SqliteRelayStore(storage, auth);
  const state = emptyRelayState(auth);
  state.tenants.push({ subject: 'owner', namespace: hostedAuthNamespace(auth, 'owner'),
    broker: { keys: [], creations: [], bindings: [], hosts: [{ id: 'host', installationId: 'installation',
      name: 'Host', providers: [], legacyDsh: false }] } });
  await open().commit(state);
  return { open, storage };
}

test('partial, duplicate, unsupported and unmatched manifests leave the complete selection untouched', async () => {
  const { open } = await saved();
  for (const input of ['', scope(), scope(writer).slice(0, -1), scope(writer, writer), scope('bad'),
    scope(writer, hash('missing')), scope(writer).replace('v1:', 'v2:'), scope(writer, hash('extra')).split(':').slice(0, -1).join(':')]) {
    await expect(initialTeamDrain(input, auth, open)).rejects.toThrow('initial Team drain');
  }
  expect(open().initial.tenants[0]!.broker.teamHolds).toBeUndefined();
});

test('an uncertain sync blocks publication and retries inspect the durable hold without replacing it', async () => {
  const { open, storage } = await saved();
  const original = storage.sync;
  storage.sync = async () => { throw Error('sync failed'); };
  await expect(initialTeamDrain(scope(writer), auth, open)).rejects.toThrow('sync failed');
  storage.sync = original;
  const restored = await initialTeamDrain(scope(writer), auth, open);
  expect(restored.storage.initial.tenants[0]!.broker.teamHolds).toEqual([{ hostId: 'host', generation: 1, phase: 'drain' }]);
});

test('a redacted inventory must match its independent count and contain unique digest pairs', () => {
  const row = { host: hash('host'), installation: hash('installation') };
  const pair = row.host + row.installation;
  expect(initialDrainBinding({ count: 1, writers: [row] })).toBe('v2:' + hash(pair) + ':' + pair);
  for (const inventory of [{ count: 2, writers: [row] }, { count: 2, writers: [row, row] },
    { count: 1, writers: [{ ...row, installation: 'raw' }] }, { count: 0, writers: [] }])
    expect(() => initialDrainBinding(inventory)).toThrow();
});
