import { expect, test, vi } from 'vitest';

import { replayPartitionContract, type PartitionContractStep } from '@orchardworks/agent-relay-core/testing';
import type { JournalPartitionApi } from '@orchardworks/agent-relay-core';
import contract from '@orchardworks/agent-relay-core/journal-partition.contract.json' with { type: 'json' };

import { fixture, send } from './fixture.js';

type Fixture = Awaited<ReturnType<typeof fixture>>;
const SESSION = 'codex:thread-1';
const row = (itemKey: string, text: string, turn = 1) => ({
  itemKey, providerId: 'codex', sourceKey: `${itemKey}:${text.length}`, occurredAt: 1_725_000_000_000, turnId: `turn-${turn}`,
  item: { type: 'assistant_message', text, messageId: itemKey },
});
const snapshot = {
  id: 'session-1', providerId: 'codex', createdAt: '2026-11-15T00:00:00.000Z', updatedAt: '2026-11-15T00:00:01.000Z', status: 'idle', activeTurn: null,
  capabilities: { history: true, sendMessage: true, steer: true, cancel: true, readResource: true, interactions: { question: true, planApproval: true, toolApproval: true } },
  pendingInteractions: [], runtimeInfo: { providerId: 'codex', sessionId: 'session-1', status: 'idle' },
};
const head = (sequence: number) => ({ sequence, op: 'head', head: { snapshot, observedAt: 5 } });
const tail = { requestId: 'p', agentId: 'a', direction: 'tail', limit: 10 };

/** Calls a method of the Host's journal partition, the way `primary` does: Durable Object RPC from the Worker. */
async function call(f: Fixture, hostId: string, method: string, ...args: unknown[]): Promise<any> {
  const response = await f.inspect(`partition/${hostId}/${method}`, { method: 'POST', body: JSON.stringify(args) });
  const body = await response.json() as { result?: unknown; error?: string };
  if (!response.ok) throw new Error(body.error);
  return body.result;
}

test('holds the Durable Object bounds by default: two journals, 20 MiB of cache, 12 MiB per session and 8 MiB of backfill per session', async () => {
  const f = await fixture({ journals: {} });
  expect(await call(f, 'host-1', 'effectiveTuning')).toEqual({
    cache: { maxJournals: 2, maxBytes: 20 * 1024 * 1024 },
    limits: { sessionBytes: 12 * 1024 * 1024, hostBytes: 1024 * 1024 * 1024, backfillSessionBytes: 8 * 1024 * 1024, backfillHostBytes: 256 * 1024 * 1024 } });
}, 60_000);

test('rolls back every statement of a transaction that fails', async () => {
  const f = await fixture({ journals: {} });
  expect(await call(f, 'host-1', 'transactionProbe')).toEqual([{ n: 0 }]);
}, 60_000);

