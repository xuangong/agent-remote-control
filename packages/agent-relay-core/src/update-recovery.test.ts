import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { expect, it } from 'vitest';
import { createControllerRoutes } from './controller-routes.js';
import { changeHold, inventory, validTeamHolds } from './team-maintenance.js';
import { createUpdateObserver, dispatchUpdate } from './team-update.js';
import { routeFixture } from './test-utils/route-fixture.js';

const installation = createHash('sha256').update(JSON.stringify(['installation'])).digest('hex');
const source = { installation, version: '0.3.66', revision: 'c'.repeat(40), operation: { id: 'baseline', requestedAt: 10 } };
const original = { installation, version: '0.3.67', revision: 'b'.repeat(40), operation: { id: 'unresolved', requestedAt: 30 } };
const release = { version: '0.3.69', revision: 'd'.repeat(40), protocolVersion: '1.8.0', sha256: 'b'.repeat(64),
  asset: 'orchardworks-agent-remote-controller-0.3.69.tgz', platforms: ['darwin-arm64'], nodeMajor: 22 };
const operationId = 'replacement';
const reply = (data: unknown) => ({ status: 200, body: JSON.stringify(data) });
const conflict = { status: 409, code: 'maintenance_conflict' };

function fixture(enabled = true) {
  const f = routeFixture();
  const { state, host } = f;
  host.controller = { platform: 'darwin', arch: 'arm64', nodeMajor: 22, remoteUpdate: true, version: source.version, revision: source.revision };
  host.connectionId = 'connection';
  state.teamRegistration = () => 'selected';
  state.teamHolds = [{ hostId: host.id, generation: 6, phase: 'open', revision: source.revision, completedUpdate: source, pendingUpdate: original }];
  f.answerWith(() => reply({ phase: 'succeeded', version: source.version, operationId: source.operation.id, updatedAt: 20 }));
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const clock = { time: 100 };
  const latest = { ...release };
  const route = createControllerRoutes({ access: f.access, brokerState: state, rpc: f.rpc, successionAction: {} as never,
    options: { controllerReleases: { latest: async () => latest }, now: () => clock.time,
      updateRecoveryKey: enabled ? publicKey.export({ type: 'spki', format: 'der' }).toString('base64') : undefined } });
  const evidence = 'e'.repeat(64), at = 90;
  const row = (item: typeof original) => [installation, item.version, item.revision, item.operation.id, item.operation.requestedAt];
  const payload = ['arc-isolated-update-v1', host.id, 6, row(source), row(original), operationId, release.version,
    release.revision, release.sha256, host.connectionId, evidence, at];
  const signature = sign(null, Buffer.from(JSON.stringify(payload)), privateKey).toString('base64');
  const recover = (extra = {}, subject = 'owner') => f.call(route, 'POST', '/v1/remote/hosts/h1/controller-update/recover-team',
    { operationId, at, evidence, signature, ...extra }, subject);
  return { ...f, clock, latest, recover, view: () => inventory(state, host.id), posts: () => f.calls.filter(c => c.method === 'POST') };
}

it('requires separate recovery authority and an exact, fresh signature over release, hold and connection', async () => {
  await expect(fixture(false).recover()).rejects.toMatchObject(conflict);
  const f = fixture();
  await expect(f.recover({}, 'guest')).rejects.toMatchObject({ status: 403 });
  for (const extra of [{ signature: undefined, stopped: true }, { operationId: 'other-operation' }, { evidence: '0'.repeat(64) }, { at: 91 }])
    await expect(f.recover(extra)).rejects.toMatchObject(conflict);
  for (const change of [
    (f: ReturnType<typeof fixture>) => { f.host.connectionId = 'replaced'; },
    (f: ReturnType<typeof fixture>) => { f.latest.sha256 = 'f'.repeat(64); },
    (f: ReturnType<typeof fixture>) => { f.state.teamHolds[0]!.generation++; },
    (f: ReturnType<typeof fixture>) => { f.state.teamRegistration = () => 'conflict'; },
    (f: ReturnType<typeof fixture>) => { f.clock.time += 120000; },
    (f: ReturnType<typeof fixture>) => { f.state.teamHolds[0] = { hostId: 'h1', phase: 'drain', generation: 1 }; },
  ]) {
    const item = fixture();
    change(item);
    const before = item.view();
    await expect(item.recover()).rejects.toMatchObject(conflict);
    expect(item.view()).toEqual(before);
    expect(item.calls).toEqual([]);
  }
});

it('rejects a conflicting status or changed registration while reading the old runtime', async () => {
  const f = fixture();
  for (const phase of ['restarting', 'failed', 'succeeded']) {
    f.answerWith(() => reply({ phase, operationId: original.operation.id, version: original.version, updatedAt: 80 }));
    await expect(f.recover()).rejects.toMatchObject(conflict);
  }
  f.answerWith(() => { f.host.generation++; return reply({ phase: 'idle', updatedAt: 30 }); });
  await expect(f.recover()).rejects.toMatchObject(conflict);
  expect(f.view().pendingUpdate).toEqual(original);
  expect(f.posts()).toEqual([]);
});

it('retains both operations across a lost response and settles only the new receipt', async () => {
  const f = fixture();
  const action = (action: string) => changeHold(f.state, f.host.id, { action, generation: f.view().generation, operationId: f.view().pendingUpdate?.operation.id });
  await expect(action('revoke_update')).rejects.toMatchObject(conflict);
  f.answerWith(method => {
    if (method === 'GET') return reply({ phase: 'idle', updatedAt: 99 });
    throw Error('lost response');
  });
  const results = await Promise.allSettled([f.recover(), f.recover()]);
  expect(results.every(result => result.status === 'rejected')).toBe(true);
  expect(f.posts().map(row => JSON.parse(row.body!))).toEqual([{ version: release.version, operationId }]);
  expect(f.view()).toMatchObject({ revision: source.revision, completedUpdate: source, pendingUpdate: { operation: { id: operationId } },
    isolatedUpdate: { original, outcome: 'unknown', generation: 6 } });
  const saved = JSON.parse(JSON.stringify(f.state.teamHolds));
  expect(validTeamHolds(saved)).toBe(true);
  f.state.teamHolds = structuredClone(saved);
  saved[0].pendingUpdate.operation.id = 'mutated-id';
  expect(validTeamHolds(saved)).toBe(false);
  await expect(action('revoke_update')).rejects.toMatchObject(conflict);
  await expect(action('drain')).rejects.toMatchObject(conflict);
  await expect(f.recover()).rejects.toMatchObject(conflict);
  expect(f.posts()).toHaveLength(1);
  f.host.controller = { ...f.host.controller!, revision: release.revision, version: release.version };
  const observe = (id: string) => createUpdateObserver(f.state, async () =>
    reply({ phase: 'succeeded', operationId: id, version: release.version, updatedAt: 120 }))(f.host);
  await observe(original.operation.id);
  expect(f.view().fenced).toBe(true);
  await observe(operationId);
  expect(f.view().revision).toBe(release.revision);
  await action('drain');
  await action('cancel');
  expect(f.view().isolatedUpdate?.original).toEqual(original);
  for (const id of [operationId, original.operation.id]) {
    await expect(dispatchUpdate(f.state, f.host, { ...release, version: '0.3.70', revision: 'f'.repeat(40) },
      id, () => 150, async () => reply({}))).rejects.toMatchObject(conflict);
  }
});
