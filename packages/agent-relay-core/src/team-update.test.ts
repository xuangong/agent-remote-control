import { createHash } from 'node:crypto';
import { OWNER_KEY_REQUIRED, RESTORE_DELIVERY_HOLD } from '@orchardworks/agent-remote-protocol';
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

it.each(['idle', 'waiting', 'unknown'] as const)('checks the restored inbox at the maintenance fence (%s)', async condition => {
  const { state, host } = routeFixture();
  host.controller = old;
  const session = { hostId: host.id, providerId: 'codex', nativeSessionId: 'worker' };
  const delivery = { id: 'original', from: 'bot', to: 'bot', text: 'Work', createdAt: 1 };
  state.teams = [{
    id: 'team', operationId: 'inbox', revision: 1, source: { ...session, title: 'Work' },
    title: 'Worker', status: 'active', createdAt: 1, updatedAt: 1,
    members: [{ ...session, id: 'bot', name: 'Worker', role: 'requester', responsibility: '',
      creation: 'ready', activity: 'idle', summary: '', updatedAt: 1 }],
    inbox: { botId: `b_${'0'.repeat(32)}`, ...(condition === 'waiting' ? { waiting: true as const } : {}) },
    messages: [condition === 'unknown' ? { ...delivery, status: 'unknown' }
      : { ...delivery, status: 'canceled', error: RESTORE_DELIVERY_HOLD }],
  }];
  const drained = await changeHold(state, host.id, { action: 'drain', generation: 0 });
  expect(drained).toMatchObject({ phase: 'drain', generation: 1, seats: [{
    memberId: 'bot', held: true, activity: 'idle', waiting: condition === 'waiting',
    unresolved: condition === 'unknown' ? [delivery.id] : [],
  }] });
  const fence = changeHold(state, host.id, { action: 'fence', generation: drained.generation, localDrainConfirmed: true });
  if (condition === 'idle') {
    await expect(fence).resolves.toMatchObject({ phase: 'fenced', generation: 2, fenced: true });
  } else {
    await expect(fence).rejects.toMatchObject({ status: 409, code: 'maintenance_conflict' });
    expect(inventory(state, host.id)).toMatchObject({ phase: 'drain', generation: 1, fenced: false });
  }
  expect(state.teams[0]!.messages).toMatchObject([{ id: delivery.id, status: condition === 'unknown' ? 'unknown' : 'canceled' }]);
});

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

function pinned() {
  const f = setup();
  f.state.teamHolds = [{ hostId: f.host.id, generation: 2, phase: 'open', revision: old.revision }];
  return f;
}

it('carries an open pin forward across a restart only for the dispatched owner update', async () => {
  const f = pinned();
  await f.bind();
  expect(f.view().fenced).toBe(false);
  expect(validTeamHolds(f.state.teamHolds)).toBe(true);
  const restarted = pinned();
  restarted.state.teamHolds = structuredClone(f.state.snapshot().teamHolds!);
  restarted.host.controller = updated;
  const read = vi.fn(async () => response(receipt));
  const observe = createUpdateObserver(restarted.state, read);
  read.mockResolvedValueOnce(response({ ...receipt, operationId: 'wrong-id' }));
  await observe(restarted.host);
  expect(restarted.view().fenced).toBe(true);
  await observe(restarted.host);
  expect(restarted.view()).toMatchObject({ generation: 4, phase: 'open', fenced: false, revision: updated.revision });
  expect(validTeamHolds(restarted.state.teamHolds)).toBe(true);
  restarted.host.controller = old;
  expect(restarted.view().fenced).toBe(true);
});

it('never advances a pin through a new maintenance window or an installation conflict', async () => {
  const f = pinned();
  f.state.teamRegistration = () => 'conflict';
  await expect(f.bind()).rejects.toMatchObject({ status: 409 });
  f.state.teamRegistration = () => 'selected';
  await f.bind();
  await changeHold(f.state, f.host.id, { action: 'drain', generation: f.view().generation });
  f.host.controller = updated;
  await createUpdateObserver(f.state, async () => response(receipt))(f.host);
  expect(f.view()).toMatchObject({ phase: 'drain', fenced: true, revision: old.revision });
});

const recovery = { generation: 2, sourceRevision: old.revision, targetRevision: release.revision, version: release.version,
  installation: approval.installation, operationId: receipt.operationId, updatedAt: receipt.updatedAt, acceptInterruption: true };
function recoveryFixture() {
  const f = pinned();
  f.host.controller = updated;
  f.answerWith(() => response(receipt));
  const route = createControllerRoutes({ brokerState: f.state, access: f.access, rpc: f.rpc, successionAction: {} as never,
    options: { controllerReleases: { latest: async () => release } } });
  return { ...f, recover: (extra = {}, subject = 'owner') => f.call(route, 'POST',
    '/v1/remote/hosts/h1/controller-update/reconcile-team', { ...recovery, ...extra }, subject) };
}

