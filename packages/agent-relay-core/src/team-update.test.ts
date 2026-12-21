import { createHash } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { routeFixture } from './test-utils/route-fixture.js';
import { createControllerRoutes } from './controller-routes.js';
import { createTeamRoutes } from './team-routes.js';
import { bindUpdate, createUpdateObserver } from './team-update.js';
import { changeHold, inventory, validTeamHolds } from './team-maintenance.js';

const old = { version: '0.3.63', revision: 'c'.repeat(40), platform: 'darwin', arch: 'arm64', nodeMajor: 22, remoteUpdate: true };
const release = { version: '0.3.64', revision: 'a'.repeat(40), protocolVersion: '1.8.0', sha256: 'b'.repeat(64),
  asset: 'orchardworks-agent-remote-controller-0.3.64.tgz', platforms: ['darwin-arm64'], nodeMajor: 22 };
const updated = { ...old, version: release.version, revision: release.revision };
const approval = { action: 'authorize_update', generation: 1, acceptInterruption: true, version: release.version,
  installation: createHash('sha256').update(JSON.stringify(['installation'])).digest('hex'), targetRevision: release.revision };
const receipt = { phase: 'succeeded', version: release.version, operationId: 'observed-update', updatedAt: 101 };
const response = (body: unknown) => ({ status: 200, body: JSON.stringify(body) });

function setup() {
  const run = routeFixture();
  const { state, host } = run;
  state.teamHolds = [{ hostId: host.id, generation: 1, phase: 'drain' }];
  state.teamRegistration = () => 'selected';
  host.controller = old;
  const authorize = (extra = {}) => changeHold(state, host.id, { ...approval, ...extra });
  const bind = (target = release) => bindUpdate(state, host, target, receipt.operationId, () => 100);
  return { ...run, authorize, bind, view: () => inventory(state, host.id) };
}

async function pending() {
  const f = setup();
  f.host.ready = false;
  await f.authorize();
  f.host.ready = true;
  await f.bind();
  f.host.controller = updated;
  return f;
}

it('requires explicit owner consent on the reviewed initial whole installation', async () => {
  const f = setup();
  const route = createTeamRoutes({ brokerState: f.state, access: f.access, teams: {} as never });
  await expect(f.call(route, 'POST', '/v1/remote/teams/maintenance/h1', approval, 'guest')).rejects.toMatchObject({ status: 403 });
  for (const extra of [{ installation: '0'.repeat(64) }, { acceptInterruption: false }, { targetRevision: 'abc' }, { version: '' }]) {
    await expect(f.authorize(extra)).rejects.toMatchObject({ status: 409 });
  }
  f.state.teamRegistration = () => undefined;
  await expect(f.authorize()).rejects.toMatchObject({ status: 409 });
  f.state.teamRegistration = () => 'selected';
  f.state.teamHolds[0]!.seats = ['a'.repeat(64)];
  await expect(f.authorize()).rejects.toMatchObject({ status: 409 });
  const read = vi.fn(async () => response(receipt));
  await createUpdateObserver(f.state, read)(f.host);
  expect(read).not.toHaveBeenCalled();
});

it('cannot bind a different release or replace an in-flight operation', async () => {
  const f = setup();
  await f.authorize();
  await expect(f.bind({ ...release, revision: 'b'.repeat(40) })).rejects.toMatchObject({ status: 409 });
  await f.bind();
  await expect(f.bind()).rejects.toMatchObject({ status: 409 });
  expect(f.view()).toMatchObject({ generation: 3, approval: { operation: { id: receipt.operationId } } });
  expect(validTeamHolds(f.state.teamHolds)).toBe(true);
  for (const extra of [{ generation: 5 }, { phase: 'open' }, { revision: old.revision }, { approval: { ...f.view().approval, operation: {} } }]) {
    expect(validTeamHolds([{ ...f.state.teamHolds[0], ...extra }])).toBe(false);
  }
});

