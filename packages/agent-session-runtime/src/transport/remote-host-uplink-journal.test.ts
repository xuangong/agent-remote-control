import { setTimeout as delay } from 'node:timers/promises';
import type { JournalRelayMessage } from '@orchardworks/agent-remote-protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';

import { createAgentRemoteRelay } from '../relay.js';
import { createRemoteHostUplinkClient } from './remote-host-uplink-client.js';

const closeables: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of closeables.splice(0).reverse()) await close(); });

async function until(check: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 400; attempt++) { if (check()) return; await delay(5); }
  throw new Error('Timed out.');
}

async function connect(options: { acknowledge: boolean; journal: boolean; acknowledgeStart?: boolean; shown?: boolean; warm?: boolean; actions?: boolean; residentBudget?: boolean }) {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise<void>(resolve => server.once('listening', resolve));
  closeables.push(() => new Promise<void>(resolve => { for (const socket of server.clients) socket.terminate(); server.close(() => resolve()); }));
  let asked: string | null = null;
  let askedShown: string | null = null;
  let askedWarm: string | null = null;
  let askedActions: string | null = null;
  let askedBudget: string | null = null;
  let askedStart: string | null = null;
  let relaySocket: WebSocket | undefined;
  let connections = 0;
  const received: Array<Record<string, unknown>> = [];
  server.on('connection', (socket, request) => {
    connections += 1;
    asked = new URL(request.url!, 'http://relay').searchParams.get('journal');
    askedShown = new URL(request.url!, 'http://relay').searchParams.get('journalShown');
    askedWarm = new URL(request.url!, 'http://relay').searchParams.get('journalWarm');
    askedActions = new URL(request.url!, 'http://relay').searchParams.get('presenceActions');
    askedBudget = new URL(request.url!, 'http://relay').searchParams.get('residentBudget');
    askedStart = new URL(request.url!, 'http://relay').searchParams.get('journalStart');
    relaySocket = socket;
    socket.on('message', data => {
      const message = JSON.parse(data.toString());
      if (message.type === 'register') socket.send(JSON.stringify({ uplinkVersion: 2, type: 'registered', hostId: 'host', heartbeat: { intervalMs: 30000, timeoutMs: 10000 }, ...(options.acknowledge ? { journal: 1, ...(options.acknowledgeStart ? { journalStart: 1 } : {}) } : {}) }));
      else if (message.type.startsWith('journal_')) received.push(message);
    });
  });
  const relay = createAgentRemoteRelay({ providers: [] });
  closeables.push(() => relay.close());
  const available: Array<{ send(json: string): void; historyStart?: true } | undefined> = [];
  const messages: JournalRelayMessage[] = [];
  const shown: string[][] = [];
  const warmSets: unknown[] = [];
  const client = createRemoteHostUplinkClient({ relay, installationId: 'machine', name: 'Machine', remoteKey: 'key', providers: [], reconnectBaseDelayMs: 5, reconnectMaxDelayMs: 10,
    url: `ws://127.0.0.1:${(server.address() as { port: number }).port}/ws/remote-host`, resolveSession: () => undefined, control: async () => ({ status: 404, body: '{}' }),
    ...(options.journal ? { journal: { available: writer => { available.push(writer); }, receive: message => { messages.push(message); },
      ...(options.shown ? { shown: (sessionKeys: readonly string[], warm?: unknown) => { shown.push([...sessionKeys]); if (warm) warmSets.push(warm); }, ...(options.warm ? { warm: true as const, ...(options.actions ? { presenceActions: true as const } : {}), ...(options.residentBudget ? { residentBudget: true as const } : {}) } : {}) } : {}) } } : {}) });
  closeables.push(() => client.close());
  await client.ready;
  return { client, available, messages, shown, received, connections: () => connections, asked: () => asked, askedShown: () => askedShown, askedWarm: () => askedWarm, askedActions: () => askedActions, askedBudget: () => askedBudget, askedStart: () => askedStart, warmSets, relaySocket: () => relaySocket! };
}

