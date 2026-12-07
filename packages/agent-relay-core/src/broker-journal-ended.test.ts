import { afterEach, expect, it } from 'vitest';

import type { SavedTeam } from './team-delivery.js';
import { HOST_ID, PUBLIC_ID, sleep, startRelay } from './test-utils/journal-session-fixture.js';

/**
 * An ended sub-session opens read-only from the Relay's journal: its attach is answered from the journal without the Controller, a page
 * showing it never makes the Relay attach it, and a session without a journal head cannot be opened read-only. Real Relay sockets with a
 * scripted Controller.
 */
const started: Array<{ dispose(): Promise<void> }> = [];
afterEach(async () => { for (const relay of started.splice(0)) await relay.dispose(); });
const member = (id: string, role: 'leader' | 'requester', nativeSessionId: string) => ({ id, hostId: HOST_ID, providerId: 'codex', nativeSessionId, role, name: id, responsibility: '',
  creation: 'ready' as const, activity: 'idle' as const, summary: '', updatedAt: 1 });
const endedSubSession = (state: 'ended' | 'idle'): SavedTeam => ({ id: 'sub', operationId: 'sub', revision: 1, source: { hostId: HOST_ID, providerId: 'codex', nativeSessionId: 'chief', title: 'Chief' },
  title: 'Native process lifecycle', status: 'active', createdAt: 1, updatedAt: 1, members: [member('worker', 'leader', 'native-session'), member('chief', 'requester', 'chief')], messages: [],
  task: { title: 'Native process lifecycle', brief: 'Do it.', state, createdAt: 1, updatedAt: 1 } } as unknown as SavedTeam);
async function relay(teams: SavedTeam[] = []) {
  const value = await startRelay({ broker: { preparingAfterMs: 20 }, state: base => ({ ...base, teams }) });
  started.push(value);
  return value;
}
type Relay = Awaited<ReturnType<typeof relay>>;
const head = { op: 'head', head: { snapshot: { id: 'native-session', providerId: 'codex', createdAt: '2026-11-15T00:00:00.000Z', updatedAt: '2026-11-15T00:00:01.000Z', status: 'idle', activeTurn: null,
  capabilities: { history: true, sendMessage: true, steer: true, cancel: true, readResource: true, interactions: { question: true, planApproval: true, toolApproval: true } }, pendingInteractions: [],
  runtimeInfo: { providerId: 'codex', sessionId: 'native-session', status: 'idle' } }, observedAt: 5 } };
const attach = (r: Relay, body: Record<string, unknown>) => r.broker.handleRequest(new Request(`https://relay.example/v1/remote/hosts/${HOST_ID}/attach`, { method: 'POST',
  headers: { 'content-type': 'application/json', origin: 'https://relay.example' }, body: JSON.stringify({ providerId: 'codex', nativeSessionId: 'native-session', ...body }) }), {});

it('answers a read-only attach from the journal and never asks the Controller, and the page reads the journal', async () => {
  const r = await relay();
  const controller = await r.connectController({ shown: true });
  await controller.open(); await controller.publish([head]);
  const answer = (await attach(r, { readOnly: true }))!;
  expect(answer.status).toBe(200);
  expect(await answer.json()).toEqual({ agentId: PUBLIC_ID, nativeSessionId: 'native-session' });
  expect(controller.attaches).toEqual([]);
});

it('refuses a read-only attach of a session without a journal head, so the page can say it cannot be opened, and asks the Controller nothing', async () => {
  const r = await relay();
  const controller = await r.connectController({ shown: true });
  const answer = (await attach(r, { readOnly: true }))!;
  expect(answer.status).toBe(404);
  expect(await answer.json()).toMatchObject({ code: 'session_history_unavailable' });
  expect((await attach(r, { readOnly: true, takeOver: 'x' }))!.status).toBe(400);
  expect(controller.attaches).toEqual([]);
});

it('never attaches an ended sub-session\'s session: not for a plain attach, nor for a page that shows it', async () => {
  const r = await relay([endedSubSession('ended')]);
  const controller = await r.connectController({ shown: true });
  await controller.open(); await controller.publish([head]);
  expect((await attach(r, {}))!.status).toBe(200);
  const page = await r.openBrowser();
  page.send({ type: 'negotiate' });
  await page.take(message => message.type === 'agent_snapshot', 'the first journal page');
  await controller.inbox.take(message => message.type === 'journal_shown' && message.sessionKeys.length === 1, 'the page shows it');
  await sleep(50);
  expect(controller.attaches).toEqual([]);
});

it('attaches a sub-session that has not ended as before', async () => {
  const r = await relay([endedSubSession('idle')]);
  const controller = await r.connectController({ shown: true });
  await controller.open(); await controller.publish([head]);
  expect((await attach(r, {}))!.status).toBe(200);
  expect(controller.attaches.length).toBeGreaterThan(0);
});
