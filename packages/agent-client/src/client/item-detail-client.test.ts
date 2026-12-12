// @vitest-environment node
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import type { AgentSnapshot, AgentTimelineItem, ClientMessage, HistoryPage, ProjectedTimelineEntry, ServerMessage } from '@orchardworks/agent-remote-protocol';

import { AgentReplica } from '../replica/store.js';
import { stubBrowserPage } from '../testing/page.js';
import { RemoteSessionClient } from './remote-session-client.js';
import type { RemoteAgentTransport, RemoteConnection, RemoteTransportListener } from './transport.js';

const browserPage = stubBrowserPage();
beforeEach(() => browserPage.reset());

const fixture = JSON.parse(readFileSync(new URL('../../../agent-remote-protocol/src/fixtures/item-detail.v1.json', import.meta.url), 'utf8'));
const commandCase = fixture.withoutDetail.find((entry: { name: string }) => entry.name.startsWith('a command keeps'));
const whole: AgentTimelineItem = commandCase.item;
const detailLess: AgentTimelineItem = commandCase.without;
const requestFixture = fixture.detailRequest.valid[0];

function row(item: AgentTimelineItem, detail?: 'host'): ProjectedTimelineEntry {
  return {
    providerId: 'provider-neutral', itemKey: 'c1', item, timestamp: '2026-09-02T00:00:00.000Z', seqStart: 7, seqEnd: 7,
    sourceSeqRanges: [{ startSeq: 7, endSeq: 7 }], collapsed: [], resources: [], ...(detail ? { detail } : {}),
  };
}

const snapshot: AgentSnapshot = {
  protocolVersion: '1.8.0', type: 'agent_snapshot',
  payload: {
    id: 'agent-1', providerId: 'provider-neutral', createdAt: '2026-09-02T00:00:00.000Z', updatedAt: '2026-09-02T00:00:01.000Z',
    status: 'idle', activeTurn: null,
    capabilities: { history: true, sendMessage: true, steer: true, cancel: true, readResource: true, interactions: { question: true, planApproval: true, toolApproval: true } },
    pendingInteractions: [], runtimeInfo: { providerId: 'provider-neutral', sessionId: 's', status: 'idle' },
  },
};

function tail(entries: ProjectedTimelineEntry[]): HistoryPage {
  return {
    protocolVersion: '1.8.0', type: 'timeline_page',
    payload: {
      requestId: 'tail', agentId: 'agent-1', direction: 'tail', epoch: 'e1', reset: false, staleCursor: false, gap: false,
      window: { minSeq: 7, maxSeq: 7, nextSeq: 8 }, startCursor: { epoch: 'e1', seq: 7 }, endCursor: { epoch: 'e1', seq: 7 },
      hasOlder: false, hasNewer: false, entries, error: null,
    },
  };
}

class Transport implements RemoteAgentTransport {
  listener!: RemoteTransportListener;
  sent: ClientMessage[] = [];
  connect(_agentId: string, listener: RemoteTransportListener): RemoteConnection {
    this.listener = listener;
    return { send: (message) => this.sent.push(message), close: () => undefined };
  }
  fetchSnapshot() { return Promise.resolve(snapshot); }
  fetchTimeline() { return Promise.resolve(tail([row(detailLess, 'host')])); }
  onDiagnostic(): () => void { return () => undefined; }
  onProtocolMessage(): () => void { return () => undefined; }
  emit(message: ServerMessage) { this.listener.onMessage(message); }
}

async function open(negotiated: Partial<Extract<ServerMessage, { type: 'negotiated' }>>) {
  const transport = new Transport();
  const replica = new AgentReplica();
  const client = new RemoteSessionClient('agent-1', transport, replica, { requestId: () => 'd1', timelineRecovery: 'http' });
  client.start();
  transport.listener.onOpen();
  transport.emit({ protocolVersion: '1.8.0', type: 'negotiated', ...negotiated });
  transport.emit(snapshot);
  const subscription = transport.sent.find((message) => message.type === 'timeline_subscription') as Extract<ClientMessage, { type: 'timeline_subscription' }>;
  transport.emit({ protocolVersion: '1.8.0', type: 'timeline_subscribed', payload: { requestId: subscription.payload.requestId, agentIds: ['agent-1'] } });
  for (let turn = 0; turn < 20 && replica.getState().timeline.entries.length === 0; turn++) await Promise.resolve();
  return { transport, replica, client };
}

describe('items without their detail on the page', () => {
  it('asks for item detail in its negotiation', async () => {
    const { transport, client } = await open({ itemKeys: true, itemDetail: true });
    expect(transport.sent[0]).toMatchObject({ type: 'negotiate', itemKeys: true, itemDetail: true });
    client.stop();
  });

  it('sends the detail request of the fixture and fills the row from the answer, keeping its place', async () => {
    const { transport, replica, client } = await open({ itemKeys: true, itemDetail: true });
    expect(replica.getState().timeline.entries[0]).toMatchObject({ detail: 'host', item: detailLess });
    const pending = client.readDetail(['c1', 'c2']);
    expect(transport.sent.at(-1)).toEqual(requestFixture);
    transport.emit({ protocolVersion: '1.8.0', type: 'timeline_detail', payload: { requestId: 'd1', agentId: 'agent-1', entries: [{ ...row(whole), seqStart: 99, seqEnd: 99 }], onHost: ['c2'] } });
    await expect(pending).resolves.toEqual({ onHost: ['c2'] });
    const [filled] = replica.getState().timeline.entries;
    expect(filled).toMatchObject({ item: whole, itemKey: 'c1', seqStart: 7, seqEnd: 7 });
    expect(filled!.detail).toBeUndefined();
    client.stop();
  });

  it('keeps a row on the computer when the answer names its key in onHost', async () => {
    const { transport, replica, client } = await open({ itemKeys: true, itemDetail: true });
    const pending = client.readDetail(['c1']);
    transport.emit({ protocolVersion: '1.8.0', type: 'timeline_detail', payload: { requestId: 'd1', agentId: 'agent-1', entries: [], onHost: ['c1'] } });
    await expect(pending).resolves.toEqual({ onHost: ['c1'] });
    expect(replica.getState().timeline.entries[0]).toMatchObject({ detail: 'host', item: detailLess });
    client.stop();
  });

  it('never sends the request to a Relay that did not echo itemDetail', async () => {
    const { transport, client } = await open({ itemKeys: true });
    await expect(client.readDetail(['c1'])).resolves.toEqual({ onHost: ['c1'] });
    expect(transport.sent.some((message) => message.type === 'timeline_detail_request')).toBe(false);
    client.stop();
  });

  it('ignores an answer for another session', async () => {
    const { transport, replica, client } = await open({ itemKeys: true, itemDetail: true });
    void client.readDetail(['c1']).catch(() => undefined);
    transport.emit({ protocolVersion: '1.8.0', type: 'timeline_detail', payload: { requestId: 'd1', agentId: 'other', entries: [row(whole)], onHost: [] } });
    expect(replica.getState().timeline.entries[0]).toMatchObject({ detail: 'host' });
    client.stop();
  });
});