describe('the journal grant on the Host uplink', () => {
  it('is not asked for without a journal owner, and nothing is handed over', async () => {
    const { asked, available } = await connect({ acknowledge: true, journal: false });
    expect(asked()).toBeNull();
    expect(available).toEqual([]);
  });

  it('is asked for, and the connection may write journal messages once the Relay acknowledges it', async () => {
    const { asked, available, received } = await connect({ acknowledge: true, journal: true });
    expect(asked()).toBe('1');
    expect(available).toHaveLength(1);
    available[0]!.send(JSON.stringify({ uplinkVersion: 2, type: 'journal_open', requestId: 'open-1', sessionKey: 'codex:thread-1', publisherId: 'controller-1' }));
    await until(() => received.length === 1);
    expect(received[0]).toMatchObject({ type: 'journal_open', requestId: 'open-1' });
  });

  it('asks to say where a session\'s history starts, and tells the owner whether the Relay acknowledged it (N22)', async () => {
    const acknowledged = await connect({ acknowledge: true, acknowledgeStart: true, journal: true });
    expect(acknowledged.askedStart()).toBe('1');
    expect(acknowledged.available[0]?.historyStart).toBe(true);
    const older = await connect({ acknowledge: true, journal: true });
    expect(older.available).toHaveLength(1);
    expect(older.available[0]?.historyStart).toBeUndefined();
  });

  it('hands every journal message of the Relay to its owner, decoded', async () => {
    const { messages, relaySocket } = await connect({ acknowledge: true, journal: true });
    const send = (message: Record<string, unknown>) => relaySocket().send(JSON.stringify({ uplinkVersion: 2, ...message }));
    send({ type: 'journal_ack', sessionKey: 'codex:thread-1', generation: 1, watermark: 3, cursor: { epoch: 'epoch-1', seq: 2 } });
    send({ type: 'journal_older_request', requestId: 'older-1', sessionKey: 'codex:thread-1', beforeItemKey: 'item-1', limit: 50 });
    send({ type: 'journal_fill_request', requestId: 'fill-1', sessionKey: 'codex:thread-1', itemKeys: ['a'] });
    send({ type: 'journal_refused', sessionKey: 'codex:thread-1', generation: 1, sequence: 4, reason: 'invalid' });
    send({ type: 'journal_open_refused', requestId: 'open-1', sessionKey: 'codex:thread-1', reason: 'unavailable' });
    await until(() => messages.length === 5);
    expect(messages.map(message => message.type)).toEqual(['journal_ack', 'journal_older_request', 'journal_fill_request', 'journal_refused', 'journal_open_refused']);
    expect(messages[0]).toMatchObject({ watermark: 3, cursor: { seq: 2 } });
    expect(messages[3]).toMatchObject({ reason: 'invalid' });
  });

  it('is told that no connection may write when the Relay does not acknowledge journals', async () => {
    const { available } = await connect({ acknowledge: false, journal: true });
    expect(available).toEqual([undefined]);
  });

  it('is told that the connection ended, and offered the next one', async () => {
    const { available, relaySocket } = await connect({ acknowledge: true, journal: true });
    expect(available).toHaveLength(1);
    relaySocket().terminate();
    await until(() => available.length === 3);
    expect(available[1]).toBeUndefined();
    expect(available[2]).toBeDefined();
  });

  it('hands over nothing the Controller itself sends, even when the Relay echoes it', async () => {
    const { messages, relaySocket } = await connect({ acknowledge: true, journal: true });
    relaySocket().send(JSON.stringify({ uplinkVersion: 2, type: 'journal_open', requestId: 'open-1', sessionKey: 'codex:thread-1', publisherId: 'controller-1' }));
    await delay(50);
    expect(messages).toEqual([]);
  });

  it('ends a connection on which the Relay sends journal messages that were never granted, and connects again', async () => {
    const { connections, messages, relaySocket } = await connect({ acknowledge: false, journal: true });
    relaySocket().send(JSON.stringify({ uplinkVersion: 2, type: 'journal_ack', sessionKey: 'codex:thread-1', generation: 1, watermark: 1, cursor: { epoch: 'epoch-1', seq: 1 } }));
    await until(() => connections() >= 2);
    expect(messages).toEqual([]);
  });

  it('ends a connection whose repeated registration disagrees about the journal grant', async () => {
    const { available, relaySocket } = await connect({ acknowledge: true, journal: true });
    relaySocket().send(JSON.stringify({ uplinkVersion: 2, type: 'registered', hostId: 'host', heartbeat: { intervalMs: 30000, timeoutMs: 10000 } }));
    await until(() => available.length >= 3);
    expect(available[1]).toBeUndefined();
  });
});

