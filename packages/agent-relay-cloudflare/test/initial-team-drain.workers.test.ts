import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { initialDrainBinding } from '../scripts/initial-team-drain.mjs';
import { event, fixture, send } from './fixture.js';

const hash = (...values: string[]) => createHash('sha256').update(JSON.stringify(values)).digest('hex');
const installation = 'legacy-controller';
const source = { version: '0.3.63', revision: 'a'.repeat(40), platform: 'linux', arch: 'x64', nodeMajor: 24, remoteUpdate: true };
const target = { ...source, revision: 'b'.repeat(40), version: '0.3.64' };

test('first Worker activation persists drain before concurrent uplinks and keeps the release pin after restart', async () => {
  const recovery = process.env.ARC_TEAM_RECOVERY_WORKER;
  const alternate = recovery ? readFileSync(recovery, 'utf8') : undefined;
  const seed = process.env.ARC_TEAM_LEGACY_WORKER;
  const f = await fixture({ completeCodec: true, seedScript: seed ? readFileSync(seed, 'utf8') : undefined });
  const owner = await f.login('owner');
  const account = owner.basePath + 'v1/remote/';
  async function register(id: string) {
    const pairing = await (await f.json(account + 'pairings', owner.cookie, {})).json() as { key: string };
    return f.host(pairing.key, false, source, false, false, 'codex', id, true);
  }
  const legacy = await register(installation);
  const independent = await register('independent');
  const hostId = legacy.hostId;
  const records = await (await f.inspect('codec/snapshot')).json() as any;
  const broker = records.tenants[0].broker;
  expect(broker.teamHolds).toBeUndefined();
  const members = ['leader', 'worker'].map(id => ({ id, hostId, providerId: 'codex', nativeSessionId: id,
    role: 'requester', name: id, responsibility: '', creation: 'ready', activity: 'idle', summary: '', updatedAt: 1 }));
  const message = { id: 'queued', from: 'leader', to: 'worker', text: 'fixture', status: 'queued', createdAt: 1 };
  const resolvedTarget = { controllerId: installation, providerId: 'codex', nativeSessionId: 'worker' };
  broker.teams = [{ id: 'team', operationId: 'create', revision: 1, title: 'Team', status: 'active', members,
    source: { hostId, providerId: 'codex', nativeSessionId: 'source', title: 'Source' }, createdAt: 1, updatedAt: 1,
    link: { assistants: ['leader', 'worker'], recent: [] }, messages: [message, { ...message, id: 'prior', status: 'dispatching', resolvedTarget }] }];
  expect((await f.inspect('codec/seed', { method: 'POST', body: JSON.stringify(records) })).status).toBe(200);
  const selection = initialDrainBinding({ count: 1, writers: [{ host: hash(hostId), installation: hash(installation) }] });
  const route = account + 'teams/maintenance/';
  const maintenance = async (id = hostId) => (await f.json(route + id, owner.cookie)).json();
  const change = async (input: object) => f.json(route + hostId, owner.cookie, input);
  const connect = (key: string, identity = source) => f.host(key, false, identity, false, false, 'codex', installation, 'tasks');

  await f.restartWithWorker(selection);
  const [joined, initial, other] = await Promise.all([connect(legacy.key), maintenance(), maintenance(independent.hostId),
    f.host(independent.key, false, source, false, false, 'codex', 'independent', 'tasks')]);
  expect(initial).toMatchObject({ phase: 'drain', generation: 1 });
  expect(other).toMatchObject({ phase: 'open', generation: 0 });
  let n = 0;
  async function request(connection: typeof legacy, call: object) {
    const reply = event(connection.socket, 'message');
    send(connection.socket, { type: 'team_request', requestId: String(++n), call });
    return reply;
  }
  const claim = { action: 'claim', teamId: 'team', memberId: 'worker', messageId: 'queued' };
  expect(await request(joined, claim)).toMatchObject({ type: 'team_response', status: 409, body: expect.stringContaining('maintenance') });
  const fence = { action: 'fence', generation: 1, localDrainConfirmed: true };
  expect((await change(fence)).status).toBe(409);
  expect(await request(joined, { ...claim, action: 'settle', messageId: 'prior', resolvedTarget,
    outcome: 'accepted', acceptance: 'handled' })).toMatchObject({ status: 200 });
  await f.restartWithWorker(selection, alternate);
  expect(await maintenance()).toMatchObject({ phase: 'drain', generation: 1 });
  expect((await change(fence)).status).toBe(200);
  await f.restartWithWorker(selection);
  const stale = await connect(joined.key);
  expect(await request(stale, claim)).toMatchObject({ status: 409, body: expect.stringContaining('isolated') });
  await f.restart();
  const replacement = await connect(stale.key, target);
  expect((await change({ action: 'release', generation: 2, targetRevision: target.revision, localDrainConfirmed: true })).status).toBe(200);
  await f.restartWithWorker(selection, alternate);
  expect(await maintenance()).toMatchObject({ phase: 'open', generation: 3, revision: target.revision });
  await f.restartWithWorker(selection);
  const current = await connect(replacement.key, target);
  expect(await maintenance()).toMatchObject({ phase: 'open', generation: 3, revision: target.revision, fenced: false });
  expect(await request(current, claim)).toMatchObject({ status: 200 });
}, 30000);

