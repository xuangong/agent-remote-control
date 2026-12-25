import { expect, it } from 'vitest';
import { deviceMessage, type DeviceOperation } from '@orchardworks/agent-remote-protocol';
import { event, send } from './test-utils/relay-harness.js';
import { world } from './test-utils/relay-world.js';

const base = '/auth/trusted-devices';
const action = { providerId: 'codex', path: null, revision: 'test' };
const release = { protocolVersion: '1.8.0', version: '0.4.1', revision: 'a'.repeat(40), sha256: 'b'.repeat(64),
  asset: 'orchardworks-agent-remote-controller-0.4.1.tgz', nodeMajor: 22, platforms: ['darwin-arm64', 'win32-x64', 'linux-x64'] };
const update = { version: release.version, revision: release.revision, sha256: release.sha256, operationId: 'update-123' };
async function setup(scope?: 'controller-update' | 'provider-executable', platform = 'darwin') {
  const w = await world({ releases: { release } });
  const alice = await w.signIn('alice');
  const bob = await w.signIn('bob');
  const cookie = alice.cookie + '; ' + alice.browserCookie;
  const other = bob.cookie + '; ' + bob.browserCookie;
  async function pair(installationId: string) {
    const { key } = await (await w.json(alice.basePath + 'v1/remote/pairings', cookie, {})).json();
    const socket = await w.upgrade('/ws/remote-host?trustedDevice=1' + (scope ? '&persistentTrust=1' : ''), { authorization: 'Bearer ' + key });
    const issued = event(socket, 'message');
    send(socket, { type: 'register', installationId, name: installationId, credentialRotation: true,
      controller: { version: '0.4.0', platform, arch: platform === 'darwin' ? 'arm64' : 'x64', nodeMajor: 22, remoteUpdate: true, revision: 'c'.repeat(40) },
      providerManagement: true, providerExecutables: true, providers: [{ providerId: 'codex', displayName: 'Codex' }] });
    const device = (await issued).credential;
    const registered = event(socket, 'message');
    send(socket, { type: 'credential_saved' });
    const hostId = (await registered).hostId;
    return { socket, hostId, device, installationId };
  }
  const { socket, hostId, device } = await pair(platform);
  const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
  const publicKey = Buffer.from(await crypto.subtle.exportKey('raw', keys.publicKey)).toString('base64');
  const input = { hostId, installationId: platform, action: 'enroll', publicKey, ...(scope ? { version: 'arc-device-v2', scope } : {}) };
  const list = async () => (await w.json(base, cookie)).json();
  const challenge = (id?: string) => w.json(base + '/challenge', cookie, id ? { ...input, action, id } : input);
  async function sign(op: DeviceOperation) {
    const bytes = new TextEncoder().encode(deviceMessage(op));
    const signature = Buffer.from(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, bytes)).toString('base64');
    return { nonce: op.nonce, signature };
  }
  const finish = (proof: object) => w.json(base + '/finish', cookie, proof);
  const redeem = (body: string) => w.request(base + '/redeem', { method: 'POST', headers: { authorization: 'Bearer ' + device, 'content-type': 'application/json' }, body });
  async function enroll(approve = true) {
    const op = await (await challenge()).json();
    const next = event(socket, 'message');
    const pending = finish(await sign(op));
    const rpc = await next;
    expect(rpc.path).toBe('/remote/trusted-device');
    expect((await redeem(rpc.body)).status).toBe(200);
    expect((await redeem(rpc.body)).status).toBe(403);
    send(socket, { type: 'rpc_response', requestId: rpc.requestId, status: approve ? 200 : 403, body: JSON.stringify({ approved: approve }) });
    const result = await pending;
    expect(result.status).toBe(approve ? 200 : 403);
    if (approve) {
      const confirmation = await result.json();
      expect((await list()).grants).toEqual([]);
      expect((await w.json(base + '/activate', other, confirmation)).status).toBe(403);
      expect((await w.json(base + '/activate', cookie, confirmation)).status).toBe(200);
      expect((await w.json(base + '/activate', cookie, confirmation)).status).toBe(403);
    }
    return op.grant.id;
  }
  return { w, socket, cookie, other, input, challenge, sign, finish, redeem, list, enroll, pair, basePath: alice.basePath };
}

it('refuses other accounts, other installations, stale and altered proofs, and canceled enrollment', async () => {
  const { w, cookie, other, input, challenge, sign, finish, list, enroll } = await setup();
  expect((await w.json(base + '/challenge', other, input)).status).toBe(403);
  expect((await w.json(base + '/challenge', cookie, { ...input, installationId: 'linux' })).status).toBe(403);
  const op = await (await challenge()).json();
  expect((await finish(await sign({ ...op, action }))).status).toBe(403);
  await enroll(false);
  expect((await list()).grants).toEqual([]);
  const stale = await sign(await (await challenge()).json());
  await w.advance(91000);
  expect((await finish(stale)).status).toBe(403);
});

