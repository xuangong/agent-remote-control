import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAgentRemoteRelay } from '../relay.js';
import { createRemoteHostUplinkClient, type RemoteHostUplinkDiagnostic, type UplinkSocket, type UplinkSocketInit } from './remote-host-uplink-client.js';
import { heartbeatSilenceMs, lateTimer, registrationTimeoutFor } from './uplink-patience.js';

class FakeSocket extends EventEmitter implements UplinkSocket {
  terminated = false;
  constructor(readonly init: UplinkSocketInit) { super(); }
  send(_json: string, callback: (error?: Error) => void) { callback(); }
  terminate() { this.terminated = true; queueMicrotask(() => this.emit('close', 1006, '')); }
  open() { this.emit('open'); }
  say(message: object) { this.emit('message', { toString: () => JSON.stringify(message) }, false); }
}

const HEARTBEAT = { intervalMs: 30_000, timeoutMs: 15_000 };
let sockets: FakeSocket[], events: RemoteHostUplinkDiagnostic[];
const clients: Array<{ close(): Promise<void> }> = [];

function start(options: { registrationTimeoutMs?: number } = {}) {
  const relay = createAgentRemoteRelay({ providers: [] });
  const client = createRemoteHostUplinkClient({ relay, installationId: 'machine', name: 'Machine', remoteKey: 'key', url: 'ws://relay.test/ws/remote-host',
    resolveSession: () => undefined, control: async () => ({ status: 404, body: '{}' }), reconnectBaseDelayMs: 1000, reconnectMaxDelayMs: 1000,
    connect: (_endpoint, init) => { const socket = new FakeSocket(init); sockets.push(socket); return socket; },
    onDiagnostic: event => { events.push(event); }, ...options });
  clients.push(client); return client;
}
const register = (socket: FakeSocket) => { socket.open(); socket.say({ uplinkVersion: 2, type: 'registered', hostId: 'host', heartbeat: HEARTBEAT }); };
const dropsBy = (reason: string) => events.filter(event => event.event === 'disconnected' && event.reason === reason);

