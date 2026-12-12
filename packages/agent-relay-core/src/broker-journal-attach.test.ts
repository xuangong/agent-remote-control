import { afterEach, expect, it } from 'vitest';

import { HOST_ID, PUBLIC_ID, sleep, startRelay, until } from './test-utils/journal-session-fixture.js';

/**
 * Opening a session the Relay reads from its journal does not wait for the Controller. The page gets its agent id at once, opens its stream, reads the first journal page, and is told
 * the Controller is preparing the session while its runtime starts. A Host that is away, or whose resume is held, changes none of that. A session with no journal head is the exception:
 * it cannot be read without the Host, so its attach waits for the Host and fails when the Host is away.
 */
const started: Array<{ dispose(): Promise<void> }> = [];
afterEach(async () => { for (const relay of started.splice(0)) await relay.dispose(); });
async function relay() { const value = await startRelay({ broker: { preparingAfterMs: 20 } }); started.push(value); return value; }
type Relay = Awaited<ReturnType<typeof relay>>;
type Controller = Awaited<ReturnType<Relay['connectController']>>;

const head = { op: 'head', head: { snapshot: { id: 'native-session', providerId: 'codex', createdAt: '2026-11-15T00:00:00.000Z', updatedAt: '2026-11-15T00:00:01.000Z', status: 'idle', activeTurn: null,
  capabilities: { history: true, sendMessage: true, steer: true, cancel: true, readResource: true, interactions: { question: true, planApproval: true, toolApproval: true } }, pendingInteractions: [],
  runtimeInfo: { providerId: 'codex', sessionId: 'native-session', status: 'idle' } }, observedAt: 5 } };
const attach = (r: Relay) => r.broker.handleRequest(new Request(`https://relay.example/v1/remote/hosts/${HOST_ID}/attach`, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://relay.example' },
  body: JSON.stringify({ providerId: 'codex', nativeSessionId: 'native-session' }) }), {});
async function served(r: Relay, behavior: Parameters<Relay['connectController']>[0] = {}): Promise<Controller> {
  const controller = await r.connectController({ shown: true, ...behavior });
  await controller.open();
  await controller.publish([head]);
  return controller;
}
const answerAttach = (controller: Controller) => controller.send({ type: 'rpc_response', requestId: controller.attaches[0]!.requestId, status: 200, body: JSON.stringify({ agentId: PUBLIC_ID, nativeSessionId: 'native-session' }) });

it('answers the attach of a journal-served session while the Controller holds its resume, and the page reads the first journal page at once', async () => {
  const r = await relay();
  const controller = await served(r, { holdAttach: true });
  const began = Date.now();
  const answer = (await attach(r))!;
  expect(answer.status).toBe(200);
  expect(await answer.json()).toEqual({ agentId: PUBLIC_ID, nativeSessionId: 'native-session' });
  expect(Date.now() - began).toBeLessThan(500);
  const page = await r.openBrowser();
  page.send({ type: 'negotiate' });
  expect((await page.take(message => message.type === 'agent_snapshot', 'the first journal page')).payload).toBeDefined();
  expect(controller.attaches.length).toBeGreaterThan(0);
});

it('tells the page the Controller is preparing while the resume is held and says no more when it is ready', async () => {
  const r = await relay();
  const controller = await served(r, { holdAttach: true });
  await attach(r);
  await sleep(60);
  const page = await r.openBrowser();
  page.send({ type: 'negotiate', preparing: true });
  expect((await page.take(message => message.type === 'session_control', 'the control state')).payload).toMatchObject({ preparing: true, access: 'read_only' });
  answerAttach(controller);
  const ready = await page.take(message => message.type === 'session_control' && message.payload.preparing === undefined, 'the control state once ready');
  expect(ready.payload).not.toHaveProperty('preparing');
  expect(ready.payload).not.toHaveProperty('nativeRefusal');
});

it('answers the attach of a journal-served session while its Host is away, and the page reads its journal', async () => {
  const r = await relay();
  const controller = await served(r);
  controller.disconnect();
  await sleep(20);
  const answer = (await attach(r))!;
  expect(answer.status).toBe(200);
  const page = await r.openBrowser();
  page.send({ type: 'negotiate' });
  await page.take(message => message.type === 'agent_snapshot', 'the first journal page');
});

