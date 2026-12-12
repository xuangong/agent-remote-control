import { readFileSync } from 'node:fs';

import { MemoryJournalStore } from '@orchardworks/agent-remote-journal';
import {
  decodeClientMessage, decodeServerMessage, PROTOCOL_VERSION, withoutDetail,
  type AgentSnapshotPayload, type JournalPublishEntry,
} from '@orchardworks/agent-remote-protocol';
import { describe, expect, it, vi } from 'vitest';

import { createHostJournals, type JournalFilled } from './host-journals.js';
import type { HostStream } from './journal-host-stream.js';
import { JournalRequestError } from './journal-uplink.js';
import { createJournalSessions } from './journal-sessions.js';

const HOST = 'host-1';
const SESSION = 'codex:thread-1';
const fixture = JSON.parse(readFileSync(new URL('../../agent-remote-protocol/src/fixtures/item-detail.v1.json', import.meta.url), 'utf8')) as {
  detailRequest: { valid: Array<Record<string, unknown>> };
  detailAnswer: { valid: Array<Record<string, unknown>> };
};

const snapshot = { id: 'native-id', providerId: 'codex', createdAt: '2026-11-15T00:00:00.000Z', updatedAt: '2026-11-15T00:00:01.000Z', status: 'idle', activeTurn: null, capabilities: { history: true, sendMessage: true, steer: true, cancel: true, readResource: true, interactions: { question: true, planApproval: true, toolApproval: true } }, pendingInteractions: [], runtimeInfo: { providerId: 'codex', sessionId: 'native-id', status: 'idle' } } as AgentSnapshotPayload;

const wholeCall = (itemKey: string, output: string, turn = 0) => ({
  itemKey, providerId: 'codex', sourceKey: `${itemKey}:call`, occurredAt: 1_725_000_000_000, turnId: `turn-${turn}`,
  item: { type: 'tool_call' as const, callId: itemKey, name: 'Bash', status: 'completed' as const, error: null, detail: { type: 'shell' as const, command: 'pnpm test' }, result: { content: [{ type: 'text' as const, text: output }], exitCode: 0 } },
});
const outputs: Record<string, string> = { c1: 'Tests 971 passed', c2: 'No such file', c3: 'live output' };

/** A journal served from the Relay's real journal service: c1 and c2 were backfilled without their detail, c3 is a whole live call. */
async function relay(options: { fill?: 'online' | 'away' | 'refused' | 'mismatch-c2' } = {}) {
  const journals = createHostJournals({ store: new MemoryJournalStore() });
  const opened = await journals.open(HOST, SESSION, 'controller-1', {});
  if (!('generation' in opened)) throw new Error('The journal did not open.');
  const hollow = (key: string) => ({ ...wholeCall(key, outputs[key]!), item: withoutDetail(wholeCall(key, outputs[key]!).item), detail: 'host' as const });
  const entries: JournalPublishEntry[] = [
    { sequence: 1, op: 'append', row: wholeCall('c3', outputs.c3!, 1) },
    { sequence: 2, op: 'prepend', backfill: true, items: ['c1', 'c2'].map(key => ({ row: hollow(key), digest: `digest-${key}` })) },
    { sequence: 3, op: 'head', head: { snapshot, observedAt: 1 } },
  ];
  await journals.publish(HOST, SESSION, opened.generation, entries);
  const fills: string[][] = [];
  const sessions = createJournalSessions({
    gate: { readingEnabled: () => true, served: () => true, loadServed: async () => undefined },
    journals,
    requestFill: async (host, key, itemKeys, read): Promise<JournalFilled> => {
      fills.push([...itemKeys]);
      if (options.fill === 'away') throw new JournalRequestError('unavailable', 'The Host connection is not current.');
      if (options.fill === 'refused') throw new JournalRequestError('refused', 'The Controller refused the journal fill request: not_found.');
      const rows = itemKeys.filter(itemKey => !(options.fill === 'mismatch-c2' && itemKey === 'c2')).map(itemKey => ({ row: wholeCall(itemKey, outputs[itemKey]!), digest: `digest-${itemKey}` }));
      const filled = await journals.fill(host, key, rows, read);
      return options.fill === 'mismatch-c2' ? { ...filled, mismatched: ['c2'] } : filled;
    },
    requestOlder: async () => ({ olderAvailable: false }),
    scheduler: { setTimeout: () => 0, clearTimeout: () => undefined },
  });
  const sent: Array<Record<string, any>> = [];
  const client = { readyState: 1, bufferedAmount: 0, send: (data: string) => { sent.push(JSON.parse(data)); }, close: () => undefined };
  const stream = sessions.attach({ hostId: HOST, providerId: 'codex', sessionKey: SESSION, publicAgentId: 'agent-1', client, hostStreams: { open: () => new Promise<HostStream>(() => undefined) }, readNativeOwner: async () => undefined });
  const send = (fields: Record<string, unknown>) => stream.receive(JSON.stringify({ protocolVersion: PROTOCOL_VERSION, ...fields }));
  const received = (type: string, requestId?: string) => vi.waitFor(() => {
    const found = sent.find(frame => frame.type === type && (requestId === undefined || frame.payload?.requestId === requestId));
    if (!found) throw new Error(`Waiting for ${type}.`);
    return found;
  }, { interval: 1 });
  return { send, sent, fills, received };
}