test('an invalid selection keeps the actual Worker unavailable and leaks no identifiers', async () => {
  const f = await fixture({ actualEntry: true });
  await f.restartWithWorker('incomplete-selection');
  for (const path of ['/auth/status', '/health', '/v1/remote/hosts', '/v1/remote/teams/maintenance/host'])
    expect((await f.request(path)).status).toBe(503);
  expect((await f.request('/ws/remote-host', { headers: { upgrade: 'websocket' } })).status).toBe(503);
  for (const path of ['/', '/file-frame', '/assets/main.js']) expect((await f.request(path)).status).toBe(200);
  expect(f.runtimeErrors).not.toContain('incomplete-selection');
  await f.restartWithWorker();
  expect((await f.request('/auth/status')).status).toBe(401);
}, 30000);

test('registration drift isolates only matching writers and preserves registration and owner management', async () => {
  const f = await fixture({ actualEntry: true });
  const owner = await f.login('owner');
  const other = await f.login('other');
  const route = owner.basePath + 'v1/remote/';
  const register = async (id: string) => {
    const pairing = await (await f.json(route + 'pairings', owner.cookie, {})).json() as { key: string };
    return f.host(pairing.key, false, source, false, false, 'codex', id, 'tasks');
  };
  const old = await register('old');
  const unselected = await register('unselected');
  const selection = initialDrainBinding({ count: 2, writers: [
    { host: hash(old.hostId), installation: hash('replaced') },
    { host: hash('absent-host'), installation: hash('returning') },
  ] });
  await f.restartWithWorker(selection);
  const current = await f.host(old.key, false, source, false, false, 'codex', 'old', 'tasks');
  const untouched = await f.host(unselected.key, false, source, false, false, 'codex', 'unselected', 'tasks');
  const late = await register('returning');
  expect((await f.json(other.basePath + 'v1/remote/hosts', other.cookie)).status).toBe(200);
  for (const host of [current, late, untouched]) {
    const held = host !== untouched;
    const view = await f.json(route + 'teams/maintenance/' + host.hostId, owner.cookie);
    expect(view.status).toBe(200);
    expect(await view.json()).toMatchObject({ fenced: held });
    const response = event(host.socket, 'message');
    send(host.socket, { type: 'team_request', requestId: 'poll', call: { action: 'poll' } });
    expect(await response).toMatchObject(held ? { status: 409, body: expect.stringContaining('isolated') } : { status: 200 });
  }
}, 30000);

test.each(['legacy', 'tracked'])('restores an open pin after a %s upgrade over Worker HTTP and WebSocket', async mode => {
  const release = { protocolVersion: '1.8.0', version: target.version, revision: target.revision, sha256: 'c'.repeat(64),
    asset: 'orchardworks-agent-remote-controller-0.3.64.tgz', nodeMajor: 22, platforms: ['linux-x64'] };
  const f = await fixture({ actualEntry: true, controllerRelease: release });
  const owner = await f.login('owner');
  const account = owner.basePath + 'v1/remote/';
  const pair = await (await f.json(account + 'pairings', owner.cookie, {})).json() as { key: string };
  const connect = (key: string, identity = source) => f.host(key, false, identity, false, false, 'codex', installation, 'tasks');
  const first = await connect(pair.key);
  const route = account + 'teams/maintenance/' + first.hostId;
  const update = account + 'hosts/' + first.hostId + '/controller-update';
  const selection = initialDrainBinding({ count: 1, writers: [{ host: hash(first.hostId), installation: hash(installation) }] });
  await f.restartWithWorker(selection);
  const original = await connect(first.key);
  expect((await f.json(route, owner.cookie, { action: 'resume_updated', generation: 1, acceptInterruption: true,
    targetRevision: source.revision })).status).toBe(200);
  const operationId = 'confirmed-operation';
  const receipt = { phase: 'succeeded', version: target.version, operationId, updatedAt: Date.now() + 10000 };
  const answer = (host: typeof original) => host.socket.addEventListener('message', event => {
    const request = JSON.parse(String(event.data));
    if (request.type === 'rpc_request') send(host.socket, { type: 'rpc_response', requestId: request.requestId,
      status: request.method === 'POST' ? 202 : 200, body: JSON.stringify(receipt) });
  });
  if (mode === 'tracked') {
    answer(original);
    expect((await f.json(update, owner.cookie, { version: target.version, operationId })).status).toBe(202);
  }
  await f.restartWithWorker(selection);
  const replacement = await connect(original.key, target);
  answer(replacement);
  const view = async () => (await f.json(route, owner.cookie)).json();
  if (mode === 'legacy') {
    expect(await view()).toMatchObject({ phase: 'open', fenced: true });
    expect((await f.json(update + '/reconcile-team', owner.cookie, { ...receipt, generation: 2, sourceRevision: source.revision,
      installation: hash(installation), targetRevision: target.revision, acceptInterruption: true })).status).toBe(200);
  }
  await expect.poll(view, { timeout: 4000 }).toMatchObject({ phase: 'open', revision: target.revision, fenced: false });
  await f.restartWithWorker(selection);
  await connect(replacement.key, source);
  expect(await view()).toMatchObject({ phase: 'open', revision: target.revision, fenced: true });
}, 30000);