it('tells the page why the CLI refused the Controller, through the stream and not through the attach', async () => {
  const r = await relay();
  await served(r, { attach: { status: 409, body: { code: 'session_in_use', error: 'thread already has an active writer', reason: 'writer_elsewhere', retryAfterMs: 5000 } } });
  expect((await attach(r))!.status).toBe(200);
  const page = await r.openBrowser();
  page.send({ type: 'negotiate' });
  const state = await page.take(message => message.type === 'session_control' && message.payload.nativeRefusal !== undefined, 'the refusal');
  expect(state.payload).toMatchObject({ nativeRefusal: { reason: 'writer_elsewhere' }, access: 'read_only' });
});

it('answers the attach of a journal-served session without waiting for the Controller at all, even one that refuses at once', async () => {
  const r = await relay();
  const nativeOwner = { kind: 'native_cli', generation: '11111111-1111-4111-8111-111111111111' };
  await served(r, { attach: { status: 409, body: { code: 'native_session_owned', nativeOwner } } });
  const answer = (await attach(r))!;
  expect(answer.status).toBe(200);
  expect(await answer.json()).toEqual({ agentId: PUBLIC_ID, nativeSessionId: 'native-session' });
});

it('tells a page that opens a session a terminal holds about the terminal without a send, when the attach in the background found it', async () => {
  const r = await relay();
  const nativeOwner = { kind: 'native_cli', generation: '11111111-1111-4111-8111-111111111111' };
  const controller = await served(r, { attach: { status: 409, body: { code: 'native_session_owned', nativeOwner } } });
  await attach(r);
  await until(() => controller.attaches.length > 0 ? true : undefined, 'the attach in the background');
  await sleep(20);
  const page = await r.openBrowser();
  page.send({ type: 'negotiate' });
  expect(await page.take(message => message.type === 'session_control' && message.payload.nativeOwner !== undefined, 'the owner')).toMatchObject({ payload: { access: 'read_only', available: false, nativeOwner } });
  expect(controller.streams).toHaveLength(0);
});

it('tells a page already open on the session about the terminal an attach finds later', async () => {
  const r = await relay();
  const nativeOwner = { kind: 'native_cli', generation: '11111111-1111-4111-8111-111111111111' };
  const controller = await served(r, { holdAttach: true });
  await attach(r);
  const page = await r.openBrowser();
  page.send({ type: 'negotiate' });
  await page.take(message => message.type === 'session_control', 'the control state');
  controller.send({ type: 'rpc_response', requestId: controller.attaches[0]!.requestId, status: 409, body: JSON.stringify({ code: 'native_session_owned', nativeOwner }) });
  expect(await page.take(message => message.type === 'session_control' && message.payload.nativeOwner !== undefined, 'the owner')).toMatchObject({ payload: { access: 'read_only', available: false, nativeOwner } });
});

it('tells a page that opens a session its Host no longer has, and the next attach takes the Host\'s own refusal', async () => {
  const r = await relay();
  const controller = await served(r, { attach: { status: 404, body: { code: 'native_session_unavailable', error: 'The native runtime could not find this session.' } } });
  expect((await attach(r))!.status).toBe(200);
  await until(() => controller.attaches.length > 0 ? true : undefined, 'the attach in the background');
  await sleep(20);
  const page = await r.openBrowser();
  page.send({ type: 'negotiate' });
  expect(await page.take(message => message.type === 'protocol_error', 'the missing session')).toMatchObject({ payload: { code: 'native_session_unavailable', recoverable: false } });
  const again = (await attach(r))!;
  expect(again.status).toBe(404);
  expect(await again.json()).toMatchObject({ code: 'native_session_unavailable' });
});

it('does not answer for a session without a journal head: it waits for the Host and fails while the Host is away', async () => {
  const r = await relay();
  const controller = await r.connectController({ shown: true });
  controller.disconnect();
  await sleep(20);
  const answer = (await attach(r))!;
  expect(answer.status).toBeGreaterThanOrEqual(400);
});