it('repairs an interrupted legacy upgrade once with owner approval and independent live evidence', async () => {
  const f = recoveryFixture();
  await expect(f.recover({}, 'guest')).rejects.toMatchObject({ status: 403 });
  for (const extra of [{ generation: 1 }, { sourceRevision: updated.revision }, { installation: 'a'.repeat(64) },
    { acceptInterruption: false }, { operationId: 'wrong-id' }, { updatedAt: 99 }, { targetRevision: old.revision }]) {
    await expect(f.recover(extra)).rejects.toMatchObject({ status: 409 });
  }
  expect(f.view().fenced).toBe(true);
  expect(await f.recover()).toMatchObject({ status: 200, body: { revision: release.revision, generation: 3 } });
  expect(f.view().fenced).toBe(false);
  await expect(f.recover()).rejects.toMatchObject({ status: 409 });
  expect(f.calls.every(call => call.method === 'GET')).toBe(true);
});

it('rejects failed receipts and registration changes during legacy recovery', async () => {
  const f = recoveryFixture();
  f.answerWith(() => response({ ...receipt, phase: 'failed' }));
  await expect(f.recover()).rejects.toMatchObject({ status: 409 });
  f.answerWith(() => { f.host.generation++; return response(receipt); });
  await expect(f.recover()).rejects.toMatchObject({ status: 409 });
  expect(f.view().fenced).toBe(true);
});

it('keeps retry identity and permits revocation only for the pending operation on the original build', async () => {
  const f = pinned();
  await f.bind();
  await f.bind();
  const revoke = { generation: 3, action: 'revoke_update', operationId: receipt.operationId };
  await expect(changeHold(f.state, 'h1', { ...revoke, operationId: 'wrong-id' })).rejects.toMatchObject({ status: 409 });
  f.host.controller = updated;
  await expect(changeHold(f.state, 'h1', revoke)).rejects.toMatchObject({ status: 409 });
  f.host.controller = old;
  await changeHold(f.state, 'h1', revoke);
  expect(f.view()).toMatchObject({ phase: 'open', generation: 4, revision: old.revision, fenced: false });
  expect(f.view().pendingUpdate).toBeUndefined();
  await bindUpdate(f.state, f.host, release, 'next-attempt', () => 102);
  f.host.controller = updated;
  await createUpdateObserver(f.state, async () => response(receipt))(f.host);
  expect(f.view().fenced).toBe(true);
});

const request = { version: release.version, operationId: receipt.operationId };
const refusal = { ...request, code: 'owner_key_required', dispatched: false, error: OWNER_KEY_REQUIRED };
function update(f: ReturnType<typeof setup>, operationId = request.operationId) {
  const route = createControllerRoutes({ brokerState: f.state, access: f.access, rpc: f.rpc, successionAction: {} as never,
    options: { controllerReleases: { latest: async () => release } } });
  return f.call(route, 'POST', '/v1/remote/hosts/h1/controller-update', { ...request, operationId });
}

it.each(['pinned', 'initial'])('settles a direct refusal once, keeping the %s protection', async mode => {
  const f = mode === 'pinned' ? pinned() : setup();
  if (mode === 'initial') await f.authorize();
  f.answerWith(() => ({ status: 409, body: JSON.stringify(refusal) }));
  expect(await update(f)).toEqual({ status: 409, body: refusal });
  expect(f.view()).toMatchObject({ generation: 4, refusedUpdate: { operation: { id: receipt.operationId }, code: refusal.code },
    ...(mode === 'pinned' ? { phase: 'open', revision: old.revision } : { phase: 'drain' }) });
  expect(f.view().pendingUpdate ?? f.view().approval).toBeUndefined();
  expect(validTeamHolds(f.state.snapshot().teamHolds)).toBe(true);
  await expect(update(f)).rejects.toMatchObject({ status: 409 });
  expect(f.calls).toHaveLength(1);
  if (mode === 'pinned') {
    f.answerWith(() => ({ status: 202, body: '{}' }));
    await update(f, 'fresh-operation');
    expect(f.view().pendingUpdate?.operation.id).toBe('fresh-operation');
  }
});

it.each(['legacy', 'wrong id', 'wrong version', 'conflict', 'reconnected', 'changed hold', 'lost reply'])(
  'keeps an uncertain update bound without another dispatch (%s)', async reason => {
    const f = pinned();
    f.answerWith(() => {
      if (reason === 'lost reply') throw Error('timeout');
      if (reason === 'reconnected') f.host.generation++;
      if (reason === 'changed hold') f.state.teamHolds = structuredClone(f.state.teamHolds);
      if (reason === 'conflict') f.state.teamRegistration = () => 'conflict';
      const body = reason === 'legacy' ? { error: refusal.error } : reason === 'wrong id' ? { ...refusal, operationId: 'different' }
        : reason === 'wrong version' ? { ...refusal, version: old.version } : refusal;
      return { status: 409, body: JSON.stringify(body) };
    });
    if (reason === 'lost reply') await expect(update(f)).rejects.toThrow('timeout');
    else await update(f);
    expect(f.view().pendingUpdate?.operation.id).toBe(receipt.operationId);
    expect(f.view().refusedUpdate).toBeUndefined();
    await expect(update(f)).rejects.toMatchObject({ status: 409 });
    expect(f.calls).toHaveLength(1);
  });