it('requires the live registration and fresh matching successful evidence, then consumes it once', async () => {
  const f = await pending();
  const read = vi.fn(async () => response(receipt));
  const observe = createUpdateObserver(f.state, read);
  for (const extra of [{ ready: false }, { installationId: 'other' }, { controller: old },
    { controller: { ...updated, version: old.version } }, { controller: { ...updated, revision: old.revision } }]) {
    Object.assign(f.host, { ready: true, installationId: 'installation', controller: updated }, extra);
    await observe(f.host);
  }
  f.host.controller = updated;
  f.state.teamRegistration = () => 'conflict';
  await observe(f.host);
  expect(read).not.toHaveBeenCalled();
  f.state.teamRegistration = () => 'selected';
  for (const extra of [{ phase: 'restarting' }, { phase: 'failed' }, { version: old.version }, { operationId: 'older' },
    { updatedAt: 100 }, { updatedAt: undefined }, { operationId: undefined }]) {
    read.mockResolvedValueOnce(response({ ...receipt, ...extra }));
    await observe(f.host);
    expect(f.view().phase).toBe('drain');
  }
  read.mockClear();
  await Promise.all([observe(f.host), observe(f.host)]);
  await observe(f.host);
  expect(read).toHaveBeenCalledTimes(1);
  expect(f.view()).toMatchObject({ phase: 'open', generation: 4, fenced: false, revision: updated.revision,
    completedUpdate: { operation: { id: receipt.operationId } } });
  f.host.controller = { ...updated, version: old.version };
  expect(f.view().fenced).toBe(true);
  f.host.controller = updated;
  f.host.installationId = 'changed';
  expect(f.view().fenced).toBe(true);
  f.host.installationId = 'installation';
  await changeHold(f.state, 'h1', { action: 'drain', generation: 4 });
  await expect(f.authorize({ generation: 5 })).rejects.toMatchObject({ status: 409 });
  await observe(f.host);
  expect(f.view().phase).toBe('drain');
});

it.each(['disconnect', 'replace', 'revoke', 'fence'])('discards a delayed success after %s', async event => {
  const f = await pending();
  const observe = createUpdateObserver(f.state, async host => {
    if (event === 'disconnect') host.ready = false;
    if (event === 'replace') host.generation++;
    if (event === 'revoke') await changeHold(f.state, host.id, { action: 'revoke_update', generation: 3 });
    if (event === 'fence') await changeHold(f.state, host.id, { action: 'fence', generation: 3, localDrainConfirmed: true });
    return response(receipt);
  });
  await observe(f.host);
  expect(f.view().phase).toBe(event === 'fence' ? 'fenced' : 'drain');
});

it('cannot assign an update that started before the approval to the new authorization', async () => {
  const f = setup();
  const route = createControllerRoutes({ brokerState: f.state, access: f.access, rpc: f.rpc, successionAction: {} as never,
    options: { controllerReleases: { latest: async () => { await f.authorize(); return release; } } } });
  await expect(f.call(route, 'POST', '/v1/remote/hosts/h1/controller-update',
    { version: release.version, operationId: receipt.operationId })).rejects.toMatchObject({ status: 409 });
  expect(f.calls).toEqual([]);
  expect(f.view().approval?.operation).toBeUndefined();
});

it('keeps a pending approval intact against ordinary maintenance writes until explicitly withdrawn', async () => {
  const f = await pending();
  const before = f.view();
  for (const action of ['resume_updated', 'cancel']) {
    await expect(changeHold(f.state, 'h1', { action, generation: 3, acceptInterruption: true, targetRevision: updated.revision }))
      .rejects.toMatchObject({ status: 409 });
    expect(f.view()).toEqual(before);
  }
  await changeHold(f.state, 'h1', { action: 'revoke_update', generation: 3 });
  await expect(changeHold(f.state, 'h1', { action: 'resume_updated', generation: 3, acceptInterruption: true, targetRevision: updated.revision }))
    .rejects.toMatchObject({ status: 409 });
  expect(f.view().phase).toBe('drain');
});

it('retains the completed installation and version pin after cancelling subsequent maintenance', async () => {
  const f = await pending();
  await createUpdateObserver(f.state, async () => response(receipt))(f.host);
  await changeHold(f.state, 'h1', { action: 'drain', generation: 4 });
  await changeHold(f.state, 'h1', { action: 'cancel', generation: 5 });
  expect(f.view()).toMatchObject({ phase: 'open', generation: 6, fenced: false, completedUpdate: { operation: { id: receipt.operationId } } });
  f.host.controller = { ...updated, version: old.version };
  expect(f.view().fenced).toBe(true);
});
