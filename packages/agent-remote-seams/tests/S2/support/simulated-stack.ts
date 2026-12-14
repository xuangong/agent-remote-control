import type { AgentProviderBehaviour } from '@orchardworks/agent-provider-sdk';
import { createHostBroker } from '@orchardworks/agent-relay-core';
import { createAgentHost } from '@orchardworks/agent-remote-controller';
import { simulatedCli } from '@orchardworks/agent-remote-controller/testing/simulated-cli';
import { browserStream, connectToRelay } from '@orchardworks/agent-remote-fixtures';
import { MemoryJournalStore } from '@orchardworks/agent-remote-journal';
import { PROTOCOL_VERSION } from '@orchardworks/agent-remote-protocol';
import { createRemoteHostUplinkClient } from '@orchardworks/agent-session-runtime';
import { createHash } from 'node:crypto';
import { vi } from 'vitest';

export type Frame = Record<string, any>;
const ORIGIN = 'http://relay.test';

/**
 * SHA-256 digests (the journal's item digests) computed at once on this thread: Web Crypto resolves them on a worker thread
 * after real time, which a loaded machine stretches while the fake clock runs on. The digests are the same bytes.
 */
function digestsOnTheFakeClock(): void {
  const subtle = globalThis.crypto.subtle;
  subtle.digest = (async (algorithm: AlgorithmIdentifier, data: BufferSource) => {
    const name = (typeof algorithm === 'string' ? algorithm : algorithm.name).toUpperCase();
    if (name !== 'SHA-256') throw new Error(`The seam digests SHA-256 only, not ${name}.`);
    const bytes = ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data);
    const hash = createHash('sha256').update(bytes).digest();
    return hash.buffer.slice(hash.byteOffset, hash.byteOffset + hash.byteLength);
  }) as typeof subtle.digest;
}

/** Fake timers and clock for everything below: the Relay, the uplink, the Controller's idle sweep, the simulator and the digests. */
export function fakeTime(): void {
  digestsOnTheFakeClock();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
}

/** Lets virtual time pass in steps until `check` holds, yielding to the in-memory hand-offs between steps; fails after `withinMs` of virtual time, naming what never happened. */
export async function until(check: () => boolean, label: string, withinMs = 5000): Promise<void> {
  for (let spent = 0; spent <= withinMs; spent += 50) {
    if (check()) return;
    await vi.advanceTimersByTimeAsync(50);
    await new Promise<void>(resolve => { setImmediate(resolve); });
  }
  throw new Error(`Timed out waiting for ${label}.`);
}

/**
 * The Relay and the Controller joined in memory, with smart reading on: the Controller's provider is the CLI simulator playing a declared
 * behaviour, and a page reads a session the way the Workbench does, by attaching it and then opening its stream, which the Relay serves
 * from the session's journal. Nothing listens on a port and every timer is fake (`fakeTime`).
 */
export async function simulatedStack(behaviour: AgentProviderBehaviour, closers: Array<() => void | Promise<void>>, sessions: Record<string, string[]> = { 'thread-1': ['Hello', 'Hi'] }, options: { /** The Controller keeps the Relay's ranked sessions resident ahead of the person. Off by default: these seams measure the idle rule of a session nobody keeps. */ warm?: true } = {}) {
  const cli = simulatedCli({ behaviour, sessions, turnMs: 1000 });
  const store = new MemoryJournalStore();
  const broker = createHostBroker({ origin: ORIGIN, journals: store });
  closers.push(() => broker.close());
  const { key } = await (await broker.handleRequest(new Request(`${ORIGIN}/v1/remote/pairings`, { method: 'POST', body: '{}' })))!.json() as { key: string };
  const connect = connectToRelay(broker, closers);
  const host = createAgentHost({ registrations: [cli.registration()], installationId: 'simulated-host', name: 'Host',
    uplink: { url: 'ws://relay.test/ws/remote-host', remoteKey: key }, uplinkClient: options => createRemoteHostUplinkClient({ ...options, connect }) });
  closers.push(() => host.close());
  const { hostId } = await host.ready;
  const request = (path: string, init?: RequestInit) => broker.handleRequest(new Request(`${ORIGIN}${path}`, { ...init, headers: { 'content-type': 'application/json', origin: ORIGIN } }));
  if ((await request(`/v1/remote/hosts/${hostId}/smart-reading`, { method: 'PUT', body: JSON.stringify({ providerId: 'simulated', enabled: true }) }))?.status !== 200) throw new Error('Smart reading did not turn on.');
  if (!options.warm && (await request(`/v1/remote/hosts/${hostId}/warm`, { method: 'PUT', body: JSON.stringify({ limit: 0 }) }))?.status !== 200) throw new Error('Warming did not turn off.');
  /** What a page's open asks first: the binding of the session, answered by the Relay through the Controller. */
  async function attach(nativeSessionId = 'thread-1'): Promise<{ status: number; body: Frame }> {
    const response = (await request(`/v1/remote/hosts/${hostId}/attach`, { method: 'POST', body: JSON.stringify({ providerId: 'simulated', nativeSessionId }) }))!;
    return { status: response.status, body: await response.json() as Frame };
  }
  /** Whether the Relay reads the session from its journal: it holds a head for it. */
  const journalServed = async (nativeSessionId = 'thread-1') => !!(await store.load(`${hostId}:simulated:${nativeSessionId}`))?.meta;
  /** A page's stream of the session: negotiated with item keys and subscribed, as the Workbench opens a conversation. */
  async function openPage(agentId: string) {
    const page = await browserStream(broker, `${ORIGIN}/v1/sessions/${encodeURIComponent(agentId)}/events`, closers);
    page.send({ protocolVersion: PROTOCOL_VERSION, type: 'negotiate', itemKeys: true });
    page.send({ protocolVersion: PROTOCOL_VERSION, type: 'timeline_subscription', payload: { requestId: 'subscription', agentIds: [agentId] } });
    const frames = page.messages as Frame[];
    return {
      frames,
      /** The texts of the rows the page received live. */
      liveTexts: () => frames.filter(frame => frame.type === 'agent_stream' && frame.payload.event?.type === 'timeline').map(frame => frame.payload.event.item.text as string),
      tail: () => page.send({ protocolVersion: PROTOCOL_VERSION, type: 'timeline_request', payload: { requestId: `tail-${frames.length}`, agentId, direction: 'tail', limit: 100 } }),
      /** The page's latest control state. */
      control: () => frames.filter(frame => frame.type === 'session_control').at(-1)?.payload as Frame | undefined,
      /** Asks for control, as the page's take-control or Retry button does, under the revision it last saw. */
      acquire: (requestId: string) => page.send({ protocolVersion: PROTOCOL_VERSION, type: 'session_control_request', payload: { agentId, requestId, revision: (frames.filter(frame => frame.type === 'session_control').at(-1)?.payload as Frame).revision, action: 'acquire' } }),
      /** Sends a message as the page's composer does, with the control token it holds; `settle` asks only whether it arrived, as the page does after a reconnect. */
      send: (text: string, operationId: string = crypto.randomUUID(), options: { settle?: true } = {}) => page.send({ protocolVersion: PROTOCOL_VERSION, type: 'send_message',
        controlToken: (frames.filter(frame => frame.type === 'session_control').at(-1)?.payload as Frame | undefined)?.token,
        payload: { requestId: `${options.settle ? 'settle' : 'send'}-${operationId}`, operationId, agentId, text, ...options } }),
      close: page.close,
    };
  }
  return { cli, broker, store, hostId, attach, journalServed, openPage, request };
}