/** A Controller connected for journals: it registers (rotating its pairing key into a device credential on the first connection) and keeps what the Relay sends. */
async function journalHost(f: Fixture, key: string) {
  const socket = await f.upgrade('/ws/remote-host?journal=1', { authorization: `Bearer ${key}` });
  const inbox: Array<Record<string, any>> = [];
  socket.addEventListener('message', message => { inbox.push(JSON.parse(String(message.data))); });
  const take = async (...types: string[]): Promise<Record<string, any>> => {
    for (let attempt = 0; attempt < 500; attempt++) {
      const at = inbox.findIndex(message => types.includes(message.type));
      if (at >= 0) return inbox.splice(at, 1)[0]!;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw new Error(`The Relay sent none of ${types.join(', ')}.`);
  };
  send(socket, { type: 'register', credentialRotation: true, installationId: 'journal-host', name: 'Journal Host', providers: [{ providerId: 'codex', displayName: 'Codex' }] });
  let message = await take('credential_issued', 'registered');
  let credential = key;
  if (message.type === 'credential_issued') {
    credential = message.credential;
    send(socket, { type: 'credential_saved' });
    message = await take('registered');
  }
  return { socket, take, registered: message, credential };
}

test('grants journals through the partitions, keeps journal rows out of primary and finds the journal again after a restart', async () => {
  const f = await fixture({ journals: {} });
  const owner = await f.login('owner');
  const pairing = await (await f.json(owner.basePath + 'v1/remote/pairings', owner.cookie, {})).json() as { key: string };
  const host = await journalHost(f, pairing.key);
  expect(host.registered).toMatchObject({ type: 'registered', journal: 1 });
  const hostId = host.registered.hostId as string;
  send(host.socket, { type: 'journal_open', requestId: 'open-1', sessionKey: SESSION, publisherId: 'controller-1' });
  expect(await host.take('journal_opened')).toMatchObject({ generation: 1, watermark: 0 });
  send(host.socket, { type: 'journal_publish', sessionKey: SESSION, generation: 1, entries: [
    { sequence: 1, op: 'append', row: row('m1', 'Hello') }, { sequence: 2, op: 'complete', itemKey: 'm1', digest: 'digest-m1' }, head(3)] });
  expect(await host.take('journal_ack')).toMatchObject({ generation: 1, watermark: 3 });
  expect(await (await f.inspect('journal-tables')).json()).toEqual([]);
  expect(await call(f, hostId, 'inspect', 'SELECT count(*) AS n FROM journal_sessions')).toEqual([{ n: 1 }]);
  expect(await call(f, hostId, 'servedSessions', hostId)).toEqual([SESSION]);
  host.socket.close();
  await f.restart();
  const again = await journalHost(f, host.credential);
  expect(again.registered).toMatchObject({ type: 'registered', journal: 1, hostId });
  send(again.socket, { type: 'journal_open', requestId: 'open-2', sessionKey: SESSION, publisherId: 'controller-1' });
  const reopened = await again.take('journal_opened');
  expect(reopened).toMatchObject({ generation: 2, watermark: 3 });
  expect(reopened).not.toHaveProperty('index');
}, 90_000);

test('grants no journals when the Worker has the binding but the variable is not set', async () => {
  const f = await fixture();
  const owner = await f.login('owner');
  const pairing = await (await f.json(owner.basePath + 'v1/remote/pairings', owner.cookie, {})).json() as { key: string };
  const host = await journalHost(f, pairing.key);
  expect(host.registered).toMatchObject({ type: 'registered' });
  expect(host.registered).not.toHaveProperty('journal');
}, 60_000);

test('runs without journals and logs a configuration error when the variable is set but the Worker has no JOURNALS binding', async () => {
  const f = await fixture({ journals: { withoutBinding: true } });
  const owner = await f.login('owner');
  const pairing = await (await f.json(owner.basePath + 'v1/remote/pairings', owner.cookie, {})).json() as { key: string };
  const host = await journalHost(f, pairing.key);
  expect(host.registered).toMatchObject({ type: 'registered' });
  expect(host.registered).not.toHaveProperty('journal');
  expect(f.runtimeErrors).toContain('AGENT_REMOTE_JOURNALS is 1 but this Worker has no JOURNALS binding');
}, 60_000);

test('refuses the open of a Host whose partition is older than the Relay, and answers once the partition is current', async () => {
  const f = await fixture({ journals: { olderPartition: true } });
  const missing = await call(f, 'host-1', 'capabilities', 'host-1').then(() => undefined, error => String(error.message));
  expect(missing).toBe('TypeError: The RPC receiver does not implement the method "capabilities".');
  const owner = await f.login('owner');
  const pairing = await (await f.json(owner.basePath + 'v1/remote/pairings', owner.cookie, {})).json() as { key: string };
  const host = await journalHost(f, pairing.key);
  expect(host.registered).toMatchObject({ type: 'registered', journal: 1 });
  send(host.socket, { type: 'journal_open', requestId: 'open-1', sessionKey: SESSION, publisherId: 'controller-1' });
  expect(await host.take('journal_open_refused')).toMatchObject({ requestId: 'open-1', sessionKey: SESSION, reason: 'unavailable' });
}, 60_000);

test('finds message text through /v1/search with FTS5 in the partition, and finds a journal written before the index existed after a restart', async () => {
  const f = await fixture({ journals: {} });
  const owner = await f.login('owner');
  const pairing = await (await f.json(owner.basePath + 'v1/remote/pairings', owner.cookie, {})).json() as { key: string };
  const host = await journalHost(f, pairing.key);
  const hostId = host.registered.hostId as string;
  send(host.socket, { type: 'journal_open', requestId: 'open-1', sessionKey: SESSION, publisherId: 'controller-1' });
  await host.take('journal_opened');
  send(host.socket, { type: 'journal_publish', sessionKey: SESSION, generation: 1, entries: [
    { sequence: 1, op: 'append', row: row('m1', 'We met Shannon at the station') }, { sequence: 2, op: 'append', row: row('m2', `${['tok', 'en'].join('')}=plainsample`) }, head(3)] });
  await host.take('journal_ack');
  const search = async (query: string) => {
    const response = await f.json(`${owner.basePath}v1/search?q=${encodeURIComponent(query)}`, owner.cookie);
    expect(response.status).toBe(200);
    return await response.json() as { matches: Array<Record<string, unknown>>; complete: boolean };
  };
  expect(await search('shannon')).toEqual({ complete: true, matches: [{ hostId, providerId: 'codex', nativeSessionId: 'thread-1', itemKey: 'm1', at: 1_725_000_000_000,
    snippet: { text: 'We met Shannon at the station', highlights: [[7, 14]] } }] });
  expect((await search('plainsample')).matches).toEqual([]);
  expect(await call(f, hostId, 'inspect', "SELECT sql FROM sqlite_master WHERE name = 'journal_text_fts'")).toEqual([{ sql: expect.stringMatching(/fts5.*trigram/) }]);
  // The partition as a Worker without the index left it: the journal tables alone.
  for (const table of ['journal_text_fts', 'journal_text_docs', 'journal_text_groups', 'journal_text_scopes']) await call(f, hostId, 'inspect', `DROP TABLE ${table}`);
  host.socket.close();
  await f.restart();
  expect((await search('station')).matches.map(match => match.itemKey)).toEqual(['m1']);
  expect(await call(f, hostId, 'inspect', 'SELECT count(*) AS n FROM journal_text_scopes')).toEqual([{ n: 1 }]);
}, 90_000);

test('takes a history backfill with items without their detail, counts it in the partition, and answers /v1/search with the reach the Controller told', async () => {
  const f = await fixture({ journals: {} });
  const owner = await f.login('owner');
  const pairing = await (await f.json(owner.basePath + 'v1/remote/pairings', owner.cookie, {})).json() as { key: string };
  const host = await journalHost(f, pairing.key);
  const hostId = host.registered.hostId as string;
  send(host.socket, { type: 'journal_open', requestId: 'open-1', sessionKey: SESSION, publisherId: 'controller-1' });
  await host.take('journal_opened');
  send(host.socket, { type: 'journal_publish', sessionKey: SESSION, generation: 1, entries: [
    { sequence: 1, op: 'append', row: row('m1', 'We met Shannon at the station') }, head(2)] });
  expect(await host.take('journal_ack')).toMatchObject({ watermark: 2, oldestItemKey: 'm1' });
  const hollowCall = { itemKey: 'c1', providerId: 'codex', sourceKey: 'c1:call', occurredAt: 1_724_000_000_000, turnId: 'turn-0', detail: 'host',
    item: { type: 'tool_call', callId: 'c1', name: 'Bash', status: 'completed', error: null, detail: { type: 'shell', command: 'pnpm test' } } };
  send(host.socket, { type: 'journal_publish', sessionKey: SESSION, generation: 1, entries: [
    { sequence: 3, op: 'prepend', backfill: true, items: [{ row: { ...row('b0', 'Shannon wrote it down first', 0), occurredAt: 1_723_000_000_000 }, digest: 'digest-b0' }, { row: hollowCall, digest: 'digest-c1' }] }] });
  expect(await host.take('journal_ack', 'journal_refused')).toMatchObject({ type: 'journal_ack', watermark: 3, oldestItemKey: 'b0' });
  const counted = await call(f, hostId, 'inspect', 'SELECT bytes FROM journal_backfill') as Array<{ bytes: number }>;
  expect(counted).toHaveLength(1);
  expect(counted[0]!.bytes).toBeGreaterThan(0);
  expect(await call(f, hostId, 'items', hostId, SESSION, ['c1', 'b0', 'nope'])).toMatchObject({ entries: [{ itemKey: 'b0' }], hollow: ['c1'], unknown: ['nope'] });
  const page = await call(f, hostId, 'page', hostId, SESSION, { ...tail, itemDetail: true }, false);
  expect(page.page.payload.entries.map((entry: { itemKey?: string; detail?: string }) => entry.detail)).toEqual([undefined, 'host', undefined]);

  const search = async () => {
    const response = await f.json(`${owner.basePath}v1/search?q=shannon`, owner.cookie);
    expect(response.status).toBe(200);
    return await response.json() as { matches: Array<{ itemKey: string }>; complete: boolean; reach?: number };
  };
  const first = await search();
  expect(first.matches.map(match => match.itemKey)).toEqual(['m1', 'b0']);
  expect(first).not.toHaveProperty('reach');
  send(host.socket, { type: 'journal_backfill', reach: 1_700_000_000_000 });
  await vi.waitFor(async () => { expect((await search()).reach).toBe(1_700_000_000_000); }, { timeout: 5000, interval: 25 });
  send(host.socket, { type: 'journal_backfill', reach: null });
  await vi.waitFor(async () => { expect(await search()).not.toHaveProperty('reach'); }, { timeout: 5000, interval: 25 });
  host.socket.close();
}, 90_000);