describe('the detail of items a journal-served session holds without it', () => {
  it('echoes itemDetail in negotiated only for a client that asked, and flags the entries without their detail only for it', async () => {
    const asked = await relay();
    asked.send({ type: 'negotiate', itemKeys: true, itemDetail: true });
    expect(await asked.received('negotiated')).toMatchObject({ sessionControl: true, itemKeys: true, itemDetail: true });
    asked.send({ type: 'timeline_request', payload: { requestId: 'p1', agentId: 'agent-1', direction: 'tail', limit: 10 } });
    const page = await asked.received('timeline_page', 'p1');
    expect(page.payload.entries.map((entry: Record<string, any>) => [entry.itemKey, entry.detail])).toEqual([['c1', 'host'], ['c2', 'host'], ['c3', undefined]]);
    expect(page.payload.entries[0].item).not.toHaveProperty('result');

    const plain = await relay();
    plain.send({ type: 'negotiate' });
    expect(await plain.received('negotiated')).not.toHaveProperty('itemDetail');
    plain.send({ type: 'timeline_request', payload: { requestId: 'p1', agentId: 'agent-1', direction: 'tail', limit: 10 } });
    expect((await plain.received('timeline_page', 'p1')).payload.entries.map((entry: Record<string, any>) => 'detail' in entry)).toEqual([false, false, false]);
  });

  it('reads the detail from the Controller once, in the order asked, and answers later requests from the journal', async () => {
    const f = await relay();
    f.send({ type: 'negotiate', itemKeys: true, itemDetail: true });
    await f.received('negotiated');
    const request = fixture.detailRequest.valid[0]!;
    expect(decodeClientMessage(JSON.stringify(request)).status).toBe('ok');
    f.send({ type: 'timeline_detail_request', payload: { requestId: 'd1', agentId: 'agent-1', itemKeys: ['c2', 'c3', 'ghost', 'c1', 'c2'] } });
    const answer = await f.received('timeline_detail', 'd1');
    expect(decodeServerMessage(JSON.stringify(answer)).status).toBe('ok');
    expect(answer.payload.entries.map((entry: Record<string, any>) => entry.itemKey)).toEqual(['c2', 'c3', 'c1']);
    expect(answer.payload.entries.map((entry: Record<string, any>) => entry.item.result.content[0].text)).toEqual(['No such file', 'live output', 'Tests 971 passed']);
    expect(answer.payload.entries.every((entry: Record<string, any>) => !('detail' in entry))).toBe(true);
    expect(answer.payload.onHost).toEqual([]);
    expect(f.fills).toEqual([['c2', 'c1']]);
    f.send({ type: 'timeline_detail_request', payload: { requestId: 'd2', agentId: 'agent-1', itemKeys: ['c1', 'c3'] } });
    const again = await f.received('timeline_detail', 'd2');
    expect(again.payload.entries.map((entry: Record<string, any>) => entry.itemKey)).toEqual(['c1', 'c3']);
    expect(f.fills).toHaveLength(1);
    f.send({ type: 'timeline_request', payload: { requestId: 'p2', agentId: 'agent-1', direction: 'tail', limit: 10 } });
    expect((await f.received('timeline_page', 'p2')).payload.entries.map((entry: Record<string, any>) => entry.detail)).toEqual([undefined, undefined, undefined]);
  });

  it('names the keys it could not read when the Controller is away or refuses, and still answers the items it holds whole', async () => {
    for (const fill of ['away', 'refused'] as const) {
      const f = await relay({ fill });
      f.send({ type: 'negotiate', itemKeys: true, itemDetail: true });
      await f.received('negotiated');
      f.send({ type: 'timeline_detail_request', payload: { requestId: 'd1', agentId: 'agent-1', itemKeys: ['c1', 'c3', 'ghost', 'c2'] } });
      const answer = await f.received('timeline_detail', 'd1');
      expect(decodeServerMessage(JSON.stringify(answer)).status).toBe('ok');
      expect(answer.payload.entries.map((entry: Record<string, any>) => entry.itemKey)).toEqual(['c3']);
      expect(answer.payload.onHost).toEqual(['c1', 'c2']);
    }
  });

  it('names a key the Controller could not give whole, and answers the others', async () => {
    const f = await relay({ fill: 'mismatch-c2' });
    f.send({ type: 'negotiate', itemKeys: true, itemDetail: true });
    await f.received('negotiated');
    f.send({ type: 'timeline_detail_request', payload: { requestId: 'd1', agentId: 'agent-1', itemKeys: ['c1', 'c2'] } });
    const answer = await f.received('timeline_detail', 'd1');
    expect(answer.payload.entries.map((entry: Record<string, any>) => entry.itemKey)).toEqual(['c1']);
    expect(answer.payload.onHost).toEqual(['c2']);
  });

  it('refuses a detail request from a client that did not negotiate itemDetail, and one that names another session, without asking the Controller', async () => {
    const f = await relay();
    f.send({ type: 'negotiate', itemKeys: true });
    await f.received('negotiated');
    f.send({ type: 'timeline_detail_request', payload: { requestId: 'd1', agentId: 'agent-1', itemKeys: ['c1'] } });
    expect((await f.received('protocol_error', 'd1')).payload).toMatchObject({ code: 'detail_not_negotiated', recoverable: true });

    const asked = await relay();
    asked.send({ type: 'negotiate', itemDetail: true });
    await asked.received('negotiated');
    asked.send({ type: 'timeline_detail_request', payload: { requestId: 'd2', agentId: 'someone-else', itemKeys: ['c1'] } });
    expect((await asked.received('protocol_error', 'd2')).payload.code).toBe('agent_identity_mismatch');
    expect(f.fills).toEqual([]);
    expect(asked.fills).toEqual([]);
  });
});