it('keeps grants across Relay restart and scopes revocation to the account', async () => {
  const { w, cookie, other, enroll, list, challenge } = await setup();
  const id = await enroll();
  expect((await challenge()).status).toBe(403);
  await w.restart();
  expect((await list()).grants).toMatchObject([{ id, current: true }]);
  expect((await w.json(base + '/revoke', other, { id })).status).toBe(403);
  expect((await w.json(base + '/revoke', cookie, { id })).status).toBe(200);
  await w.restart();
  expect((await list()).grants).toEqual([]);
});

it('rejects a previously signed selection if trust was revoked before Controller redemption', async () => {
  const { w, socket, cookie, enroll, challenge, sign, finish, redeem } = await setup();
  const id = await enroll();
  const proof = await sign(await (await challenge(id)).json());
  const next = event(socket, 'message');
  const response = finish(proof);
  const rpc = await next;
  expect((await w.json(base + '/revoke', cookie, { id })).status).toBe(200);
  expect((await redeem(rpc.body)).status).toBe(403);
  send(socket, { type: 'rpc_response', requestId: rpc.requestId, status: 403, body: '{}' });
  expect((await response).status).toBe(403);
  expect((await challenge(id)).status).toBe(403);
});

it('keeps authorization unavailable to a shared account and drops the grant when its Host is revoked', async () => {
  const { w, cookie, other, input, enroll, list } = await setup();
  const id = await enroll();
  const share = await w.control({ operation: 'share', subject: 'alice', hostId: input.hostId, targetSubject: 'bob', targetLabel: 'Bob', sessionLimit: 1 })();
  expect(share.status).toBe(200);
  expect(await (await w.json(base, other)).json()).toMatchObject({ grants: [], targets: [] });
  expect((await w.json(base + '/challenge', other, { ...input, action, id })).status).toBe(403);
  const { basePath } = await (await w.json('/auth/status', cookie)).json();
  expect((await w.json(basePath + 'v1/remote/hosts/' + input.hostId + '/revoke', cookie, {})).status).toBe(200);
  expect((await list()).grants).toEqual([]);
});

it('requires a live authority even during outage grace and does not promote other sessions of one browser', async () => {
  const { w, socket, cookie, enroll, challenge, sign, finish, redeem } = await setup();
  const id = await enroll();
  const signedIn = await w.signIn('alice', cookie.split('; ')[1]);
  const second = signedIn.cookie + '; ' + signedIn.browserCookie;
  expect((await (await w.json(base, second)).json()).grants).toMatchObject([{ id, current: false }]);
  const proof = await sign(await (await challenge(id)).json());
  expect((await w.json(base + '/finish', second, proof)).status).toBe(403);
  const next = event(socket, 'message');
  const response = finish(proof);
  const rpc = await next;
  w.authority.answer(503);
  expect((await redeem(rpc.body)).status).toBe(403);
  send(socket, { type: 'rpc_response', requestId: rpc.requestId, status: 403, body: '{}' });
  expect((await response).status).toBe(403);
});

it('persists a scoped grant across logout and restart, requires the same browser, and forgets it on account change', async () => {
  const { w, cookie, input, enroll } = await setup('provider-executable');
  const id = await enroll();
  expect((await w.json(base + '/challenge', cookie, { ...input, id, action: update })).status).toBe(403);
  expect((await w.json('/auth/logout', cookie, {})).status).toBe(200);
  expect((await w.json(base, cookie)).status).toBe(401);
  await w.restart();
  const another = await w.signIn('alice');
  expect((await (await w.json(base, another.cookie + '; ' + another.browserCookie)).json()).grants).toMatchObject([{ id, current: false }]);
  const browser = cookie.split('; ')[1]!;
  const again = await w.signIn('alice', browser);
  const read = async () => (await (await w.json(base, again.cookie + '; ' + browser)).json()).grants;
  expect(await read()).toMatchObject([{ id, current: true }]);
  await w.signIn('bob', browser);
  expect((await w.json(base, again.cookie + '; ' + browser)).status).toBe(403);
  const back = await w.signIn('alice', browser);
  expect((await (await w.json(base, back.cookie + '; ' + browser)).json()).grants).toEqual([]);
});

const updateCases = ['darwin', 'linux', 'win32'].flatMap(platform =>
  ['revoked', 'active'].map(state => ({ platform, state })));
