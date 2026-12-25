import { expect, it } from 'vitest';

import { fixture as start, send, until } from './test-utils/relay-harness.js';

const ref = { hostId: 'host', providerId: 'codex', nativeSessionId: 'thread' };
const SNAPSHOT = { protocolVersion: '1.8.0', type: 'session_drafts', snapshot: true };

it('keeps drafts per account and shares them with every page that asks for them', async () => {
  const h = await start(); const alice = await h.login('alice'); const phone = await h.login('alice'); const bob = await h.login('bob');
  const desk = await h.listen(alice, 'observation=activity&drafts=1'), other = await h.listen(phone, 'observation=activity&drafts=1');
  const stranger = await h.listen(bob, 'observation=activity&drafts=1'), plain = await h.listen(alice, 'observation=activity');
  await until(() => desk.of('session_drafts')[0], 'the first snapshot');
  expect(desk.of('session_drafts')[0]).toEqual({ ...SNAPSHOT, drafts: [] });
  const save = (account: typeof alice, body: unknown) => h.json(account.basePath + 'v1/session-drafts', account.cookie, body as object);
  const saved = await (await save(alice, { ...ref, text: 'Ship the release notes' })).json() as { revision: number };
  expect(saved).toEqual({ ...ref, text: 'Ship the release notes', revision: expect.any(Number) });
  await until(() => other.of('session_drafts').at(-1)?.drafts[0]?.text === 'Ship the release notes', 'the draft on the other page');
  expect(other.of('session_drafts').at(-1).drafts).toEqual([saved]);
  // A cleared draft reaches every page too, and a page that connects later starts from it.
  const cleared = await (await save(alice, { ...ref, text: '' })).json() as { revision: number };
  expect(cleared.revision).toBeGreaterThan(saved.revision);
  await until(() => other.of('session_drafts').at(-1)?.drafts[0]?.text === '', 'the cleared draft');
  const late = await h.listen(phone, 'observation=activity&drafts=1');
  await until(() => late.of('session_drafts')[0], 'the late snapshot');
  expect(late.of('session_drafts')[0]).toEqual({ ...SNAPSHOT, drafts: [{ ...ref, text: '', revision: cleared.revision }] });
  expect(await (await h.json(alice.basePath + 'v1/session-drafts', alice.cookie)).json()).toEqual({ drafts: [{ ...ref, text: '', revision: cleared.revision }] });
  expect((await save(alice, { ...ref, text: 'x'.repeat(8193) })).status).toBe(400);
  expect(stranger.of('session_drafts')).toEqual([{ ...SNAPSHOT, drafts: [] }]);
  expect(plain.messages.some(message => message.type === 'session_drafts')).toBe(false);
});

it('keeps drafts across a restart of the Relay', async () => {
  const h = await start(); const alice = await h.login('alice');
  await h.json(alice.basePath + 'v1/session-drafts', alice.cookie, { ...ref, text: 'After the restart' });
  await h.restart();
  const again = await h.login('alice');
  const after = await h.listen(again, 'observation=activity&drafts=1');
  await until(() => after.of('session_drafts')[0], 'the snapshot after the restart');
  expect(after.of('session_drafts')[0].drafts).toEqual([{ ...ref, text: 'After the restart', revision: expect.any(Number) }]);
});

it('saves drafts on a budget of their own, leaving control requests theirs', async () => {
  const h = await start(); const alice = await h.login('alice');
  for (let index = 0; index < 70; index++) expect((await h.json(alice.basePath + 'v1/session-drafts', alice.cookie, { ...ref, text: `Draft ${index}` })).status).toBe(200);
  // Control requests still pass the limiter (this one is refused for its input, not its rate).
  expect((await h.json(alice.basePath + 'v1/session-relations/reset', alice.cookie, {})).status).not.toBe(429);
});

it('requires both attached sessions in the signed-in account and replays the copy after restart', async () => {
  const h = await start();
  const alice = await h.login('alice'), bob = await h.login('bob');
  const session = { providerId: ref.providerId, nativeSessionId: ref.nativeSessionId };
  async function pair(installationId: string) {
    const pairing = await (await h.json(alice.basePath + 'v1/remote/pairings', alice.cookie, {})).json() as { key: string };
    const { socket, hostId } = await h.host(pairing.key, false, undefined, false, false, session.providerId, installationId);
    socket.addEventListener('message', message => {
      const frame = JSON.parse(String(message.data));
      if (frame.type !== 'rpc_request') return;
      expect(frame.path).toBe('/remote/attach');
      send(socket, { type: 'rpc_response', requestId: frame.requestId, status: 200,
        body: JSON.stringify({ agentId: frame.sessionId, nativeSessionId: session.nativeSessionId }) });
    });
    return hostId;
  }
  const sourceHostId = await pair('old'), targetHostId = await pair('new');
  const attach = (id: string) => h.json(alice.basePath + 'v1/remote/hosts/' + id + '/attach', alice.cookie, session);
  expect((await attach(sourceHostId)).status).toBe(200);
  const path = alice.basePath + 'v1/session-drafts';
  const source = await (await h.json(path, alice.cookie, { ...session, hostId: sourceHostId, text: 'Unsent' })).json() as { revision: number };
  const copy = { sourceHostId, targetHostId, ...session, sourceRevision: source.revision };
  const route = path + '/copy';
  expect((await h.json(route, alice.cookie, copy)).status).toBe(403);
  expect((await attach(targetHostId)).status).toBe(200);
  expect((await h.json(route, bob.cookie, copy)).status).toBe(403);
  expect((await h.json(bob.basePath + 'v1/session-drafts/copy', bob.cookie, copy)).status).toBe(403);
  expect((await h.json(route, alice.cookie, { ...copy, text: 'Injected' })).status).toBe(400);
  const channel = await h.listen(alice, 'observation=activity&drafts=1');
  expect(await (await h.json(route, alice.cookie, copy)).json()).toEqual({ status: 'copied' });
  await until(() => channel.of('session_drafts').some(frame => frame.drafts.some((draft: typeof ref) => draft.hostId === targetHostId)), 'the copied draft');
  await h.restart();
  const again = await h.login('alice');
  expect(await (await h.json(route, again.cookie, copy)).json()).toEqual({ status: 'already_present' });
  expect(await (await h.json(path, again.cookie)).json()).toEqual({ drafts: [source, { ...session, hostId: targetHostId, text: 'Unsent', revision: expect.any(Number) }] });
  expect(await (await h.json(again.basePath + 'v1/outbox', again.cookie)).json()).toEqual({ entries: [] });
});