it('tells a page that opens a session the Controller has not attached yet that it is preparing, with no attach request of the page: the shown session is attached by the Relay', async () => {
  const r = await relay();
  const controller = await served(r, { holdAttach: true });
  controller.disconnect();
  await sleep(20);
  const again = await r.connectController({ shown: true, holdAttach: true });
  await again.inbox.take(message => message.type === 'journal_shown', 'the set at registration');
  const page = await r.openBrowser();
  page.send({ type: 'negotiate', preparing: true });
  await again.inbox.take(message => message.type === 'rpc_request' && message.path === '/remote/attach', 'the Relay attaches the shown session');
  expect((await page.take(message => message.type === 'session_control' && message.payload.preparing === true, 'preparing')).payload).toMatchObject({ preparing: true });
  answerAttach(again);
  await page.take(message => message.type === 'session_control' && message.payload.preparing === undefined, 'ready');
});

it('keeps the page connected while the Controller prepares: the page can take control and send, and the send is delivered when the runtime is ready', async () => {
  const r = await relay();
  const controller = await served(r, { holdAttach: true });
  await attach(r);
  await sleep(60);
  const page = await r.openBrowser();
  const token = await page.controlled({ preparing: true });
  expect(page.pair.native.readyState).toBe(1);
  page.send({ type: 'send_message', controlToken: token, payload: { requestId: 'm1', operationId: '11111111-1111-4111-8111-111111111111', agentId: PUBLIC_ID, text: 'hello' } });
  await sleep(100);
  expect(page.pair.native.readyState).toBe(1);
  answerAttach(controller);
  await controller.inbox.take(message => message.type === 'stream_open', 'the Controller stream opens once the runtime is ready');
});

it('does not tell a page that did not ask: an older page decodes session control strictly and would drop the stream', async () => {
  const r = await relay();
  await served(r, { holdAttach: true });
  await attach(r);
  await sleep(60);
  const page = await r.openBrowser();
  page.send({ type: 'negotiate' });
  const state = await page.take(message => message.type === 'session_control', 'the control state');
  expect(state.payload).not.toHaveProperty('preparing');
});

/** A Relay that knows no binding of the session, as it is when a Controller published a journal and no page ever opened it. */
async function unbound() {
  const value = await startRelay({ broker: { preparingAfterMs: 20 }, state: saved => ({ ...saved, bindings: [] }) });
  started.push(value);
  return value;
}

it('binds a session it has no binding for, whose journal has a head, and answers its attach at once, while the Controller holds the attach', async () => {
  const r = await unbound();
  const controller = await served(r, { holdAttach: true });
  const began = Date.now();
  const answer = (await attach(r))!;
  expect(answer.status).toBe(200);
  const body = await answer.json() as { agentId: string; nativeSessionId: string };
  expect(body.nativeSessionId).toBe('native-session');
  expect(body.agentId).toMatch(/\S/);
  expect(Date.now() - began).toBeLessThan(500);
  const again = await (await attach(r))!.json();
  expect(again).toEqual(body);
  const page = await r.openBrowser({}, body.agentId);
  page.send({ type: 'negotiate', itemKeys: true });
  expect((await page.take(message => message.type === 'agent_snapshot', 'the first journal page')).payload.id).toBe(body.agentId);
  await controller.inbox.take(message => message.type === 'rpc_request' && message.path === '/remote/attach', 'the background attach');
});

it('binds a session it has no binding for from its journal alone while the Host is away', async () => {
  const r = await unbound();
  const controller = await served(r);
  controller.disconnect();
  await sleep(20);
  const answer = (await attach(r))!;
  expect(answer.status).toBe(200);
  const body = await answer.json() as { agentId: string };
  const page = await r.openBrowser({}, body.agentId);
  page.send({ type: 'negotiate' });
  expect((await page.take(message => message.type === 'agent_snapshot', 'the first journal page')).payload.id).toBe(body.agentId);
});

it('leaves a session it has no binding for and no journal head to the ordinary attach, which fails while the Host is away', async () => {
  const r = await unbound();
  const controller = await r.connectController({ shown: true });
  controller.disconnect();
  await sleep(20);
  expect((await attach(r))!.status).toBeGreaterThanOrEqual(400);
});