it.each(updateCases)('checks $platform ownership and revalidates the $state update grant after staging', async ({ platform, state }) => {
  const { w, socket, cookie, other, input, enroll, sign, finish, redeem, list } = await setup('controller-update', platform);
  expect((await w.json(base + '/challenge', other, input)).status).toBe(403);
  await enroll(false);
  expect((await list()).grants).toEqual([]);
  const id = await enroll();
  const start = (value: object) => w.json(base + '/challenge', cookie, { ...input, id, action: value });
  expect((await start(action)).status).toBe(403);
  expect((await w.json(base + '/challenge', cookie, { ...input, id, action: update, installationId: 'other' })).status).toBe(403);
  expect((await finish(await sign(await (await start({ ...update, sha256: 'd'.repeat(64) })).json()))).status).toBe(409);
  const proof = await sign(await (await start(update)).json());
  const next = event(socket, 'message');
  const result = finish(proof);
  const rpc = await next;
  const { continuation } = await (await redeem(rpc.body)).json();
  expect(continuation).toBeTruthy();
  expect((await redeem(rpc.body)).status).toBe(403);
  send(socket, { type: 'rpc_response', requestId: rpc.requestId, status: 202, body: '{}' });
  expect((await result).status).toBe(202);
  expect((await finish(proof)).status).toBe(403);
  if (state === 'revoked') expect((await w.json(base + '/revoke', cookie, { id })).status).toBe(200);
  const activation = JSON.stringify({ ticket: continuation, activation: true });
  expect((await redeem(activation)).status).toBe(state === 'revoked' ? 403 : 200);
  expect((await redeem(activation)).status).toBe(403);
});

it.each(['linux', 'win32'])('copying a draft to a new %s installation never transfers or restores update trust', async platform => {
  const { w, socket, input, enroll, cookie, list, pair, basePath } = await setup('controller-update', platform);
  const id = await enroll();
  const target = await pair(platform + '-second');
  const session = { providerId: 'codex', nativeSessionId: 'shared-thread' };
  for (const [endpoint, hostId] of [[socket, input.hostId], [target.socket, target.hostId]] as const) {
    const next = event(endpoint, 'message');
    const response = w.json(basePath + 'v1/remote/hosts/' + hostId + '/attach', cookie, session);
    const frame = await next;
    expect(frame.path).toBe('/remote/attach');
    send(endpoint, { type: 'rpc_response', requestId: frame.requestId, status: 200,
      body: JSON.stringify({ agentId: frame.sessionId, nativeSessionId: session.nativeSessionId }) });
    expect((await response).status).toBe(200);
  }
  const path = basePath + 'v1/session-drafts';
  const source = await (await w.json(path, cookie, { ...session, hostId: input.hostId, text: 'unsent' })).json();
  const copy = () => w.json(path + '/copy', cookie, {
    ...session, sourceHostId: input.hostId, targetHostId: target.hostId, sourceRevision: source.revision,
  });
  const requestUpdate = (host: { hostId: string; installationId: string }) => w.json(base + '/challenge', cookie,
    { ...input, id, action: update, hostId: host.hostId, installationId: host.installationId });

  const before = (await list()).grants;
  expect(before).toHaveLength(1);
  expect(await (await copy()).json()).toEqual({ status: 'copied' });
  expect((await list()).grants).toEqual(before);
  expect((await requestUpdate(target)).status).toBe(403);
  expect((await requestUpdate(input)).status).toBe(200);

  expect((await w.json(base + '/revoke', cookie, { id })).status).toBe(200);
  expect(await (await copy()).json()).toEqual({ status: 'already_present' });
  expect((await list()).grants).toEqual([]);
  expect((await requestUpdate(input)).status).toBe(403);
  expect((await requestUpdate(target)).status).toBe(403);
});

it.each(['revoke', 'revoke-all'])('does not restore a persistent grant after explicit session %s', async operation => {
  const { w, cookie, enroll } = await setup('controller-update');
  await enroll();
  const { sessions } = await (await w.json('/auth/sessions', cookie)).json();
  const input = operation === 'revoke' ? { id: sessions[0].id } : {};
  expect((await w.json('/auth/sessions/' + operation, cookie, input)).status).toBe(200);
  const browser = cookie.split('; ')[1]!;
  const back = await w.signIn('alice', browser);
  expect((await (await w.json(base, back.cookie + '; ' + browser)).json()).grants).toEqual([]);
});

it('rejects a different signing key after the same browser signs back in', async () => {
  const { w, cookie, input, enroll } = await setup('controller-update');
  const id = await enroll();
  const browser = cookie.split('; ')[1]!;
  const back = await w.signIn('alice', browser);
  const login = back.cookie + '; ' + browser;
  const op = await (await w.json(base + '/challenge', login, { ...input, id, action: update })).json();
  const wrongKey = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
  const signature = Buffer.from(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' },
    wrongKey.privateKey, new TextEncoder().encode(deviceMessage(op)))).toString('base64');
  expect((await w.json(base + '/finish', login, { nonce: op.nonce, signature })).status).toBe(403);
});
