import { expect, it } from 'vitest';
import { fixture, send } from './test-utils/relay-harness.js';

// A Relay restart cuts every Host at once and all of them reconnect (item 128). A Host that registers again with what it registered
// before changes nothing the Relay keeps, so its reconnect writes nothing.
it('a Host that reconnects unchanged after a Relay restart or a dropped socket commits nothing', async () => {
  const commits: number[] = [];
  const f = await fixture({ configure: { onStateCommit: metrics => { commits.push(metrics.durationMs); } } });
  const alice = await f.login('alice');
  const pairing = await (await f.json(alice.basePath + 'v1/remote/pairings', alice.cookie, {})).json() as { key: string };
  const first = await f.host(pairing.key);
  await new Promise(resolve => setImmediate(resolve));

  await f.restart();
  const before = commits.length;
  const again = await f.host(first.key);
  await new Promise(resolve => setImmediate(resolve));
  expect(again.hostId).toBe(first.hostId);
  expect(commits.length - before).toBe(0);

  // The same Host on a new socket while the Relay keeps running: the old socket is replaced, and nothing is written either.
  const replaced = commits.length;
  const third = await f.host(first.key);
  await new Promise(resolve => setImmediate(resolve));
  expect(third.hostId).toBe(first.hostId);
  expect(commits.length - replaced).toBe(0);
  // The Host is the account's one Host and online.
  expect(await (await f.json(alice.basePath + 'v1/remote/hosts', alice.cookie)).json()).toMatchObject({ hosts: [{ id: first.hostId, online: true }] });
  // A registration that changes what the Relay keeps (another provider) is written, and survives a restart.
  const changed = commits.length;
  await f.host(first.key, false, undefined, false, false, 'claude');
  await new Promise(resolve => setImmediate(resolve));
  expect(commits.length - changed).toBeGreaterThan(0);
  await f.restart();
  expect(await (await f.json(alice.basePath + 'v1/remote/hosts', alice.cookie)).json()).toMatchObject({ hosts: [{ id: first.hostId, providers: [{ providerId: 'claude' }] }] });
});

it('a Controller with Teams and tasks that reconnects unchanged, reads its bots and polls, commits nothing', async () => {
  const commits: number[] = [];
  const f = await fixture({ configure: { onStateCommit: metrics => { commits.push(metrics.durationMs); } } });
  const alice = await f.login('alice');
  const pairing = await (await f.json(alice.basePath + 'v1/remote/pairings', alice.cookie, {})).json() as { key: string };
  let key = pairing.key;
  const connect = async () => {
    const socket = await f.upgrade('/ws/remote-host?team=1&teamSuccession=1&tasks=1&coordinatorProvider=codex', { authorization: `Bearer ${key}` });
    const frames: any[] = [];
    socket.addEventListener('message', event => {
      const frame = JSON.parse(String(event.data)); frames.push(frame);
      if (frame.type === 'heartbeat') send(socket, { type: 'heartbeat_ack', nonce: frame.nonce });
      if (frame.type === 'credential_issued') { key = frame.credential; send(socket, { type: 'credential_saved' }); }
    });
    send(socket, { type: 'register', credentialRotation: true, installationId: 'harness-host', name: 'Harness Host', providers: [{ providerId: 'codex', displayName: 'codex' }] });
    await f.poll(() => frames.some(frame => frame.type === 'registered')).toBe(true);
    const team = async (call: Record<string, unknown>) => {
      const requestId = `r${frames.length}-${call.action}`;
      send(socket, { type: 'team_request', requestId, call });
      await f.poll(() => frames.some(frame => frame.type === 'team_response' && frame.requestId === requestId)).toBe(true);
      return frames.find(frame => frame.type === 'team_response' && frame.requestId === requestId);
    };
    expect((await team({ action: 'bot_enablement' })).status).toBe(200);
    expect((await team({ action: 'poll' })).status).toBe(200);
    await new Promise(resolve => setImmediate(resolve));
  };
  await connect();
  await f.restart();
  const before = commits.length;
  await connect();
  expect(commits.length - before).toBe(0);
});
