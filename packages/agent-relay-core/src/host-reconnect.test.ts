import { describe, expect, it } from 'vitest';
import { createAccess } from './access.js';
import { chooseHost } from './host-choice.js';
import { createHostPlaces } from './host-places.js';
import { isReconnecting, RECONNECT_GRACE_MS } from './host-reconnect.js';
import { peerStatus } from './peer-status.js';
import { hostSessionFixture } from './test-utils/fake-host-link.js';

const ack = (nonce: string) => ({ uplinkVersion: 2, type: 'heartbeat_ack', nonce });
const GRACE = 30_000;

describe('a Host that just lost its connection', () => {
  it('is reconnecting for the grace, then offline, and never online while it waits', async () => {
    const run = hostSessionFixture({ reconnectGraceMs: GRACE });
    const socket = await run.connect();
    socket.finishClose({ code: 1006 });
    expect(run.views.visibleHosts()[0]).toMatchObject({ online: false, reconnecting: true });
    run.clock.advance(GRACE - 1);
    expect(run.views.visibleHosts()[0]).toMatchObject({ online: false, reconnecting: true });
    run.clock.advance(1);
    const listed = run.views.visibleHosts()[0]!;
    expect(listed.online).toBe(false);
    expect(listed).not.toHaveProperty('reconnecting');
  });

  it('shows no offline when it registers again within the grace', async () => {
    const run = hostSessionFixture({ reconnectGraceMs: GRACE });
    const first = await run.connect();
    first.finishClose({ code: 1006 });
    run.clock.advance(GRACE - 10);
    await run.connect();
    expect(run.views.visibleHosts()[0]).toMatchObject({ online: true });
    expect(run.views.visibleHosts()[0]).not.toHaveProperty('reconnecting');
    expect(run.views.sessionStates('x')[0]).toMatchObject({ online: true });
    expect(run.views.sessionStates('x')[0]).not.toHaveProperty('reconnecting');
  });

  it('reports the session states of a reconnecting Host as reconnecting', async () => {
    const run = hostSessionFixture({ reconnectGraceMs: GRACE });
    const socket = await run.connect({ grants: { statesRequested: 1 } });
    socket.finishClose({ code: 1006 });
    expect(run.views.sessionStates('owner')[0]).toMatchObject({ online: false, reconnectingMs: GRACE });
    run.clock.advance(1_000);
    expect(run.views.sessionStates('owner')[0]).toMatchObject({ reconnectingMs: GRACE - 1_000 });
    run.clock.advance(GRACE);
    expect(run.views.sessionStates('owner')[0]).not.toHaveProperty('reconnectingMs');
  });

  it.each([['its access was revoked', 1008], ['its credential was refused', 1008]])('gets no grace when %s', async (_name, code) => {
    const run = hostSessionFixture({ reconnectGraceMs: GRACE });
    const socket = await run.connect();
    socket.finishClose({ code });
    expect(run.views.visibleHosts()[0]).not.toHaveProperty('reconnecting');
  });

  it('is not reconnecting once its Controller said it was uninstalled', () => {
    expect(isReconnecting({ ready: false, uninstalledAt: 5, reconnectUntil: 100 }, 10)).toBe(false);
    expect(isReconnecting({ ready: false, reconnectUntil: 100 }, 10)).toBe(true);
    expect(isReconnecting({ ready: true, reconnectUntil: 100 }, 10)).toBe(false);
    expect(RECONNECT_GRACE_MS).toBe(30_000);
  });

  it('makes a request wait for it, and sends the request once it registers', async () => {
    const run = hostSessionFixture({ reconnectGraceMs: GRACE, reconnectWaitMs: 5_000 });
    const first = await run.connect();
    const host = run.host()!;
    first.finishClose({ code: 1006 });
    const answer = run.session.rpc(host, 'GET', '/remote/catalog');
    run.clock.advance(2_000);
    const second = await run.connect();
    const request = second.of('rpc_request')[0]!;
    await second.receive({ uplinkVersion: 2, type: 'rpc_response', requestId: request.requestId, status: 200, body: '{"ok":true}' });
    await expect(answer).resolves.toMatchObject({ status: 200 });
  });

  it('answers host_reconnecting, not host_offline, when it does not return within the bounded wait', async () => {
    const run = hostSessionFixture({ reconnectGraceMs: GRACE, reconnectWaitMs: 5_000 });
    (await run.connect()).finishClose({ code: 1006 });
    const answer = run.session.rpc(run.host()!, 'GET', '/remote/catalog');
    const outcome = expect(answer).rejects.toMatchObject({ status: 503, code: 'host_reconnecting' });
    run.clock.advance(5_000);
    await outcome;
  });

  it('answers host_offline at once for a request after the grace', async () => {
    const run = hostSessionFixture({ reconnectGraceMs: GRACE });
    (await run.connect()).finishClose({ code: 1006 });
    run.clock.advance(GRACE);
    await expect(run.session.rpc(run.host()!, 'GET', '/remote/catalog')).rejects.toMatchObject({ code: 'host_offline' });
  });

  it('is refused by requireHost as reconnecting, then as offline', async () => {
    const run = hostSessionFixture({ reconnectGraceMs: GRACE });
    (await run.connect()).finishClose({ code: 1006 });
    const access = createAccess({ state: run.state, ownerSubject: undefined, now: () => run.clock.time });
    const id = run.host()!.id;
    expect(() => access.requireHost(id)).toThrow(expect.objectContaining({ code: 'host_reconnecting' }));
    run.clock.advance(GRACE);
    expect(() => access.requireHost(id)).toThrow(expect.objectContaining({ code: 'host_offline' }));
  });
});

