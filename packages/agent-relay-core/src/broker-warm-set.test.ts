import { afterEach, expect, it } from 'vitest';

import { HOST_ID, SESSION_KEY, PUBLIC_ID, sleep, startRelay } from './test-utils/journal-session-fixture.js';

/**
 * The keep-warm set over the uplink: a Controller that asked (`journalWarm=1`) gets its ranked members and the owner's limit with every shown set; one that did not gets neither;
 * the owner changes the limit per Host and the Controller is told at once.
 */
const started: Array<{ dispose(): Promise<void> }> = [];
afterEach(async () => { for (const relay of started.splice(0)) await relay.dispose(); });
async function relay() { const value = await startRelay(); started.push(value); return value; }
type Relay = Awaited<ReturnType<typeof relay>>;
const warmRoute = (r: Relay, method: string, body?: unknown) => r.broker.handleRequest(
  new Request(`https://relay.example/v1/remote/hosts/${HOST_ID}/warm`, { method, headers: { 'content-type': 'application/json', origin: 'https://relay.example' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), {});

it('sends the default limit with an empty set at registration, then the shown session as its first member', async () => {
  const r = await relay();
  const controller = await r.connectController({ shown: true, warm: true });
  expect(await controller.inbox.take(message => message.type === 'journal_shown', 'the set at registration')).toMatchObject({ sessionKeys: [], warm: { members: [], limit: 8 } });
  await controller.open();
  await controller.publish([{ op: 'head', head: { snapshot: { id: 'native-session', providerId: 'codex', createdAt: '2026-11-15T00:00:00.000Z', updatedAt: '2026-11-15T00:00:01.000Z', status: 'idle', activeTurn: null,
    capabilities: { history: true, sendMessage: true, steer: true, cancel: true, readResource: true, interactions: { question: true, planApproval: true, toolApproval: true } }, pendingInteractions: [],
    runtimeInfo: { providerId: 'codex', sessionId: 'native-session', status: 'idle' } }, observedAt: 5 } }]);
  const page = await r.openBrowser();
  page.send({ type: 'negotiate' });
  const shown = await controller.inbox.take(message => message.type === 'journal_shown' && message.sessionKeys.length === 1, 'the page showing the session');
  expect(shown.warm).toEqual({ members: [{ sessionKey: SESSION_KEY, agentId: PUBLIC_ID }], limit: 8 });
});

it('sends nothing of the warm set to a Controller that did not ask for it', async () => {
  const r = await relay();
  const controller = await r.connectController({ shown: true });
  const shown = await controller.inbox.take(message => message.type === 'journal_shown', 'the set at registration');
  expect(shown).not.toHaveProperty('warm');
});

it('lets the owner read and set the limit per Host, tells the Controller at once, and refuses a value out of range', async () => {
  const r = await relay();
  const controller = await r.connectController({ shown: true, warm: true });
  await controller.inbox.take(message => message.type === 'journal_shown', 'the set at registration');
  expect(await (await warmRoute(r, 'GET'))!.json()).toEqual({ limit: 8, default: 8, max: 64, residentCap: null });
  expect((await warmRoute(r, 'PUT', { limit: 0 }))!.status).toBe(200);
  expect(await controller.inbox.take(message => message.type === 'journal_shown' && message.warm?.limit === 0, 'warming turned off')).toMatchObject({ warm: { members: [], limit: 0 } });
  expect(await (await warmRoute(r, 'GET'))!.json()).toMatchObject({ limit: 0 });
  for (const bad of [{ limit: -1 }, { limit: 65 }, { limit: 1.5 }, { limit: 'x' }, { limit: 3, extra: 1 }]) expect((await warmRoute(r, 'PUT', bad))!.status).toBe(400);
});

it('lets the owner set the Host\'s resident cap next to the limit, tells a Controller that takes it at once, and clears it with null', async () => {
  const r = await relay();
  const controller = await r.connectController({ shown: true, warm: true, residentBudget: true });
  await controller.inbox.take(message => message.type === 'journal_shown', 'the set at registration');
  const saved = await warmRoute(r, 'PUT', { residentCap: 3 });
  expect([saved!.status, await saved!.json()]).toEqual([200, { limit: 8, residentCap: 3 }]);
  expect(await controller.inbox.take(message => message.type === 'journal_shown' && message.warm?.residentCap === 3, 'the cap')).toMatchObject({ warm: { limit: 8, residentCap: 3 } });
  expect(await (await warmRoute(r, 'GET'))!.json()).toMatchObject({ limit: 8, residentCap: 3 });
  expect((await warmRoute(r, 'PUT', { residentCap: null }))!.status).toBe(200);
  expect(await (await warmRoute(r, 'GET'))!.json()).toMatchObject({ residentCap: null });
  for (const bad of [{ residentCap: 0 }, { residentCap: 65 }, { residentCap: 2.5 }, { residentCap: 'x' }, {}]) expect((await warmRoute(r, 'PUT', bad))!.status).toBe(400);
});

it('never sends the resident cap to a Controller that did not ask for it', async () => {
  const r = await relay();
  const controller = await r.connectController({ shown: true, warm: true });
  await controller.inbox.take(message => message.type === 'journal_shown', 'the set at registration');
  expect((await warmRoute(r, 'PUT', { residentCap: 3, limit: 4 }))!.status).toBe(200);
  const shown = await controller.inbox.take(message => message.type === 'journal_shown' && message.warm?.limit === 4, 'the new limit');
  expect(shown.warm).not.toHaveProperty('residentCap');
});

it('sends an unchanged set once: a repeated trigger changes nothing on the wire', async () => {
  const r = await relay();
  const controller = await r.connectController({ shown: true, warm: true });
  await controller.inbox.take(message => message.type === 'journal_shown', 'the set at registration');
  await warmRoute(r, 'PUT', { limit: 8 });
  await sleep(20);
  expect(controller.inbox.all.filter(message => message.type === 'journal_shown')).toHaveLength(1);
});