beforeEach(() => { vi.useFakeTimers(); sockets = []; events = []; vi.spyOn(Math, 'random').mockReturnValue(1); });
afterEach(async () => { for (const client of clients.splice(0)) await client.close(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe('the registration allowance', () => {
  it('is 15 s, doubles for each consecutive failed connection, stops at 60 s, and starts over once a connection registered', async () => {
    expect([0, 1, 2, 3, 9].map(failures => registrationTimeoutFor(15_000, failures))).toEqual([15_000, 30_000, 60_000, 60_000, 60_000]);
    start();
    await vi.advanceTimersByTimeAsync(0);
    const seen = [sockets[0]!.init.handshakeTimeout];
    for (let attempt = 0; attempt < 3; attempt++) {
      sockets.at(-1)!.open();                      // handshake done, registration never answered
      await vi.advanceTimersByTimeAsync(seen.at(-1)!);
      await vi.advanceTimersByTimeAsync(5000);      // reconnect delay, at most five base delays
      seen.push(sockets.at(-1)!.init.handshakeTimeout);
    }
    expect(seen).toEqual([15_000, 30_000, 60_000, 60_000]);
    expect(dropsBy('registration_timeout')).toHaveLength(3);
    register(sockets.at(-1)!);
    sockets.at(-1)!.emit('close', 1006, '');
    await vi.advanceTimersByTimeAsync(5000);
    expect(sockets.at(-1)!.init.handshakeTimeout).toBe(15_000);
  });

  it('does not end a registration that takes 14 s, and ends one that takes 15 s', async () => {
    start();
    await vi.advanceTimersByTimeAsync(0);
    sockets[0]!.open();
    await vi.advanceTimersByTimeAsync(14_999);
    expect(sockets[0]!.terminated).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(sockets[0]!.terminated).toBe(true);
  });
});

describe('the silence of the Relay', () => {
  it('tolerates one missed heartbeat: the deadline is two intervals and a timeout', async () => {
    expect(heartbeatSilenceMs(HEARTBEAT)).toBe(75_000);
    start();
    await vi.advanceTimersByTimeAsync(0);
    register(sockets[0]!);
    await vi.advanceTimersByTimeAsync(74_999);
    expect(sockets[0]!.terminated).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(sockets[0]!.terminated).toBe(true);
    expect(dropsBy('heartbeat_timeout')[0]).toMatchObject({ heartbeatTimeoutMs: 75_000 });
  });

  it('is restarted by each heartbeat, so a healthy Relay is never dropped', async () => {
    start();
    await vi.advanceTimersByTimeAsync(0);
    register(sockets[0]!);
    for (let beat = 0; beat < 5; beat++) { await vi.advanceTimersByTimeAsync(30_000); sockets[0]!.say({ uplinkVersion: 2, type: 'heartbeat', nonce: `n${beat}` }); }
    expect(sockets[0]!.terminated).toBe(false);
  });

  it('gives one more acknowledgement timeout when the deadline timer came late because this process was stalled, and then ends it', async () => {
    start();
    await vi.advanceTimersByTimeAsync(0);
    register(sockets[0]!);
    vi.setSystemTime(Date.now() + 40_000); // the event loop did not run for 40 s
    await vi.advanceTimersByTimeAsync(75_000);
    expect(sockets[0]!.terminated).toBe(false);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(sockets[0]!.terminated).toBe(true);
    expect(lateTimer(0, 2_001)).toBe(true);
    expect(lateTimer(0, 2_000)).toBe(false);
  });

  it('forgives a stall once per silence, and a heartbeat that arrives in the extra time keeps the connection', async () => {
    start();
    await vi.advanceTimersByTimeAsync(0);
    register(sockets[0]!);
    vi.setSystemTime(Date.now() + 40_000);
    await vi.advanceTimersByTimeAsync(75_000);
    sockets[0]!.say({ uplinkVersion: 2, type: 'heartbeat', nonce: 'late' });
    await vi.advanceTimersByTimeAsync(74_000);
    expect(sockets[0]!.terminated).toBe(false);
  });
});

describe('what a drop reports', () => {
  it('says how long the connection had been registered and what registration allowance the next connection has', async () => {
    start();
    await vi.advanceTimersByTimeAsync(0);
    register(sockets[0]!);
    await vi.advanceTimersByTimeAsync(12_000);
    sockets[0]!.emit('close', 1006, '');
    expect(events.find(event => event.event === 'disconnected')).toMatchObject({ connectionId: 1, registered: true, connectionMs: 12_000 });
  });
});

describe('reconnecting while the Relay stays down', () => {
  /** Registers, then the Relay goes away and refuses every new connection; returns the delay of each retry and checks none goes early. */
  async function retriesWhileDown(random: number, count: number): Promise<number[]> {
    vi.spyOn(Math, 'random').mockReturnValue(random);
    start({ reconnectBaseDelayMs: 1_000, reconnectMaxDelayMs: 30_000 });
    await vi.advanceTimersByTimeAsync(0);
    register(sockets[0]!);
    sockets[0]!.emit('close', 1006, '');
    const delays: number[] = [];
    for (let retry = 0; retry < count; retry++) {
      const delay = events.filter(event => event.event === 'reconnect_scheduled').at(-1)!.retryDelayMs!;
      delays.push(delay);
      const opened = sockets.length;
      if (delay > 0) { await vi.advanceTimersByTimeAsync(delay - 1); expect(sockets).toHaveLength(opened); }
      await vi.advanceTimersByTimeAsync(1);
      expect(sockets).toHaveLength(opened + 1);
      sockets.at(-1)!.emit('close', 1006, '');
    }
    return delays;
  }
  it('tries once within 5 s of the drop, then backs off: each later retry waits between half and all of 1 s doubled per attempt, up to 30 s', async () => {
    expect(await retriesWhileDown(1, 8)).toEqual([5_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000, 30_000]);
  });
  it('spreads the retries: the least the jitter gives is half of each bound, and the first retry may go at once', async () => {
    expect(await retriesWhileDown(0, 8)).toEqual([0, 1_000, 2_000, 4_000, 8_000, 15_000, 15_000, 15_000]);
  });
});
