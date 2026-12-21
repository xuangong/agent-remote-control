// A disconnected probe outbox with a waiting delivery and a disputed claim. Reload each observation from disk.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createRelayState, emptyRelayState } from '../../packages/agent-relay-core/dist/state.js';
import { createSessionOutbox } from '../../packages/agent-relay-core/dist/session-outbox.js';
import { hash } from './joint-codex.mjs';

export async function probeOutbox(root, machines) {
  const auth = { origin: 'https://relay.invalid', issuer: 'https://gateway.invalid', secret: randomUUID() };
  const subject = 'drill';
  const path = join(root, 'outbox.json');
  function open(initial) {
    const state = createRelayState(auth, { initial, commit: value => writeFile(path, JSON.stringify(value), { flush: true }) },
      () => assert.fail('queue persistence failed'), () => {});
    return createSessionOutbox(state, { canQueue: (owner, id) => owner === subject && machines.some(m => m.id === id), ready() {} });
  }
  const initial = emptyRelayState(auth);
  initial.tenants.push({ subject, namespace: hash([auth.issuer, subject]), broker: { keys: [], hosts: [], bindings: [], creations: [] } });
  const outbox = open(initial);
  for (const { id: hostId, native } of machines) {
    const message = { hostId, nativeSessionId: native.thread, providerId: 'codex', text: 'pending' };
    await outbox.create(subject, { ...message, id: randomUUID() });
    const id = randomUUID();
    await outbox.create(subject, { ...message, id });
    await outbox.hostCall(hostId, { action: 'claim', id });
    await outbox.hostCall(hostId, { action: 'settle', id, outcome: 'unknown', error: 'Isolated for review.' });
  }
  const original = outbox.list(subject).entries;
  return async () => {
    const loaded = open(JSON.parse(await readFile(path, 'utf8')));
    const { entries } = loaded.list(subject);
    assert.deepEqual(entries, original);
    for (const machine of machines) {
      const available = await loaded.hostCall(machine.id, { action: 'poll' });
      assert.deepEqual(available.entries.map(row => row.id), original.filter(row => row.hostId === machine.id && row.status === 'waiting').map(row => row.id));
    }
    return entries.map(({ id, status }) => ({ id, operationId: id, progress: status === 'waiting' ? 0 : 1,
      effects: 0, unknown: status === 'unknown', quarantined: status === 'unknown' }));
  };
}