describe('the sessions pages show', () => {
  it('are asked for only by a journal owner that takes them, and each complete set reaches it', async () => {
    expect((await connect({ acknowledge: true, journal: true })).askedShown()).toBeNull();
    const { askedShown, shown, messages, relaySocket } = await connect({ acknowledge: true, journal: true, shown: true });
    expect(askedShown()).toBe('1');
    relaySocket().send(JSON.stringify({ uplinkVersion: 2, type: 'journal_shown', sessionKeys: ['codex:thread-1', 'claude:thread-2'] }));
    relaySocket().send(JSON.stringify({ uplinkVersion: 2, type: 'journal_shown', sessionKeys: [] }));
    await until(() => shown.length === 2);
    expect(shown).toEqual([['codex:thread-1', 'claude:thread-2'], []]);
    expect(messages).toEqual([]);
  });

  it('end a connection whose Relay sends them unasked, as any message outside the grant does', async () => {
    const { connections, relaySocket } = await connect({ acknowledge: true, journal: true });
    relaySocket().send(JSON.stringify({ uplinkVersion: 2, type: 'journal_shown', sessionKeys: ['codex:thread-1'] }));
    await until(() => connections() === 2);
  });
});

describe('the keep-warm set on the Host uplink', () => {
  const warm = { members: [{ sessionKey: 'claude:thread-1', agentId: 'agent-1' }], limit: 8 };
  it('is asked for only by a journal owner that takes the shown sessions and says it keeps sessions warm, and reaches it with the shown set', async () => {
    expect((await connect({ acknowledge: true, journal: true, shown: true })).askedWarm()).toBeNull();
    const { askedWarm, warmSets, shown, relaySocket } = await connect({ acknowledge: true, journal: true, shown: true, warm: true });
    expect(askedWarm()).toBe('1');
    relaySocket().send(JSON.stringify({ uplinkVersion: 2, type: 'journal_shown', sessionKeys: ['claude:thread-1'], warm }));
    await until(() => shown.length === 1);
    expect(warmSets).toEqual([warm]);
  });
  it('asks for the owner commands only when it says it takes them, and ends a connection whose Relay sends commands it did not ask for', async () => {
    expect((await connect({ acknowledge: true, journal: true, shown: true, warm: true })).askedActions()).toBeNull();
    const commands = [{ id: 'c1', action: 'retry', sessionKey: 'claude:thread-1', agentId: 'agent-1' }];
    const taking = await connect({ acknowledge: true, journal: true, shown: true, warm: true, actions: true });
    expect(taking.askedActions()).toBe('1');
    taking.relaySocket().send(JSON.stringify({ uplinkVersion: 2, type: 'journal_shown', sessionKeys: [], warm: { ...warm, commands } }));
    await until(() => taking.warmSets.length === 1);
    expect(taking.warmSets).toEqual([{ ...warm, commands }]);
    const plain = await connect({ acknowledge: true, journal: true, shown: true, warm: true });
    plain.relaySocket().send(JSON.stringify({ uplinkVersion: 2, type: 'journal_shown', sessionKeys: [], warm: { ...warm, commands } }));
    await until(() => plain.connections() === 2);
  });
  it('asks for the owner\'s resident cap only when it says it takes it, and ends a connection whose Relay sends a cap it did not ask for', async () => {
    expect((await connect({ acknowledge: true, journal: true, shown: true, warm: true })).askedBudget()).toBeNull();
    const taking = await connect({ acknowledge: true, journal: true, shown: true, warm: true, residentBudget: true });
    expect(taking.askedBudget()).toBe('1');
    taking.relaySocket().send(JSON.stringify({ uplinkVersion: 2, type: 'journal_shown', sessionKeys: [], warm: { ...warm, residentCap: 3 } }));
    await until(() => taking.warmSets.length === 1);
    expect(taking.warmSets).toEqual([{ ...warm, residentCap: 3 }]);
    const plain = await connect({ acknowledge: true, journal: true, shown: true, warm: true });
    plain.relaySocket().send(JSON.stringify({ uplinkVersion: 2, type: 'journal_shown', sessionKeys: [], warm: { ...warm, residentCap: 3 } }));
    await until(() => plain.connections() === 2);
  });
  it('ends a connection whose Relay sends a set that was not asked for', async () => {
    const { connections, relaySocket } = await connect({ acknowledge: true, journal: true, shown: true });
    relaySocket().send(JSON.stringify({ uplinkVersion: 2, type: 'journal_shown', sessionKeys: [], warm }));
    await until(() => connections() === 2);
  });
});