describe('what picks a Host and what reads a bot', () => {
  const place = (id: string, extra: object) => ({ id, name: id, online: true, providers: ['claude'], ...extra });
  it('never picks a reconnecting Host and says it is reconnecting when it is the only match', () => {
    const places = [place('home', { online: false, reconnecting: true as const }), place('office', {})];
    expect(chooseHost(places, {}).place.id).toBe('office');
    expect(() => chooseHost([places[0]!], {})).toThrow(/reconnecting.*try again in a moment/i);
  });
  it('lists a reconnecting Host as not online with the reconnecting mark', async () => {
    const run = hostSessionFixture({ reconnectGraceMs: GRACE });
    (await run.connect({ grants: { tasksRequested: ['codex'] } })).finishClose({ code: 1006 });
    const host = run.host()!; host.tasks = 1;
    const places = createHostPlaces({ hosts: () => [host], now: () => run.clock.time, rpc: (async () => ({ status: 200, body: '{}' })) as never });
    expect(await places.list()).toEqual([expect.objectContaining({ online: false, reconnecting: true })]);
    await expect(places.assertFolder(host.id, 'codex', '/x')).rejects.toThrow(/reconnecting/);
  });
  it('is briefly unavailable to a bot reading its peer, not offline', () => {
    const facts = { now: 100, hostOnline: false, hostReconnecting: true, offlineSince: 90, paused: false, waitingOnPerson: false, activity: 'idle' as const, queued: 0 };
    expect(peerStatus(facts)).toMatchObject({ state: 'reconnecting', forMs: 10 });
    expect(peerStatus({ ...facts, hostReconnecting: false })).toMatchObject({ state: 'offline' });
  });
});

describe('the heartbeat of a loaded Host', () => {
  const beat = { intervalMs: 30, timeoutMs: 10, missedBeats: 1 };
  it('tolerates one unanswered beat and closes at the second', async () => {
    const run = hostSessionFixture({ heartbeat: beat });
    const socket = await run.connect();
    run.clock.advance(30); // first beat
    run.clock.advance(10); // its deadline: one missed
    expect(socket.closes).toEqual([]);
    run.clock.advance(20); // second beat
    run.clock.advance(10); // its deadline: two missed
    expect(socket.closes.at(-1)).toMatchObject({ code: 1012, reason: 'Host heartbeat timed out' });
  });
  it('clears the count when a beat is answered', async () => {
    const run = hostSessionFixture({ heartbeat: beat });
    const socket = await run.connect();
    run.clock.advance(30); run.clock.advance(10);
    run.clock.advance(20);
    await socket.receive(ack(socket.of('heartbeat').at(-1)!.nonce));
    run.clock.advance(10);
    run.clock.advance(20); run.clock.advance(10);
    expect(socket.closes).toEqual([]);
  });
  it('declares a silent Host dead within two intervals and a timeout of its last answer, at the real settings', async () => {
    const run = hostSessionFixture({ heartbeat: { intervalMs: 30_000, timeoutMs: 15_000, missedBeats: 1 } });
    const socket = await run.connect();
    run.clock.advance(74_999);
    expect(socket.closes).toEqual([]);
    run.clock.advance(1);
    expect(socket.closes.at(-1)?.code).toBe(1012);
  });
});
