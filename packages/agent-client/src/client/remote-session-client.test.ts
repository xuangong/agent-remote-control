// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash, webcrypto } from 'node:crypto';
import type {
  AgentSnapshot,
  AgentStreamMessage,
  ClientMessage,
  HistoryPage,
  ProjectedTimelineEntry,
  ResourceBinding,
  ServerMessage,
  TimelineCursor,
  TimelineDirection,
} from '@orchardworks/agent-remote-protocol';

import { AgentReplica } from '../replica/store.js';
import { RemoteSessionClient } from './remote-session-client.js';
import { SessionHandoffScope } from './session-control-extension.js';
import type {
  RemoteAgentTransport,
  RemoteConnection,
  RemoteOperationError,
  RemoteTransportListener,
} from './transport.js';
import { stubBrowserPage } from '../testing/page.js';
const browserPage = stubBrowserPage();
beforeEach(() => browserPage.reset());

const capabilities = {
  history: true,
  sendMessage: true,
  steer: true,
  cancel: true,
  readResource: true,
  interactions: { question: true, planApproval: true, toolApproval: true },
};

function snapshot(): AgentSnapshot {
  return {
    protocolVersion: '1.8.0',
    type: 'agent_snapshot',
    payload: {
      id: 'agent-one', providerId: 'provider-neutral',
      createdAt: '2026-09-02T00:00:00.000Z', updatedAt: '2026-09-02T00:00:01.000Z',
      status: 'idle', activeTurn: null, capabilities, pendingInteractions: [],
      runtimeInfo: { providerId: 'provider-neutral', sessionId: 'session-one', status: 'idle' },
    },
  };
}

function entry(start: number, end: number, text: string): ProjectedTimelineEntry {
  return {
    providerId: 'provider-neutral',
    item: { type: 'assistant_message', text, messageId: 'answer' },
    timestamp: '2026-09-02T00:00:00.000Z',
    seqStart: start, seqEnd: end,
    sourceSeqRanges: [{ startSeq: start, endSeq: end }],
    collapsed: end > start ? ['assistant_merge'] : [],
    resources: [],
  };
}

function page(
  direction: TimelineDirection,
  entries: ProjectedTimelineEntry[],
  options: Partial<HistoryPage['payload']> = {},
): HistoryPage {
  const start = entries[0]?.seqStart ?? 0;
  const end = entries.at(-1)?.seqEnd ?? 0;
  return {
    protocolVersion: '1.8.0', type: 'timeline_page',
    payload: {
      requestId: 'timeline-page', agentId: 'agent-one', direction, epoch: 'epoch-one',
      reset: false, staleCursor: false, gap: false,
      window: { minSeq: start, maxSeq: end, nextSeq: end + 1 },
      startCursor: entries.length ? { epoch: 'epoch-one', seq: start } : null,
      endCursor: entries.length ? { epoch: 'epoch-one', seq: end } : null,
      hasOlder: false, hasNewer: false, entries, error: null,
      ...options,
    },
  };
}

function live(
  seq: number,
  text: string,
  epoch = 'epoch-one',
  resources: ResourceBinding[] = [],
): AgentStreamMessage {
  return {
    protocolVersion: '1.8.0', type: 'agent_stream',
    payload: {
      agentId: 'agent-one', epoch, seq,
      timestamp: `2026-09-02T00:00:0${seq}.000Z`,
      event: {
        type: 'timeline', providerId: 'provider-neutral',
        item: { type: 'assistant_message', text, messageId: 'answer' }, resources,
      },
    },
  };
}

describe('RemoteSessionClient', () => {
  it('reports content synchronization after negotiation while awaiting its snapshot', () => {
    const transport = new FakeTransport();
    const client = new RemoteSessionClient('agent-one', transport, new AgentReplica());
    const statuses: string[] = [];
    client.subscribeStatus(value => statuses.push(value));
    client.start(); transport.open();
    expect(statuses.at(-1)).toBe('connecting');
    transport.emit({ protocolVersion: '1.8.0', type: 'negotiated' });
    expect(statuses.at(-1)).toBe('catching_up');
    client.stop();
  });

  it('makes default request ids that no other client makes, in the characters the Controller accepts', () => {
    const idOf = () => {
      const transport = new FakeTransport();
      const client = connectedClient(transport);
      void client.sendMessage('hello').catch(() => undefined);
      const id = (transport.sent.at(-1) as { payload: { requestId: string } }).payload.requestId;
      client.stop();
      return id;
    };
    const first = idOf(), second = idOf();
    expect(first).toMatch(/^remote-web-[a-z0-9]+-\d+$/);
    expect(first).not.toBe(second);
    expect(second).toMatch(/^[a-zA-Z0-9-]{1,80}$/);
  });

  it.each([undefined, 'immediate', 'next_turn'] as const)('sends %s delivery with the existing message acknowledgement', async (delivery) => {
    const transport = new FakeTransport();
    const client = connectedClient(transport, { requestId: () => 'message-delivery' });
    const text = '  Keep this\nexact text  ';
    try {
      const pending = delivery === undefined ? client.sendMessage(text) : client.sendMessage(text, { delivery });
      expect(transport.sent.at(-1)).toEqual({ protocolVersion: '1.8.0', type: 'send_message', payload: {
        requestId: 'message-delivery', operationId: expect.any(String), agentId: 'agent-one', text, ...(delivery === undefined ? {} : { delivery }),
      } });
      const response = { protocolVersion: '1.8.0', type: 'command_acknowledged', payload: { requestId: 'message-delivery', agentId: 'agent-one', command: 'send_message' } } as const;
      transport.emit(response);
      await expect(pending).resolves.toEqual(response);
    } finally { client.stop(); }
  });

  it('keeps native command execution pending beyond the acknowledgement timeout', async () => {
    vi.useFakeTimers();
    const transport = new FakeTransport();
    const client = connectedClient(transport, { requestId: () => 'long-command', operationTimeoutMs: 10 });
    try {
      const pending = client.executeCommand('native:compact', '');
      let settled = false;
      void pending.then(() => { settled = true; }, () => { settled = true; });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(settled).toBe(false);
      transport.emit({ protocolVersion: '1.8.0', type: 'command_result', payload: { requestId: 'long-command', agentId: 'agent-one', result: { text: 'Native finished' } } });
      await expect(pending).resolves.toEqual({ text: 'Native finished' });
    } finally { client.stop(); vi.useRealTimers(); }
  });

  it.each(['disconnect', 'stop'] as const)('cleans up long command execution on %s', async (ending) => {
    const transport = new FakeTransport();
    const client = connectedClient(transport, { requestId: () => 'native-execution' });
    const pending = client.executeCommand('native:ask', '');
    if (ending === 'disconnect') transport.disconnect();
    else client.stop();
    await expect(pending).rejects.toMatchObject({ code: ending === 'disconnect' ? 'connection_disconnected' : 'operation_stopped', requestId: 'native-execution' });
    client.start();
    transport.open();
    const retry = client.executeCommand('native:ask', '');
    transport.emit({ protocolVersion: '1.8.0', type: 'command_result', payload: { requestId: 'native-execution', agentId: 'agent-one', result: { text: 'New execution' } } });
    await expect(retry).resolves.toEqual({ text: 'New execution' });
    client.stop();
  });

  it('correlates native command discovery and execution results', async () => {
    const transport = new FakeTransport();
    const client = new RemoteSessionClient('agent-one', transport, new AgentReplica());
    client.start();
    transport.open();
    const listed = client.listCommands();
    const request = transport.sent.at(-1)!;
    expect(request.type).toBe('list_commands');
    if (request.type !== 'list_commands') throw new Error('Expected list');
    const commands = [{ id: 'native:go', name: 'go', description: 'Native', kind: 'command' as const }];
    transport.emit({ protocolVersion: '1.8.0', type: 'command_list', payload: { ...request.payload, commands } });
    await expect(listed).resolves.toEqual(commands);
    const executed = client.executeCommand('native:go', 'args');
    const run = transport.sent.at(-1)!;
    if (run.type !== 'execute_command') throw new Error('Expected execute');
    transport.emit({ protocolVersion: '1.8.0', type: 'command_result', payload: { requestId: run.payload.requestId, agentId: 'agent-one', result: { text: 'Done' } } });
    await expect(executed).resolves.toEqual({ text: 'Done' });
    client.stop();
  });
  it('correlates planning acknowledgement without optimistically changing authoritative state', async () => {
    const transport = new FakeTransport();
    const replica = new AgentReplica();
    replica.applySnapshot({ ...snapshot(), payload: { ...snapshot().payload, runtimeInfo: { ...snapshot().payload.runtimeInfo, planning: { active: false } } } });
    const client = new RemoteSessionClient('agent-one', transport, replica, { requestId: () => 'planning-one' });
    client.start();
    transport.open();
    const pending = client.setPlanning(true);
    expect(transport.sent.at(-1)).toEqual({ protocolVersion: '1.8.0', type: 'set_planning', payload: { requestId: 'planning-one', operationId: expect.any(String), agentId: 'agent-one', active: true } });
    const acknowledgement = { protocolVersion: '1.8.0', type: 'command_acknowledged', payload: { requestId: 'planning-one', agentId: 'agent-one', command: 'set_planning' } } as const;
    transport.emit(acknowledgement);
    await expect(pending).resolves.toEqual(acknowledgement);
    expect(replica.getState().agent?.runtimeInfo.planning).toEqual({ active: false });
    client.stop();
  });

  it.each([[1, [10, 20, 25, 25]], [0, [5, 10, 12.5, 12.5]]])('uses capped exponential reconnect delays spread by jitter %s through an injectable scheduler', (jitter, delays) => {
    const transport = new FakeTransport();
    const scheduled: Array<{ delayMs: number; run: () => void; cancel: () => void }> = [];
    const client = new RemoteSessionClient('agent-one', transport, new AgentReplica(), {
      reconnectInitialDelayMs: 10,
      reconnectMaxDelayMs: 25,
      reconnectJitter: () => jitter,
      scheduleReconnect(delayMs, reconnect) {
        let cancelled = false;
        const task = {
          delayMs,
          run: () => { if (!cancelled) reconnect(); },
          cancel: () => { cancelled = true; },
        };
        scheduled.push(task);
        return task.cancel;
      },
    });

    client.start();
    for (let attempt = 0; attempt < 4; attempt += 1) {
      transport.disconnect();
      expect(transport.connections).toBe(attempt + 1);
      scheduled[attempt]?.run();
    }

    expect(scheduled.map(({ delayMs }) => delayMs)).toEqual(delays);
    expect(transport.connections).toBe(5);
    client.stop();
  });

  it('uses subscription acknowledgement as the barrier before tail catch-up and live convergence', async () => {
    const transport = new FakeTransport();
    const replica = new AgentReplica();
    const client = new RemoteSessionClient('agent-one', transport, replica);
    const ready: string[] = [];
    client.subscribeStatus((status) => ready.push(status));

    client.start();
    transport.open();
    expect(transport.sent.map(({ type }) => type)).toEqual(['negotiate']);
    transport.emit({ protocolVersion: '1.8.0', type: 'negotiated' });
    transport.emit(snapshot());
    expect(transport.sent.map(({ type }) => type)).toEqual(['negotiate', 'timeline_subscription']);
    expect(transport.timelineRequests).toEqual([]);

    transport.emit({
      protocolVersion: '1.8.0', type: 'timeline_subscribed',
      payload: { requestId: transport.sent[1]?.payload.requestId as string, agentIds: ['agent-one'] },
    });
    expect(transport.timelineRequests).toMatchObject([{ direction: 'tail', cursor: undefined }]);
    transport.emit(live(2, 'B'));
    expect(replica.getState().timeline.entries).toEqual([]);

    transport.resolveTimeline(page('tail', [entry(1, 2, 'AB')], {
      window: { minSeq: 1, maxSeq: 2, nextSeq: 3 },
    }));
    await transport.settle();

    expect(replica.getState().timeline.entries[0]?.item).toMatchObject({ text: 'AB' });
    expect(replica.getState().timeline.pendingLive).toEqual([]);
    expect(ready.at(-1)).toBe('ready');
  });

  it('reconnects automatically when the initial Timeline catch-up fails', async () => {
    const transport = new FakeTransport();
    const replica = new AgentReplica();
    const client = new RemoteSessionClient('agent-one', transport, replica, {
      scheduleReconnect: scheduleReconnectImmediately,
    });
    const statuses: string[] = [];
    client.subscribeStatus((status) => statuses.push(status));

    client.start();
    transport.open();
    transport.emit({ protocolVersion: '1.8.0', type: 'negotiated' });
    transport.emit(snapshot());
    transport.emit({
      protocolVersion: '1.8.0', type: 'timeline_subscribed',
      payload: { requestId: transport.sent.at(-1)?.payload.requestId as string, agentIds: ['agent-one'] },
    });
    transport.emit(live(2, 'B'));
    expect(replica.getState().timeline.pendingLive).toHaveLength(1);

    transport.rejectTimeline(new Error('transient Timeline failure'));
    await transport.settle();

    expect(transport.connections).toBe(2);
    expect(transport.closedConnections).toBe(1);
    transport.open();
    transport.emit({ protocolVersion: '1.8.0', type: 'negotiated' });
    transport.emit(snapshot());
    transport.emit({
      protocolVersion: '1.8.0', type: 'timeline_subscribed',
      payload: { requestId: transport.sent.at(-1)?.payload.requestId as string, agentIds: ['agent-one'] },
    });
    expect(transport.timelineRequests).toHaveLength(2);

    transport.resolveTimeline(page('tail', [entry(1, 1, 'A')]));
    await transport.settle();

    expect(replica.getState().timeline).toMatchObject({ initialized: true, pendingLive: [] });
    expect(replica.getState().timeline.entries[0]?.item).toMatchObject({ text: 'AB' });
    expect(statuses.at(-1)).toBe('ready');
  });

  it('rejects in-flight operations before recovery replaces the active connection', async () => {
    const transport = new FakeTransport();
    const client = new RemoteSessionClient('agent-one', transport, new AgentReplica(), {
      requestId: () => 'recovery-operation',
      operationTimeoutMs: 1_000,
      scheduleReconnect: scheduleReconnectImmediately,
    });
    client.start();
    transport.open();
    transport.emit({ protocolVersion: '1.8.0', type: 'negotiated' });
    transport.emit(snapshot());
    transport.emit({
      protocolVersion: '1.8.0', type: 'timeline_subscribed',
      payload: { requestId: transport.sent.at(-1)?.payload.requestId as string, agentIds: ['agent-one'] },
    });
    const pending = client.sendMessage('Reject this when recovery restarts.');

    transport.rejectTimeline(new Error('transient Timeline failure'));
    await transport.settle();

    await expect(pending).rejects.toMatchObject<Partial<RemoteOperationError>>({
      code: 'connection_disconnected', recoverable: true, requestId: 'recovery-operation',
    });
    expect(transport.connections).toBe(2);
  });

  it('cancels a catch-up restart when the client is stopped from the failure notification', async () => {
    const transport = new FakeTransport();
    const replica = new AgentReplica();
    const client = new RemoteSessionClient('agent-one', transport, replica, {
      scheduleReconnect: scheduleReconnectImmediately,
    });
    const statuses: string[] = [];
    client.subscribeStatus((status) => {
      statuses.push(status);
      if (status === 'disconnected') client.stop();
    });
    client.start();
    transport.open();
    transport.emit({ protocolVersion: '1.8.0', type: 'negotiated' });
    transport.emit(snapshot());
    transport.emit({
      protocolVersion: '1.8.0', type: 'timeline_subscribed',
      payload: { requestId: transport.sent.at(-1)?.payload.requestId as string, agentIds: ['agent-one'] },
    });

    transport.rejectTimeline(new Error('transient Timeline failure'));
    await transport.settle();

    expect(transport.connections).toBe(1);
    expect(transport.closedConnections).toBe(1);
    expect(statuses.at(-1)).toBe('idle');
  });

  it('requests missing history after a forward gap and drains the held live head', async () => {
    const transport = new FakeTransport();
    const replica = new AgentReplica();
    const client = new RemoteSessionClient('agent-one', transport, replica);
    client.start();
    transport.open();
    transport.emit({ protocolVersion: '1.8.0', type: 'negotiated' });
    transport.emit(snapshot());
    transport.emit({
      protocolVersion: '1.8.0', type: 'timeline_subscribed',
      payload: { requestId: transport.sent[1]?.payload.requestId as string, agentIds: ['agent-one'] },
    });
    transport.resolveTimeline(page('tail', [entry(1, 2, 'AB')], {
      window: { minSeq: 1, maxSeq: 2, nextSeq: 3 },
    }));
    await transport.settle();

    transport.emit(live(4, 'D'));
    expect(transport.timelineRequests.at(-1)).toMatchObject({
      direction: 'after', cursor: { epoch: 'epoch-one', seq: 2 },
    });
    transport.resolveTimeline(page('after', [entry(1, 3, 'ABC')], {
      window: { minSeq: 1, maxSeq: 4, nextSeq: 5 },
      endCursor: { epoch: 'epoch-one', seq: 3 }, hasNewer: true,
    }));
    await transport.settle();

    expect(replica.getState().timeline.entries[0]?.item).toMatchObject({ text: 'ABCD' });
    expect(replica.getState().timeline.nextSeq).toBe(5);
  });

  it('stops reconnecting when the Relay permanently refuses the session and retries once the page resumes', async () => {
    const transport = new FakeTransport();
    const replica = new AgentReplica();
    const client = new RemoteSessionClient('agent-one', transport, replica, { scheduleReconnect: scheduleReconnectImmediately });
    const statuses: string[] = [];
    client.subscribeStatus(status => statuses.push(status));
    client.start();
    const reason = 'This session is controlled by another native client. Take control to interrupt it and resume here.';
    transport.disconnect({ permanent: true, reason });
    await transport.settle();
    expect(transport.connections).toBe(1);
    expect(client.getSessionState().connection).toBe('unavailable');
    expect(replica.getState().diagnostics.at(-1)).toEqual({ code: 'session_unavailable', message: reason, recoverable: false });
    browserPage.window.dispatchEvent(new Event('online'));
    await transport.settle();
    expect(transport.connections).toBe(2);
    expect(statuses.at(-1)).toBe('connecting');
    transport.disconnect();
    await transport.settle();
    expect(transport.connections).toBe(3);
    client.stop();
  });

  it('checks a session another native client holds again while it is shown, quietly, and comes back once that client is gone', async () => {
    const transport = new FakeTransport();
    const replica = new AgentReplica();
    const checks: Array<{ delayMs: number; run: () => void }> = [];
    const client = new RemoteSessionClient('agent-one', transport, replica, { scheduleReconnect: (delayMs, run) => { checks.push({ delayMs, run }); return () => {}; } });
    const statuses: string[] = [];
    client.subscribeStatus(status => statuses.push(status));
    client.start();
    const reason = 'This session is controlled by another native client. Take control to interrupt it and resume here.';
    transport.disconnect({ permanent: true, owned: true, reason });
    await transport.settle();
    expect(client.getSessionState().connection).toBe('unavailable');
    expect(checks.map(check => check.delayMs)).toEqual([2_000]);
    // The client still holds the session: the check finds it, the page stays as it was and says nothing new.
    checks.shift()!.run();
    expect(transport.connections).toBe(2);
    transport.disconnect({ permanent: true, owned: true, reason });
    await transport.settle();
    expect(statuses).toEqual(['idle', 'connecting', 'unavailable']);
    expect(replica.getState().diagnostics.filter(diagnostic => diagnostic.code === 'session_unavailable')).toHaveLength(1);
    // A session the page does not show is not checked until it is shown.
    client.setActive(false);
    checks.shift()!.run();
    expect(transport.connections).toBe(2);
    client.setActive(true);
    checks.shift()!.run();
    expect(transport.connections).toBe(3);
    // That client ended: the Relay admits the session and the page is live again.
    transport.open();
    transport.emit({ protocolVersion: '1.8.0', type: 'negotiated' });
    expect(statuses.at(-1)).toBe('catching_up');
    client.stop();
  });

  it('reconnects from the retained cursor and keeps the existing Timeline during Snapshot refresh', async () => {
    const transport = new FakeTransport();
    const replica = new AgentReplica();
    const client = new RemoteSessionClient('agent-one', transport, replica, {
      scheduleReconnect: scheduleReconnectImmediately,
    });
    client.start();
    transport.open();
    transport.emit({ protocolVersion: '1.8.0', type: 'negotiated' });
    transport.emit(snapshot());
    transport.emit({
      protocolVersion: '1.8.0', type: 'timeline_subscribed',
      payload: { requestId: transport.sent[1]?.payload.requestId as string, agentIds: ['agent-one'] },
    });
    transport.resolveTimeline(page('tail', [entry(1, 2, 'AB')], {
      window: { minSeq: 1, maxSeq: 2, nextSeq: 3 },
    }));
    await transport.settle();

    transport.disconnect();
    await transport.settle();
    expect(transport.connections).toBe(2);
    transport.open();
    transport.emit({ protocolVersion: '1.8.0', type: 'negotiated' });
    transport.emit(snapshot());
    expect(replica.getState().timeline.entries[0]?.item).toMatchObject({ text: 'AB' });
    const subscribe = transport.sent.at(-1);
    transport.emit({
      protocolVersion: '1.8.0', type: 'timeline_subscribed',
      payload: { requestId: subscribe?.payload.requestId as string, agentIds: ['agent-one'] },
    });

    expect(transport.timelineRequests.at(-1)).toEqual({
      direction: 'after', cursor: { epoch: 'epoch-one', seq: 2 },
    });
  });

  it('follows every after page before declaring reconnect catch-up ready', async () => {
    const transport = new FakeTransport();
    const replica = new AgentReplica();
    const client = new RemoteSessionClient('agent-one', transport, replica, {
      historyPageSize: 1,
      scheduleReconnect: scheduleReconnectImmediately,
    });
    const statuses: string[] = [];
    client.subscribeStatus((status) => statuses.push(status));
    client.start();
    transport.open();
    transport.emit({ protocolVersion: '1.8.0', type: 'negotiated' });
    transport.emit(snapshot());
    transport.emit({
      protocolVersion: '1.8.0', type: 'timeline_subscribed',
      payload: { requestId: transport.sent.at(-1)?.payload.requestId as string, agentIds: ['agent-one'] },
    });
    transport.resolveTimeline(page('tail', [entry(1, 1, 'A')]));
    await transport.settle();

    transport.disconnect();
    await transport.settle();
    transport.open();
    transport.emit({ protocolVersion: '1.8.0', type: 'negotiated' });
    transport.emit(snapshot());
    transport.emit({
      protocolVersion: '1.8.0', type: 'timeline_subscribed',
      payload: { requestId: transport.sent.at(-1)?.payload.requestId as string, agentIds: ['agent-one'] },
    });
    expect(transport.timelineRequests.at(-1)).toEqual({
      direction: 'after', cursor: { epoch: 'epoch-one', seq: 1 },
    });

    transport.resolveTimeline(page('after', [entry(2, 2, 'B')], {
      window: { minSeq: 1, maxSeq: 3, nextSeq: 4 },
      hasNewer: true,
    }));
    await transport.settle();

    expect(transport.timelineRequests.at(-1)).toEqual({
      direction: 'after', cursor: { epoch: 'epoch-one', seq: 2 },
    });
    expect(statuses.at(-1)).toBe('catching_up');

    transport.resolveTimeline(page('after', [entry(3, 3, 'C')], {
      window: { minSeq: 1, maxSeq: 3, nextSeq: 4 },
    }));
    await transport.settle();

    expect(replica.getState().timeline.entries.map(({ seqStart, seqEnd }) => [seqStart, seqEnd])).toEqual([
      [1, 1], [2, 2], [3, 3],
    ]);
    expect(replica.getState().timeline.nextSeq).toBe(4);
    expect(statuses.at(-1)).toBe('ready');
  });

  it.each([
    ['missing', null],
    ['unchanged', { epoch: 'epoch-one', seq: 1 }],
    ['backward', { epoch: 'epoch-one', seq: 0 }],
    ['wrong-epoch', { epoch: 'epoch-two', seq: 2 }],
  ] as const)('rejects a %s after-page cursor instead of looping', async (_case, endCursor) => {
    const transport = new FakeTransport();
    const replica = new AgentReplica();
    const client = new RemoteSessionClient('agent-one', transport, replica, {
      historyPageSize: 1,
      scheduleReconnect: scheduleReconnectImmediately,
    });
    client.start();
    transport.open();
    transport.emit({ protocolVersion: '1.8.0', type: 'negotiated' });
    transport.emit(snapshot());
    transport.emit({
      protocolVersion: '1.8.0', type: 'timeline_subscribed',
      payload: { requestId: transport.sent.at(-1)?.payload.requestId as string, agentIds: ['agent-one'] },
    });
    transport.resolveTimeline(page('tail', [entry(1, 1, 'A')]));
    await transport.settle();

    transport.emit(live(3, 'C'));
    transport.resolveTimeline(page('after', [entry(2, 2, 'B')], {
      window: { minSeq: 1, maxSeq: 3, nextSeq: 4 },
      endCursor,
      hasNewer: true,
    }));
    await transport.settle();

    expect(replica.getState().diagnostics.at(-1)).toEqual({
      code: 'timeline_recovery_failed', message: 'Timeline recovery failed.', recoverable: true,
    });
    expect(transport.connections).toBe(2);
    expect(transport.timelineRequests).toHaveLength(2);
  });

  it('reconnects when a later after page fails', async () => {
    const transport = new FakeTransport();
    const replica = new AgentReplica();
    const client = new RemoteSessionClient('agent-one', transport, replica, {
      historyPageSize: 1,
      scheduleReconnect: scheduleReconnectImmediately,
    });
    client.start();
    transport.open();
    transport.emit({ protocolVersion: '1.8.0', type: 'negotiated' });
    transport.emit(snapshot());
    transport.emit({
      protocolVersion: '1.8.0', type: 'timeline_subscribed',
      payload: { requestId: transport.sent.at(-1)?.payload.requestId as string, agentIds: ['agent-one'] },
    });
    transport.resolveTimeline(page('tail', [entry(1, 1, 'A')]));
    await transport.settle();

    transport.emit(live(3, 'C'));
    transport.resolveTimeline(page('after', [entry(2, 2, 'B')], {
      window: { minSeq: 1, maxSeq: 3, nextSeq: 4 },
      hasNewer: true,
    }));
    await transport.settle();
    expect(transport.timelineRequests.at(-1)).toEqual({
      direction: 'after', cursor: { epoch: 'epoch-one', seq: 2 },
    });

    transport.rejectTimeline(new Error('later Timeline failure'));
    await transport.settle();

    expect(replica.getState().diagnostics.at(-1)?.code).toBe('timeline_recovery_failed');
    expect(transport.connections).toBe(2);
  });

  it('ignores a later after page when stop supersedes the catch-up chain', async () => {
    const transport = new FakeTransport();
    const replica = new AgentReplica();
    const client = new RemoteSessionClient('agent-one', transport, replica, {
      historyPageSize: 1,
      scheduleReconnect: scheduleReconnectImmediately,
    });
    const statuses: string[] = [];
    client.subscribeStatus((status) => statuses.push(status));
    client.start();
    transport.open();
    transport.emit({ protocolVersion: '1.8.0', type: 'negotiated' });
    transport.emit(snapshot());
    transport.emit({
      protocolVersion: '1.8.0', type: 'timeline_subscribed',
      payload: { requestId: transport.sent.at(-1)?.payload.requestId as string, agentIds: ['agent-one'] },
    });
    transport.resolveTimeline(page('tail', [entry(1, 1, 'A')]));
    await transport.settle();

    transport.disconnect();
    await transport.settle();
    transport.open();
    transport.emit({ protocolVersion: '1.8.0', type: 'negotiated' });
    transport.emit(snapshot());
    transport.emit({
      protocolVersion: '1.8.0', type: 'timeline_subscribed',
      payload: { requestId: transport.sent.at(-1)?.payload.requestId as string, agentIds: ['agent-one'] },
    });
    transport.resolveTimeline(page('after', [entry(2, 2, 'B')], {
      window: { minSeq: 1, maxSeq: 3, nextSeq: 4 },
      hasNewer: true,
    }));
    await transport.settle();
    expect(transport.timelineRequests.at(-1)?.cursor).toEqual({ epoch: 'epoch-one', seq: 2 });

    client.stop();
    transport.resolveTimeline(page('after', [entry(3, 3, 'C')], {
      window: { minSeq: 1, maxSeq: 3, nextSeq: 4 },
    }));
    await transport.settle();

    expect(replica.getState().timeline.entries.map(({ seqStart }) => seqStart)).toEqual([1, 2]);
    expect(replica.getState().diagnostics).toEqual([]);
    expect(transport.connections).toBe(2);
    expect(statuses.at(-1)).toBe('idle');
  });

  it('supersedes a multi-page after fetch when the relay replaces the Timeline epoch', async () => {
    const transport = new FakeTransport();
    const replica = new AgentReplica();
    const client = new RemoteSessionClient('agent-one', transport, replica, {
      historyPageSize: 1,
      scheduleReconnect: scheduleReconnectImmediately,
    });
    client.start();
    transport.open();
    transport.emit({ protocolVersion: '1.8.0', type: 'negotiated' });
    transport.emit(snapshot());
    transport.emit({
      protocolVersion: '1.8.0', type: 'timeline_subscribed',
      payload: { requestId: transport.sent[1]?.payload.requestId as string, agentIds: ['agent-one'] },
    });
    transport.resolveTimeline(page('tail', [entry(1, 1, 'A')]));
    await transport.settle();

    transport.disconnect();
    await transport.settle();
    transport.open();
    transport.emit({ protocolVersion: '1.8.0', type: 'negotiated' });
    transport.emit(snapshot());
    transport.emit({
      protocolVersion: '1.8.0', type: 'timeline_subscribed',
      payload: { requestId: transport.sent.at(-1)?.payload.requestId as string, agentIds: ['agent-one'] },
    });
    transport.resolveTimeline(page('after', [entry(2, 2, 'B')], {
      window: { minSeq: 1, maxSeq: 3, nextSeq: 4 },
      hasNewer: true,
    }));
    await transport.settle();
    expect(transport.timelineRequests.at(-1)?.cursor).toEqual({ epoch: 'epoch-one', seq: 2 });

    transport.emit({
      protocolVersion: '1.8.0', type: 'timeline_replacement',
      payload: { agentId: 'agent-one', epoch: 'epoch-two' },
    });

    expect(transport.timelineRequests.at(-1)).toEqual({ direction: 'tail', cursor: undefined });
    // The rows stay on screen until the tail of the new epoch is read.
    expect(replica.getState().timeline).toMatchObject({ epoch: 'epoch-one', pendingEpoch: 'epoch-two' });
    expect(replica.getState().timeline.entries).toHaveLength(2);

    transport.resolveTimeline(page('after', [entry(3, 3, 'C')], {
      window: { minSeq: 1, maxSeq: 3, nextSeq: 4 },
    }));
    await transport.settle();
    expect(replica.getState().timeline).toMatchObject({ epoch: 'epoch-one', pendingEpoch: 'epoch-two' });
    expect(replica.getState().timeline.entries).toHaveLength(2);
    expect(transport.connections).toBe(2);

    transport.resolveTimeline(page('tail', [], { epoch: 'epoch-two' }));
    await transport.settle();
    expect(replica.getState().timeline).toMatchObject({ epoch: 'epoch-two', initialized: true, entries: [] });
  });

  it('applies pushed resource replacement and terminal metadata without polling', async () => {
    const transport = new FakeTransport();
    const replica = new AgentReplica();
    const client = new RemoteSessionClient('agent-one', transport, replica);
    client.start();
    transport.open();
    transport.emit({ protocolVersion: '1.8.0', type: 'negotiated' });
    transport.emit(snapshot());
    transport.emit({
      protocolVersion: '1.8.0', type: 'timeline_subscribed',
      payload: { requestId: transport.sent[1]?.payload.requestId as string, agentIds: ['agent-one'] },
    });
    transport.resolveTimeline(page('tail', []));
    await transport.settle();

    const provisional = { locator: 'output.png', resourceId: 'resource-provisional', status: 'pending' as const };
    const replacement = { locator: 'output.png', resourceId: 'resource-canonical', status: 'pending' as const };
    const sentBeforePush = transport.sent.length;
    transport.emit(live(1, 'Generated output', 'epoch-one', [provisional]));
    transport.emit({
      protocolVersion: '1.8.0', type: 'timeline_resource_binding_replaced',
      payload: {
        agentId: 'agent-one', epoch: 'epoch-one', seq: 1,
        previous: provisional, replacement,
      },
    });
    transport.emit({
      protocolVersion: '1.8.0', type: 'resource_update',
      payload: {
        agentId: 'agent-one', resourceId: replacement.resourceId,
        state: { status: 'available', mediaType: 'image/png', byteLength: 42, sha256: 'canonical-digest' },
      },
    });

    expect(replica.getState().timeline.entries[0]?.resources).toEqual([{
      ...replacement, status: 'available',
    }]);
    expect(replica.getState().resources[replacement.resourceId]).toEqual({
      status: 'available', mediaType: 'image/png', byteLength: 42, sha256: 'canonical-digest',
    });
    expect(transport.sent).toHaveLength(sentBeforePush);
  });

  it('requests authorized bytes on demand and stores the correlated resource response', () => {
    const transport = new FakeTransport();
    const replica = new AgentReplica();
    const client = new RemoteSessionClient('agent-one', transport, replica, {
      requestId: () => 'resource-read',
    });
    client.start();
    transport.open();

    client.requestResource('resource-one');
    expect(transport.sent.at(-1)).toEqual({
      protocolVersion: '1.8.0', type: 'resource_request',
      payload: { requestId: 'resource-read', agentId: 'agent-one', resourceId: 'resource-one' },
    });

    transport.emit({
      protocolVersion: '1.8.0', type: 'resource_response',
      payload: {
        requestId: 'resource-read', agentId: 'agent-one', resourceId: 'resource-one',
        state: {
          status: 'available', mediaType: 'image/png', byteLength: 4,
          sha256: 'canonical-digest', contentBase64: 'AAAA',
        },
      },
    });
    expect(replica.getState().resources['resource-one']).toMatchObject({
      status: 'available', contentBase64: 'AAAA',
    });
  });

  it('reads part of a Host media file and keeps none of it in the replica', async () => {
    const transport = new FakeTransport();
    const replica = new AgentReplica();
    const client = new RemoteSessionClient('agent-one', transport, replica, { requestId: () => 'range-read' });
    client.start(); transport.open();
    const before = replica.getState();
    const pending = client.readResourceRange('./film.mp4', undefined, 4096, 1024);
    expect(transport.sent.at(-1)).toEqual({ protocolVersion: '1.8.0', type: 'resource_range_request',
      payload: { requestId: 'range-read', agentId: 'agent-one', locator: './film.mp4', offset: 4096, length: 1024 } });
    const state = { status: 'available' as const, mediaType: 'video/mp4', byteLength: 100_000_000, version: 'v1', offset: 4096, contentBase64: 'AAAA' };
    transport.emit({ protocolVersion: '1.8.0', type: 'resource_range_response', payload: { requestId: 'range-read', agentId: 'agent-one', state } });
    await expect(pending).resolves.toEqual(state);
    expect(replica.getState().resources).toEqual(before.resources);
  });

  it('resolves a Markdown locator with its source document before requesting bytes', async () => {
    const transport = new FakeTransport();
    const replica = new AgentReplica();
    const client = new RemoteSessionClient('agent-one', transport, replica, { requestId: () => 'resource-resolve' });
    client.start(); transport.open();
    const pending = client.resolveResource('./images/result.png', '/workspace/docs/report.md');
    expect(transport.sent.at(-1)).toEqual({
      protocolVersion: '1.8.0', type: 'resource_resolve_request',
      payload: {
        requestId: 'resource-resolve', agentId: 'agent-one', locator: './images/result.png',
        sourceLocator: '/workspace/docs/report.md',
      },
    });
    const response = {
      protocolVersion: '1.8.0' as const, type: 'resource_resolve_response' as const,
      payload: {
        requestId: 'resource-resolve', agentId: 'agent-one',
        binding: { locator: './images/result.png', resourceId: 'resource-one', status: 'available' as const },
        state: { status: 'available' as const, mediaType: 'image/png', byteLength: 300, sha256: 'image-digest', imageDimensions: { width: 800, height: 600 } },
      },
    };
    transport.emit(response);
    await expect(pending).resolves.toEqual(response.payload.binding);
    expect(replica.getState().resources['resource-one']).toMatchObject({ imageDimensions: { width: 800, height: 600 } });
    expect(replica.getState().resources['resource-one']).not.toHaveProperty('contentBase64');
    replica.applyResource({ protocolVersion: '1.8.0', type: 'resource_response', payload: {
      requestId: 'bytes', agentId: 'agent-one', resourceId: 'resource-one',
      state: { ...response.payload.state, contentBase64: 'AAAA' },
    } });
    transport.emit(response);
    expect(replica.getState().resources['resource-one']).toMatchObject({ contentBase64: 'AAAA', imageDimensions: { width: 800, height: 600 } });
  });

  it('resolves a command only after its matching acknowledgement', async () => {
    const transport = new FakeTransport();
    const client = connectedClient(transport, { requestId: () => 'send-one' });
    const acknowledgement = {
      protocolVersion: '1.8.0' as const,
      type: 'command_acknowledged' as const,
      payload: { requestId: 'send-one', agentId: 'agent-one', command: 'send_message' as const },
    };
    const pending = client.sendMessage('Continue.');
    let settled = false;
    void pending.then(() => { settled = true; });

    transport.emit({
      ...acknowledgement,
      payload: { ...acknowledgement.payload, requestId: 'another-command' },
    });
    await transport.settle();
    expect(settled).toBe(false);

    transport.emit(acknowledgement);
    await expect(pending).resolves.toEqual(acknowledgement);
  });

  it('rejects the matching operation when the relay reports a protocol error', async () => {
    const transport = new FakeTransport();
    const client = connectedClient(transport, { requestId: () => 'steer-one' });
    const pending = client.steer('Use the new target.');

    transport.emit({
      protocolVersion: '1.8.0',
      type: 'protocol_error',
      payload: {
        requestId: 'steer-one', code: 'unsupported_command',
        message: 'Steering is unavailable.', recoverable: true,
      },
    });

    await expect(pending).rejects.toMatchObject<Partial<RemoteOperationError>>({
      name: 'RemoteOperationError', code: 'unsupported_command',
      message: 'Steering is unavailable.', recoverable: true, requestId: 'steer-one',
    });
  });

  it('applies the interaction resolution independently and resolves submission from its acknowledgement', async () => {
    const transport = new FakeTransport();
    const replica = new AgentReplica();
    const client = new RemoteSessionClient('agent-one', transport, replica);
    client.start();
    transport.open();
    transport.emit({
      protocolVersion: '1.8.0', type: 'interaction_requested',
      payload: {
        agentId: 'agent-one',
        request: { kind: 'plan_approval', requestId: 'interaction-one', plan: 'Check the evidence.', allowedActions: ['approve'] },
      },
    });
    const pending = client.respondToInteraction('interaction-one', { kind: 'plan_approval', action: 'approve' });
    const resolution = {
      protocolVersion: '1.8.0' as const,
      type: 'interaction_resolved' as const,
      payload: {
        agentId: 'agent-one', requestId: 'interaction-one',
        response: { kind: 'plan_approval' as const, action: 'approve' as const },
      },
    };

    transport.emit(resolution);
    expect(replica.getState().pendingInteractions).toEqual([]);
    const submission = transport.sent.at(-1);
    if (submission?.type !== 'interaction_response') throw new Error('Expected interaction response');
    const acknowledgement = { protocolVersion: '1.8.0' as const, type: 'command_acknowledged' as const,
      payload: { agentId: 'agent-one', requestId: submission.payload.submissionId, command: 'interaction_response' as const } };
    transport.emit(acknowledgement);
    await expect(pending).resolves.toEqual(acknowledgement);
  });

  it('takes a question from the update alone, accepts the answer, and drops the question with the next update', async () => {
    const transport = new FakeTransport();
    const replica = new AgentReplica();
    const client = new RemoteSessionClient('agent-one', transport, replica);
    client.start();
    transport.open();
    const base = snapshot().payload;
    const request = { kind: 'plan_approval' as const, requestId: 'interaction-one', plan: 'Check the evidence.', allowedActions: ['approve' as const] };
    transport.emit({ protocolVersion: '1.8.0', type: 'agent_update', payload: { ...base, pendingInteractions: [request] } });
    expect(replica.getState().pendingInteractions.map(value => value.requestId)).toEqual(['interaction-one']);

    const pending = client.respondToInteraction('interaction-one', { kind: 'plan_approval', action: 'approve' });
    const submission = transport.sent.at(-1);
    if (submission?.type !== 'interaction_response') throw new Error('Expected interaction response');
    const acknowledgement = { protocolVersion: '1.8.0' as const, type: 'command_acknowledged' as const,
      payload: { agentId: 'agent-one', requestId: submission.payload.submissionId, command: 'interaction_response' as const } };
    transport.emit(acknowledgement);
    await expect(pending).resolves.toEqual(acknowledgement);

    transport.emit({ protocolVersion: '1.8.0', type: 'agent_update', payload: { ...base, updatedAt: '2026-09-02T00:00:02.000Z', pendingInteractions: [] } });
    expect(replica.getState().pendingInteractions).toEqual([]);
  });

  it('invalidates an interaction locally while keeping submission correlation independent', async () => {
    const transport = new FakeTransport();
    const replica = new AgentReplica();
    const client = new RemoteSessionClient('agent-one', transport, replica);
    client.start();
    transport.open();
    transport.emit({
      protocolVersion: '1.8.0', type: 'interaction_requested',
      payload: {
        agentId: 'agent-one',
        request: { kind: 'plan_approval', requestId: 'interaction-one', plan: 'Check the evidence.', allowedActions: ['approve'] },
      },
    });
    const timeline = replica.getState().timeline;
    const pending = client.respondToInteraction('interaction-one', { kind: 'plan_approval', action: 'approve' });

    transport.emit({
      protocolVersion: '1.8.0', type: 'interaction_invalidated',
      payload: {
        agentId: 'agent-one', requestId: 'interaction-one',
        reason: 'connection_replaced', turnId: 'turn-one',
      },
    });

    expect(replica.getState().pendingInteractions).toEqual([]);
    expect(replica.getState().timeline).toBe(timeline);
    const submission = transport.sent.at(-1);
    if (submission?.type !== 'interaction_response') throw new Error('Expected interaction response');
    const acknowledgement = { protocolVersion: '1.8.0' as const, type: 'command_acknowledged' as const,
      payload: { agentId: 'agent-one', requestId: submission.payload.submissionId, command: 'interaction_response' as const } };
    transport.emit(acknowledgement);
    await expect(pending).resolves.toEqual(acknowledgement);
  });

  it('does not reject an unrelated transport operation whose ID matches an invalidated interaction', async () => {
    const transport = new FakeTransport();
    const client = connectedClient(transport, { requestId: () => 'native-approval' });
    const command = client.sendMessage('Continue independently.');
    let settled = false;
    void command.then(() => { settled = true; }, () => { settled = true; });
    transport.emit({
      protocolVersion: '1.8.0', type: 'interaction_requested',
      payload: { agentId: 'agent-one', request: {
        kind: 'plan_approval', requestId: 'native-approval', plan: 'Check.', allowedActions: ['approve'],
      } },
    });

    transport.emit({
      protocolVersion: '1.8.0', type: 'interaction_invalidated',
      payload: { agentId: 'agent-one', requestId: 'native-approval', reason: 'connection_replaced' },
    });
    await transport.settle();
    expect(settled).toBe(false);

    const acknowledgement = { protocolVersion: '1.8.0' as const, type: 'command_acknowledged' as const,
      payload: { requestId: 'native-approval', agentId: 'agent-one', command: 'send_message' as const } };
    transport.emit(acknowledgement);
    await expect(command).resolves.toEqual(acknowledgement);
  });

  it('rejects stale interaction submissions before a delayed resolution can acknowledge them', async () => {
    const transport = new FakeTransport();
    const client = connectedClient(transport);
    const result = client.respondToInteraction('already-resolved', { kind: 'plan_approval', action: 'approve' });
    transport.emit({
      protocolVersion: '1.8.0', type: 'interaction_resolved',
      payload: { agentId: 'agent-one', requestId: 'already-resolved', response: { kind: 'plan_approval', action: 'approve' } },
    });
    await expect(result).rejects.toMatchObject({ code: 'stale_interaction', requestId: 'already-resolved' });
  });

  it('applies the resource response before resolving its operation', async () => {
    const transport = new FakeTransport();
    const replica = new AgentReplica();
    const client = new RemoteSessionClient('agent-one', transport, replica, { requestId: () => 'resource-one' });
    client.start();
    transport.open();
    const pending = client.requestResource('resource-one');
    const response = {
      protocolVersion: '1.8.0' as const,
      type: 'resource_response' as const,
      payload: {
        requestId: 'resource-one', agentId: 'agent-one', resourceId: 'resource-one',
        state: {
          status: 'available' as const, mediaType: 'image/png', byteLength: 4,
          sha256: 'canonical-digest', contentBase64: 'AAAA',
        },
      },
    };

    transport.emit(response);

    await expect(pending).resolves.toEqual(response);
    expect(replica.getState().resources['resource-one']).toMatchObject({
      status: 'available', contentBase64: 'AAAA',
    });
  });

  it('rejects an operation when its configured acknowledgement timeout elapses', async () => {
    const transport = new FakeTransport();
    const client = connectedClient(transport, {
      requestId: () => 'timeout-one', operationTimeoutMs: 1,
    });

    await expect(client.cancel()).rejects.toMatchObject<Partial<RemoteOperationError>>({
      name: 'RemoteOperationError', code: 'operation_timeout', recoverable: true, requestId: 'timeout-one',
    });
  });

  it('rejects pending operations when the client stops', async () => {
    const transport = new FakeTransport();
    const client = connectedClient(transport, { requestId: () => 'stop-one' });
    const pending = client.sendMessage('Stop this operation.');

    client.stop();

    await expect(pending).rejects.toMatchObject<Partial<RemoteOperationError>>({
      name: 'RemoteOperationError', code: 'operation_stopped', recoverable: false, requestId: 'stop-one',
    });
  });

  it('rejects pending operations when the active connection disconnects', async () => {
    const transport = new FakeTransport();
    const client = connectedClient(transport, { requestId: () => 'disconnect-one' });
    const pending = client.sendMessage('Reconnect this operation.');

    transport.disconnect();

    await expect(pending).rejects.toMatchObject<Partial<RemoteOperationError>>({
      name: 'RemoteOperationError', code: 'connection_disconnected', recoverable: true, requestId: 'disconnect-one',
    });
  });

  it('keeps operations with the same request ID isolated by their expected response', async () => {
    const transport = new FakeTransport();
    const client = connectedClient(transport, { requestId: () => 'shared-id' });
    const command = client.sendMessage('Continue.');
    transport.emit({
      protocolVersion: '1.8.0', type: 'interaction_requested',
      payload: { agentId: 'agent-one', request: { kind: 'plan_approval', requestId: 'shared-id', plan: 'Check.', allowedActions: ['approve'] } },
    });
    const interaction = client.respondToInteraction('shared-id', { kind: 'plan_approval', action: 'approve' });
    let commandSettled = false;
    void command.then(() => { commandSettled = true; }, () => undefined);

    transport.emit({
      protocolVersion: '1.8.0', type: 'interaction_resolved',
      payload: {
        agentId: 'agent-one', requestId: 'shared-id',
        response: { kind: 'plan_approval', action: 'approve' },
      },
    });
    transport.emit({ protocolVersion: '1.8.0', type: 'command_acknowledged',
      payload: { agentId: 'agent-one', requestId: 'shared-id', command: 'interaction_response' } });
    await interaction;
    expect(commandSettled).toBe(false);

    transport.emit({
      protocolVersion: '1.8.0', type: 'protocol_error',
      payload: { requestId: 'shared-id', code: 'command_failed', message: 'Command failed.', recoverable: true },
    });
    await expect(command).rejects.toMatchObject<Partial<RemoteOperationError>>({
      code: 'command_failed', requestId: 'shared-id',
    });
  });

  it('rejects every active operation kind sharing a request ID after one protocol error', async () => {
    const transport = new FakeTransport();
    const client = connectedClient(transport, { requestId: () => 'shared-id' });
    const command = client.sendMessage('Continue.');
    transport.emit({
      protocolVersion: '1.8.0', type: 'interaction_requested',
      payload: { agentId: 'agent-one', request: { kind: 'plan_approval', requestId: 'shared-id', plan: 'Check.', allowedActions: ['approve'] } },
    });
    const interaction = client.respondToInteraction('shared-id', { kind: 'plan_approval', action: 'approve' });
    const resource = client.requestResource('resource-one');

    transport.emit({
      protocolVersion: '1.8.0', type: 'protocol_error',
      payload: { requestId: 'shared-id', code: 'command_failed', message: 'Command failed.', recoverable: true },
    });

    await expect(command).rejects.toMatchObject<Partial<RemoteOperationError>>({ code: 'command_failed' });
    await expect(interaction).rejects.toMatchObject<Partial<RemoteOperationError>>({ code: 'command_failed' });
    await expect(resource).rejects.toMatchObject<Partial<RemoteOperationError>>({ code: 'command_failed' });
  });

  it('keeps rejected operations awaitable when another caller ignores one', async () => {
    const transport = new FakeTransport();
    const requestIds = ['subscription', 'ignored-operation', 'kept-operation'];
    const client = connectedClient(transport, { requestId: () => requestIds.shift() ?? 'unexpected-request-id' });
    const unhandled: unknown[] = [];
    const onUnhandledRejection = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandledRejection);
    try {
      void client.cancel();
      const kept = client.steer('Keep this rejection.');
      client.stop();

      await expect(kept).rejects.toMatchObject<Partial<RemoteOperationError>>({
        code: 'operation_stopped', requestId: 'kept-operation',
      });
      await transport.settle();
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandledRejection);
    }
  });
});

function connectedClient(
  transport: FakeTransport,
  options: ConstructorParameters<typeof RemoteSessionClient>[3] = {},
): RemoteSessionClient {
  const client = new RemoteSessionClient('agent-one', transport, new AgentReplica(), options);
  client.start();
  transport.open();
  completeSubscription(transport);
  return client;
}

function scheduleReconnectImmediately(
  _delayMs: number,
  reconnect: () => void,
): () => void {
  let active = true;
  queueMicrotask(() => {
    if (active) reconnect();
  });
  return () => {
    active = false;
  };
}

class FakeTransport implements RemoteAgentTransport {
  listener: RemoteTransportListener | undefined;
  sent: ClientMessage[] = [];
  timelineRequests: Array<{ direction: TimelineDirection; cursor?: TimelineCursor }> = [];
  connections = 0;
  closedConnections = 0;
  private readonly timelineRequestsPending: Array<ReturnType<typeof deferred<HistoryPage>>> = [];

  connect(_agentId: string, listener: RemoteTransportListener): RemoteConnection {
    this.connections += 1;
    this.listener = listener;
    return {
      send: (message) => this.sent.push(message),
      close: () => { this.closedConnections += 1; },
    };
  }

  fetchSnapshot(): Promise<AgentSnapshot> { return Promise.resolve(snapshot()); }

  fetchTimeline(
    _agentId: string,
    direction: TimelineDirection,
    cursor?: TimelineCursor,
  ): Promise<HistoryPage> {
    this.timelineRequests.push({ direction, cursor });
    const pending = deferred<HistoryPage>();
    this.timelineRequestsPending.push(pending);
    return pending.promise;
  }

  onDiagnostic(): () => void { return () => undefined; }
  onProtocolMessage(): () => void { return () => undefined; }
  open(): void { this.listener?.onOpen(); }
  disconnect(closure?: Parameters<RemoteTransportListener["onDisconnect"]>[0]): void { this.listener?.onDisconnect(closure); }
  emit(message: ServerMessage): void { this.listener?.onMessage(message); }
  resolveTimeline(value: HistoryPage): void {
    const pending = this.timelineRequestsPending.shift();
    if (!pending) throw new Error('No pending Timeline request to resolve.');
    pending.resolve(value);
  }
  rejectTimeline(error: Error): void {
    const pending = this.timelineRequestsPending.shift();
    if (!pending) throw new Error('No pending Timeline request to reject.');
    pending.reject(error);
  }
  async settle(): Promise<void> { await new Promise((resolve) => setTimeout(resolve, 0)); }
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

it('loads older pages once without interrupting live readiness and retries history failures locally', async () => {
  const transport = new FakeTransport();
  const replica = new AgentReplica();
  const client = new RemoteSessionClient('agent-one', transport, replica);
  const statuses: string[] = [];
  client.subscribeStatus((status) => statuses.push(status));
  client.start(); transport.open();
  transport.emit({ protocolVersion: '1.8.0', type: 'negotiated' });
  transport.emit(snapshot());
  transport.emit({ protocolVersion: '1.8.0', type: 'timeline_subscribed', payload: { requestId: transport.sent[1]?.payload.requestId as string, agentIds: ['agent-one'] } });
  transport.resolveTimeline(page('tail', [entry(10, 10, 'Current')], { hasOlder: true }));
  await transport.settle();
  statuses.length = 0;
  const first = client.loadOlder();
  expect(client.loadOlder()).toBe(first);
  const failed = expect(first).rejects.toThrow('Offline');
  transport.rejectTimeline(new Error('Offline'));
  await failed;
  expect(statuses).toEqual([]);
  expect(transport.connections).toBe(1);
  const retried = client.loadOlder();
  transport.emit(live(11, 'Live text'));
  transport.resolveTimeline(page('before', [entry(1, 9, 'Earlier')], { window: { minSeq: 1, maxSeq: 11, nextSeq: 12 } }));
  await retried;
  expect(replica.getState().timeline.entries[0]?.seqStart).toBe(1);
  expect(replica.getState().timeline.nextSeq).toBe(12);
  expect(statuses).toEqual([]);
  client.stop();
});

it.each([{ gap: true }, { error: 'History is unavailable' }, { epoch: 'obsolete-epoch' }])('keeps the loaded conversation intact when an older page is unusable: %j', async (response) => {
  const transport = new FakeTransport();
  const replica = new AgentReplica();
  replica.applySnapshot(snapshot());
  replica.applyHistory(page('tail', [entry(10, 10, 'Keep reading')], { hasOlder: true }));
  const client = new RemoteSessionClient('agent-one', transport, replica);
  const pending = client.loadOlder();
  const failure = expect(pending).rejects.toThrow();
  transport.resolveTimeline(page('before', [entry(1, 9, 'Earlier')], response));
  await failure;
  expect(replica.getState().timeline).toMatchObject({ epoch: 'epoch-one', initialized: true, hasOlder: true });
  expect(replica.getState().timeline.entries).toEqual([entry(10, 10, 'Keep reading')]);
});

async function outgoingFixture(options: ConstructorParameters<typeof RemoteSessionClient>[3] = {}) {
  const transport = new FakeTransport();
  const replica = new AgentReplica();
  replica.applySnapshot(snapshot());
  replica.applyHistory(page('tail', []));
  const client = new RemoteSessionClient('agent-one', transport, replica, options);
  client.start(); transport.open();
  completeSubscription(transport);
  await Promise.resolve();
  const acknowledge = (requestId: string) => transport.emit({ protocolVersion: '1.8.0', type: 'command_acknowledged',
    payload: { requestId, agentId: 'agent-one', command: 'send_message' } });
  const echo = (seq: number, text: string) => {
    const message = live(seq, text);
    message.payload.event = { type: 'timeline', providerId: 'provider-neutral', item: { type: 'user_message', text }, resources: [] };
    transport.emit(message);
  };
  return { transport, replica, client, acknowledge, echo };
}

it.each(['started', 'queued', 'handled'] as const)('settles %s input using acceptance without inventing a timeline echo or execution state', async disposition => {
  const f = await outgoingFixture({ requestId: () => 'send-one' });
  try {
    const before = f.replica.getState().agent;
    const send = f.client.sendMessage('/local');
    f.transport.emit({ protocolVersion: '1.8.0', type: 'command_acknowledged', payload: {
      requestId: 'send-one', agentId: 'agent-one', command: 'send_message', inputAcceptance: { disposition },
    } });
    expect(await send).toMatchObject({ payload: { inputAcceptance: { disposition } } });
    if (disposition === 'handled') expect(f.replica.getState().outgoingMessages).toEqual([]);
    else expect(f.replica.getState().outgoingMessages).toMatchObject([{ status: 'awaiting_echo' }]);
    expect(f.replica.getState().agent).toEqual(before);
    expect(f.replica.getState().timeline.entries).toEqual([]);
  } finally { f.client.stop(); }
});

it.each([false, true])('confirms exact Host-prepared text with its full native echo (echo first: %s)', async echoFirst => {
  const originalCrypto = globalThis.crypto;
  vi.stubGlobal('crypto', webcrypto);
  const f = await outgoingFixture({ requestId: () => 'prepared-send' });
  const fullText = 'Quoted history\nPrevious 原文\n\nContinue\r\n';
  try {
    const send = f.client.sendMessage('Continue\r\n');
    if (echoFirst) f.echo(1, fullText);
    f.transport.emit({ protocolVersion: '1.8.0', type: 'command_acknowledged', payload: {
      requestId: 'prepared-send', agentId: 'agent-one', command: 'send_message',
      submittedTextSha256: createHash('sha256').update(fullText).digest('hex'),
    } } as ServerMessage);
    await send;
    if (!echoFirst) {
      f.echo(1, fullText.replace('\r\n', '\n'));
      await new Promise(resolve => setTimeout(resolve, 20));
      expect(f.replica.getState().outgoingMessages).toHaveLength(1);
      f.echo(2, fullText);
    }
    await vi.waitFor(() => expect(f.replica.getState().outgoingMessages).toEqual([]));
    expect(f.replica.getState().timeline.entries.at(-1)?.item).toMatchObject({ type: 'user_message', text: fullText });
  } finally { f.client.stop(); vi.stubGlobal('crypto', originalCrypto); }
});

it('persists prepared-text evidence and does not reuse an echo consumed before its acknowledgement', async () => {
  const originalCrypto = globalThis.crypto;
  vi.stubGlobal('crypto', webcrypto);
  let request = 0;
  const f = await outgoingFixture({ requestId: () => `prepared-${++request}` });
  const fullText = 'Quoted history\n\nContinue';
  try {
    const first = f.client.sendMessage('Continue');
    const second = f.client.sendMessage(fullText);
    const sends = f.transport.sent.filter(message => message.type === 'send_message');
    f.echo(1, fullText);
    f.acknowledge(sends[1]!.payload.requestId);
    await second;
    f.transport.emit({ protocolVersion: '1.8.0', type: 'command_acknowledged', payload: {
      requestId: sends[0]!.payload.requestId, agentId: 'agent-one', command: 'send_message',
      submittedTextSha256: createHash('sha256').update(fullText).digest('hex'),
    } } as ServerMessage);
    await first;
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(f.replica.getState().outgoingMessages).toHaveLength(1);
    const retained = structuredClone(f.replica.getState().outgoingMessages!);
    expect(retained[0]).toMatchObject({ submittedTextSha256: createHash('sha256').update(fullText).digest('hex') });
    const restored = new AgentReplica();
    restored.applySnapshot(snapshot());
    restored.applyHistory(page('tail', f.replica.getState().timeline.entries));
    restored.restoreMessages(retained);
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(restored.getState().outgoingMessages).toHaveLength(1);
    const message = live(2, fullText);
    message.payload.event = { type: 'timeline', providerId: 'provider-neutral', item: { type: 'user_message', text: fullText }, resources: [] };
    restored.applyStream(message);
    await vi.waitFor(() => expect(restored.getState().outgoingMessages).toEqual([]));
  } finally { f.client.stop(); vi.stubGlobal('crypto', originalCrypto); }
});

it('retains a prepared echo with lost acknowledgement and never resends it automatically', async () => {
  const f = await outgoingFixture({ scheduleReconnect: () => () => undefined });
  try {
    const send = f.client.sendMessage('Continue');
    f.transport.disconnect();
    await expect(send).rejects.toMatchObject({ code: 'connection_disconnected' });
    f.replica.applyHistory(page('after', [userHistoryEntry(1, 'Quoted history\n\nContinue')]));
    expect(f.replica.getState().outgoingMessages).toMatchObject([{ text: 'Continue', status: 'unconfirmed' }]);
    expect(f.transport.sent.filter(message => message.type === 'send_message')).toHaveLength(1);
  } finally { f.client.stop(); }
});

it('keeps prepared input uncertain after an epoch change and clears its evidence for a new retry', async () => {
  const f = await outgoingFixture({ requestId: () => 'prepared-epoch' });
  const fullText = 'Quoted history\n\nContinue';
  try {
    const send = f.client.sendMessage('Continue');
    f.replica.applyHistory(page('tail', [userHistoryEntry(1, fullText)], { epoch: 'replacement' }));
    f.transport.emit({ protocolVersion: '1.8.0', type: 'command_acknowledged', payload: {
      requestId: 'prepared-epoch', agentId: 'agent-one', command: 'send_message',
      submittedTextSha256: createHash('sha256').update(fullText).digest('hex'),
    } } as ServerMessage);
    await send;
    const retained = f.replica.getState().outgoingMessages![0]!;
    expect(retained).toMatchObject({ status: 'unconfirmed', submittedTextSha256: createHash('sha256').update(fullText).digest('hex') });
    f.replica.retryMessage(retained.id, 'new-operation');
    expect(f.replica.getState().outgoingMessages![0]).toMatchObject({ submittedTextSha256: undefined, consumedEchoKeys: undefined });
  } finally { f.client.stop(); }
});

it('starts a new attempt after the current cursor instead of reusing a consumed plain echo', async () => {
  const f = await outgoingFixture();
  try {
    const prepared = f.replica.beginMessage('agent-one', 'Continue', undefined, 'prepared');
    f.replica.acknowledgeMessage(prepared, undefined, createHash('sha256').update('History\n\nContinue').digest('hex'));
    f.replica.beginMessage('agent-one', 'Continue', undefined, 'plain');
    f.echo(1, 'Continue');
    await vi.waitFor(() => expect(f.replica.getState().outgoingMessages).toHaveLength(1));
    f.replica.updateMessage(prepared, 'unconfirmed', 'Unknown previous attempt', true);
    f.replica.retryMessage(prepared, 'new-operation');
    expect(f.replica.getState().outgoingMessages).toMatchObject([{ id: prepared, afterKey: expect.stringMatching(/^epoch-seq:.*:1$/), status: 'sending', submittedTextSha256: undefined }]);
    f.echo(2, 'Continue');
    expect(f.replica.getState().outgoingMessages).toEqual([]);
  } finally { f.client.stop(); }
});

it('ignores an old acknowledgement after the same outgoing row starts a new operation', async () => {
  let request = 0;
  const f = await outgoingFixture({ requestId: () => `attempt-${++request}` });
  try {
    const first = f.client.sendMessage('Continue');
    const firstRequest = f.transport.sent.filter(message => message.type === 'send_message')[0]!;
    const id = f.replica.getState().outgoingMessages![0]!.id;
    f.replica.applyHistory(page('tail', [], { epoch: 'replacement' }));
    const second = f.client.retryMessage(id);
    const secondRequest = f.transport.sent.filter(message => message.type === 'send_message')[1]!;
    f.transport.emit({ protocolVersion: '1.8.0', type: 'command_acknowledged', payload: {
      requestId: firstRequest.payload.requestId, agentId: 'agent-one', command: 'send_message',
      submittedTextSha256: createHash('sha256').update('Old history\n\nContinue').digest('hex'),
    } } as ServerMessage);
    await first;
    expect(f.replica.getState().outgoingMessages).toMatchObject([{ id, operationId: secondRequest.payload.operationId, status: 'sending', submittedTextSha256: undefined }]);
    f.acknowledge(secondRequest.payload.requestId); await second;
  } finally { f.client.stop(); }
});

it('shows local sends immediately and keeps them until a new user echo, independently of acknowledgement', async () => {
  const f = await outgoingFixture({ requestId: () => 'send-one' });
  try {
    f.echo(1, 'Repeat');
    const send = f.client.sendMessage('Repeat');
    expect(f.replica.getState().outgoingMessages).toMatchObject([{ text: 'Repeat', status: 'sending' }]);
    expect(f.replica.getState().timeline.entries).toHaveLength(1);
    f.acknowledge('send-one'); await send;
    expect(f.replica.getState().outgoingMessages).toMatchObject([{ status: 'awaiting_echo' }]);
    f.transport.emit(live(2, 'Repeat'));
    expect(f.replica.getState().outgoingMessages).toHaveLength(1);
    f.echo(3, 'Repeat');
    expect(f.replica.getState().outgoingMessages).toEqual([]);
    expect(f.replica.getState().timeline.nextSeq).toBe(4);
  } finally { f.client.stop(); }
});

it('consumes identical user echoes once, including replay and echo-before-acknowledgement races', async () => {
  const f = await outgoingFixture();
  try {
    const one = f.client.sendMessage('Same input');
    const first = (f.transport.sent.at(-1) as Extract<ClientMessage, { type: 'send_message' }>).payload.requestId;
    const two = f.client.sendMessage('Same input');
    const second = (f.transport.sent.at(-1) as Extract<ClientMessage, { type: 'send_message' }>).payload.requestId;
    f.echo(1, 'Same input');
    expect(f.replica.getState().outgoingMessages).toHaveLength(1);
    f.echo(1, 'Same input');
    f.acknowledge(first); await one;
    f.acknowledge(second); await two;
    expect(f.replica.getState().outgoingMessages).toHaveLength(1);
    f.echo(2, 'Same input');
    expect(f.replica.getState().outgoingMessages).toEqual([]);
    expect(f.replica.getState().timeline.entries).toHaveLength(2);
  } finally { f.client.stop(); }
});

it('keeps an accepted message awaiting its echo through slow native processing', async () => {
  vi.useFakeTimers();
  const f = await outgoingFixture({ requestId: () => 'send-one' });
  try {
    const send = f.client.sendMessage('Slow echo');
    f.acknowledge('send-one'); await send;
    await vi.advanceTimersByTimeAsync(120_000);
    expect(f.replica.getState().outgoingMessages).toMatchObject([{ status: 'awaiting_echo', error: undefined }]);
    expect(f.transport.sent.filter(message => message.type === 'send_message')).toHaveLength(1);
    f.echo(1, 'Slow echo');
    expect(f.replica.getState().outgoingMessages).toEqual([]);
    f.echo(1, 'Slow echo');
    expect(f.replica.getState().timeline.entries).toHaveLength(1);
  } finally { f.client.stop(); vi.useRealTimers(); }
});

function userHistoryEntry(seq: number, text: string): ProjectedTimelineEntry {
  return { ...entry(seq, seq, text), item: { type: 'user_message', text } };
}

it('silently synchronizes overdue acknowledged messages together without resending', async () => {
  vi.useFakeTimers();
  const f = await outgoingFixture();
  const statuses: string[] = [];
  const unsubscribe = f.client.subscribeStatus(status => statuses.push(status));
  try {
    const baseline = f.transport.timelineRequests.length;
    for (const text of ['First', 'Second']) {
      const sent = f.client.sendMessage(text);
      const request = f.transport.sent.at(-1) as Extract<ClientMessage, { type: 'send_message' }>;
      f.acknowledge(request.payload.requestId); await sent;
    }
    await vi.advanceTimersByTimeAsync(9999);
    expect(f.transport.timelineRequests).toHaveLength(baseline);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.transport.timelineRequests).toHaveLength(baseline + 1);
    expect(f.transport.timelineRequests.at(-1)).toMatchObject({ direction: 'after', cursor: { epoch: 'epoch-one', seq: 0 } });
    f.transport.resolveTimeline(page('after', [userHistoryEntry(1, 'First'), userHistoryEntry(2, 'Second')]));
    await vi.advanceTimersByTimeAsync(0);
    expect(f.replica.getState().outgoingMessages).toEqual([]);
    expect(f.replica.getState().timeline.entries).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(f.transport.timelineRequests).toHaveLength(baseline + 1);
    expect(f.transport.sent.filter(message => message.type === 'send_message')).toHaveLength(2);
    expect(statuses).toEqual(['ready']);
  } finally { unsubscribe(); f.client.stop(); vi.useRealTimers(); }
});

it('backs off during long native compaction without failing or replaying the accepted input', async () => {
  vi.useFakeTimers();
  const f = await outgoingFixture({ requestId: () => 'send-one' });
  try {
    const sent = f.client.sendMessage('After compaction');
    f.acknowledge('send-one'); await sent;
    let requests = f.transport.timelineRequests.length;
    for (const delay of [10_000, 30_000, 60_000, 60_000]) {
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(f.transport.timelineRequests).toHaveLength(requests);
      await vi.advanceTimersByTimeAsync(1);
      expect(f.transport.timelineRequests).toHaveLength(++requests);
      f.transport.resolveTimeline(page('after', []));
      await vi.advanceTimersByTimeAsync(0);
      expect(f.replica.getState().outgoingMessages).toMatchObject([{ status: 'awaiting_echo', error: undefined }]);
    }
    expect(f.transport.sent.filter(message => message.type === 'send_message')).toHaveLength(1);
    f.echo(1, 'After compaction');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(f.transport.timelineRequests).toHaveLength(requests);
    expect(f.replica.getState().outgoingMessages).toEqual([]);
  } finally { f.client.stop(); vi.useRealTimers(); }
});

it('does not synchronize messages that have already echoed or are still awaiting send acknowledgement', async () => {
  vi.useFakeTimers();
  const f = await outgoingFixture({ requestId: () => 'send-one' });
  try {
    const baseline = f.transport.timelineRequests.length;
    const sent = f.client.sendMessage('Slow acceptance');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(f.transport.timelineRequests).toHaveLength(baseline);
    f.acknowledge('send-one'); await sent;
    f.echo(1, 'Slow acceptance');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(f.transport.timelineRequests).toHaveLength(baseline);
  } finally { f.client.stop(); vi.useRealTimers(); }
});

it('preserves newer live projections and cursors while scanning earlier pages for a missing echo', async () => {
  vi.useFakeTimers();
  const f = await outgoingFixture({ requestId: () => 'send-one' });
  try {
    const sent = f.client.sendMessage('Missing'); f.acknowledge('send-one'); await sent;
    f.transport.emit(live(1, 'Live ')); f.transport.emit(live(2, 'answer'));
    await vi.advanceTimersByTimeAsync(10_000);
    f.transport.resolveTimeline(page('after', [entry(1, 1, 'Live ')], { hasNewer: true }));
    await vi.advanceTimersByTimeAsync(0);
    expect(f.replica.getState().timeline.nextSeq).toBe(3);
    expect(f.replica.getState().timeline.entries[0]?.item).toMatchObject({ text: 'Live answer' });
    expect(f.transport.timelineRequests.at(-1)?.cursor?.seq).toBe(1);
    f.transport.resolveTimeline(page('after', [userHistoryEntry(3, 'Missing')]));
    await vi.advanceTimersByTimeAsync(0);
    expect(f.replica.getState().outgoingMessages).toEqual([]);
    expect(f.replica.getState().timeline.entries.map(row => row.item.type)).toEqual(['assistant_message', 'user_message']);
  } finally { f.client.stop(); vi.useRealTimers(); }
});

it.each(['failure', 'wrong epoch', 'gap', 'history error', 'stop', 'disconnect'] as const)('keeps the message and connection intact on background sync %s', async outcome => {
  vi.useFakeTimers();
  const f = await outgoingFixture({ requestId: () => 'send-one' });
  try {
    const sent = f.client.sendMessage('Keep'); f.acknowledge('send-one'); await sent;
    await vi.advanceTimersByTimeAsync(10_000);
    if (outcome === 'stop') f.client.stop();
    if (outcome === 'disconnect') { f.transport.disconnect(); f.client.stop(); }
    if (outcome === 'failure') f.transport.rejectTimeline(new Error('Unavailable'));
    else f.transport.resolveTimeline(page('after', [userHistoryEntry(1, 'Keep')], outcome === 'wrong epoch' ? { epoch: 'other' }
      : outcome === 'gap' ? { gap: true } : outcome === 'history error' ? { error: 'Not available' } : {}));
    await vi.advanceTimersByTimeAsync(0);
    expect(f.replica.getState().outgoingMessages).toMatchObject([{ text: 'Keep', status: 'awaiting_echo' }]);
    expect(f.replica.getState().timeline.epoch).toBe('epoch-one');
    expect(f.replica.getState().timeline.entries).toEqual([]);
    expect(f.transport.connections).toBe(1);
  } finally { f.client.stop(); vi.useRealTimers(); }
});

it('bounds each background history scan and continues from its cursor on the next check', async () => {
  vi.useFakeTimers();
  const f = await outgoingFixture({ requestId: () => 'send-one' });
  try {
    const baseline = f.transport.timelineRequests.length;
    const sent = f.client.sendMessage('Deep history'); f.acknowledge('send-one'); await sent;
    await vi.advanceTimersByTimeAsync(10_000);
    for (let seq = 1; seq <= 8; seq++) {
      f.transport.resolveTimeline(page('after', [entry(seq, seq, 'Work')], { hasNewer: true }));
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(f.transport.timelineRequests).toHaveLength(baseline + 8);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(f.transport.timelineRequests.at(-1)?.cursor?.seq).toBe(8);
    f.transport.resolveTimeline(page('after', [userHistoryEntry(9, 'Deep history')]));
    await vi.advanceTimersByTimeAsync(0);
    expect(f.replica.getState().outgoingMessages).toEqual([]);
  } finally { f.client.stop(); vi.useRealTimers(); }
});

it('does not erase delivery uncertainty after history replacement when a late acknowledgement arrives', async () => {
  vi.useFakeTimers();
  const f = await outgoingFixture({ requestId: () => 'send-one', operationTimeoutMs: 60_000 });
  try {
    const send = f.client.sendMessage('Delayed response');
    f.replica.applyHistory(page('tail', [], { epoch: 'replacement' }));
    f.acknowledge('send-one'); await send;
    expect(f.replica.getState().outgoingMessages?.[0]?.status).toBe('unconfirmed');
    await vi.advanceTimersByTimeAsync(8_000);
    expect(f.replica.getState().outgoingMessages).toHaveLength(1);
  } finally { f.client.stop(); vi.useRealTimers(); }
});

it('retains disconnected input for late history recovery without resending it', async () => {
  vi.useFakeTimers();
  const f = await outgoingFixture({ scheduleReconnect: () => () => undefined });
  try {
    const send = f.client.sendMessage('Lost acknowledgement');
    f.transport.disconnect();
    await expect(send).rejects.toMatchObject({ code: 'connection_disconnected' });
    expect(f.replica.getState().outgoingMessages?.[0]?.status).toBe('unconfirmed');
    const confirmed = { ...entry(1, 1, ''), item: { type: 'user_message' as const, text: 'Lost acknowledgement' } };
    f.replica.applyHistory(page('after', [confirmed]));
    expect(f.replica.getState().outgoingMessages).toEqual([]);
    expect(f.transport.sent.filter(message => message.type === 'send_message')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(40_000);
    expect(f.replica.getState().timeline.entries).toEqual([confirmed]);
  } finally { f.client.stop(); vi.useRealTimers(); }
});

it('reconciles a late echo after a generic command failure', async () => {
  const f = await outgoingFixture({ requestId: () => 'send-one' });
  try {
    const send = f.client.sendMessage('Possibly accepted');
    f.transport.emit({ protocolVersion: '1.8.0', type: 'protocol_error', payload: {
      requestId: 'send-one', code: 'command_failed', message: 'Provider request timed out.', recoverable: true,
    } });
    await expect(send).rejects.toThrow('Provider request timed out.');
    expect(f.replica.getState().outgoingMessages?.[0]?.status).toBe('unconfirmed');
    f.echo(1, 'Possibly accepted');
    expect(f.replica.getState().outgoingMessages).toEqual([]);
    expect(f.replica.getState().timeline.entries).toHaveLength(1);
  } finally { f.client.stop(); }
});

it('keeps definite rejections until explicitly deleted without adding them to history', async () => {
  vi.useFakeTimers();
  const f = await outgoingFixture({ requestId: () => 'send-one' });
  try {
    const send = f.client.sendMessage('Rejected input');
    f.transport.emit({ protocolVersion: '1.8.0', type: 'protocol_error', payload: {
      requestId: 'send-one', code: 'unsupported_operation', message: 'This session is read-only.', recoverable: false,
    } });
    await expect(send).rejects.toThrow('This session is read-only.');
    expect(f.replica.getState().outgoingMessages?.[0]).toMatchObject({ status: 'failed', error: 'This session is read-only.' });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(f.replica.getState().outgoingMessages).toHaveLength(1);
    f.client.deleteMessage(f.replica.getState().outgoingMessages![0]!.id);
    expect(f.replica.getState().outgoingMessages).toEqual([]);
    expect(f.replica.getState().timeline.entries).toEqual([]);
  } finally { f.client.stop(); vi.useRealTimers(); }
});

it('does not confirm input using identical text from a replacement epoch', async () => {
  vi.useFakeTimers();
  const f = await outgoingFixture({ requestId: () => 'send-one' });
  try {
    const send = f.client.sendMessage('Same words');
    f.acknowledge('send-one'); await send;
    f.replica.replaceTimeline('replacement');
    f.replica.applyHistory(page('tail', [{ ...entry(1, 1, ''), item: { type: 'user_message', text: 'Same words' } }], { epoch: 'replacement' }));
    expect(f.replica.getState().outgoingMessages?.[0]?.status).toBe('unconfirmed');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(f.replica.getState().outgoingMessages).toHaveLength(1);
    f.client.deleteMessage(f.replica.getState().outgoingMessages![0]!.id);
    expect(f.replica.getState().outgoingMessages).toEqual([]);
  } finally { f.client.stop(); vi.useRealTimers(); }
});


it('rejects new input on a disconnected connection without writing to the socket', async () => {
  const transport = new FakeTransport();
  const client = connectedClient(transport, { scheduleReconnect: () => () => undefined });
  try {
    transport.disconnect();
    await expect(client.sendMessage('Never sent')).rejects.toMatchObject({ code: 'connection_not_ready' });
    expect(transport.sent.filter(message => message.type === 'send_message')).toEqual([]);
  } finally { client.stop(); }
});

it('recovers a stalled handshake instead of waiting forever', async () => {
  vi.useFakeTimers();
  const transport = new FakeTransport();
  const client = new RemoteSessionClient('agent-one', transport, new AgentReplica(), { connectionTimeoutMs: 100, reconnectJitter: () => 1 });
  try {
    client.start(); transport.open();
    await vi.advanceTimersByTimeAsync(350);
    expect(transport.connections).toBe(2);
    expect(transport.closedConnections).toBe(1);
  } finally { client.stop(); vi.useRealTimers(); }
});

it('reconnects after a control acknowledgement timeout without replaying the mutation', async () => {
  vi.useFakeTimers();
  const transport = new FakeTransport();
  const client = connectedClient(transport, { operationTimeoutMs: 100 });
  try {
    const send = client.cancel();
    const rejected = expect(send).rejects.toMatchObject({ code: 'operation_timeout' });
    await vi.advanceTimersByTimeAsync(350); await rejected;
    expect(transport.connections).toBe(2);
    expect(transport.sent.filter(message => message.type === 'cancel')).toHaveLength(1);
  } finally { client.stop(); vi.useRealTimers(); }
});


it('retries an unconfirmed send manually with the same operation identity and one local message', async () => {
  const f = await outgoingFixture({ scheduleReconnect: () => () => undefined });
  try {
    const first = f.client.sendMessage('Keep this input');
    const sent = f.transport.sent.at(-1) as Extract<ClientMessage, { type: 'send_message' }>;
    f.transport.disconnect(); await expect(first).rejects.toMatchObject({ code: 'connection_disconnected' });
    const id = f.replica.getState().outgoingMessages![0]!.id;
    f.client.start(); f.transport.open();
    const retry = f.client.retryMessage(id);
    const retried = f.transport.sent.at(-1) as typeof sent;
    expect(retried.payload.operationId).toBe(sent.payload.operationId);
    expect(retried.payload.requestId).not.toBe(sent.payload.requestId);
    expect(f.replica.getState().outgoingMessages).toHaveLength(1);
    expect(f.replica.getState().outgoingMessages![0]).toMatchObject({ id, status: 'sending', text: 'Keep this input' });
    f.acknowledge(retried.payload.requestId); await retry;
    f.echo(1, 'Keep this input');
    expect(f.replica.getState().outgoingMessages).toEqual([]);
  } finally { f.client.stop(); }
});


function completeSubscription(transport: FakeTransport): void {
  transport.emit(snapshot());
  const request = transport.sent.at(-1)!;
  if (request.type !== 'timeline_subscription') throw new Error('Expected subscription');
  transport.emit({ protocolVersion: '1.8.0', type: 'timeline_subscribed', payload: { requestId: request.payload.requestId, agentIds: ['agent-one'] } });
  transport.resolveTimeline(page('tail', []));
}

it('does not reuse one confirmed echo for identical retained input after a page restart', async () => {
  const f = await outgoingFixture();
  try {
    const first = f.client.sendMessage('Same input');
    const firstId = (f.transport.sent.at(-1) as Extract<ClientMessage, { type: 'send_message' }>).payload.requestId;
    const second = f.client.sendMessage('Same input');
    const secondId = (f.transport.sent.at(-1) as Extract<ClientMessage, { type: 'send_message' }>).payload.requestId;
    f.acknowledge(firstId); f.acknowledge(secondId); await Promise.all([first, second]);
    f.echo(1, 'Same input');
    const saved = f.replica.getState().outgoingMessages!;
    const restored = new AgentReplica();
    restored.restoreMessages(saved); restored.applySnapshot(snapshot());
    restored.applyHistory(page('tail', [{ ...entry(1, 1, ''), item: { type: 'user_message', text: 'Same input' } }]));
    expect(restored.getState().outgoingMessages).toHaveLength(1);
  } finally { f.client.stop(); }
});

it.each(['command_failed', 'operation_outcome_unknown'])('allows an explicit new attempt after the host settles an operation with %s', async code => {
  const f = await outgoingFixture();
  try {
    const original = f.client.sendMessage('Try again manually');
    const first = f.transport.sent.at(-1) as Extract<ClientMessage, { type: 'send_message' }>;
    f.transport.emit({ protocolVersion: '1.8.0', type: 'protocol_error', payload: { requestId: first.payload.requestId, code, message: 'The result cannot be recovered.', recoverable: true } });
    await expect(original).rejects.toMatchObject({ code });
    const retry = f.client.retryMessage(f.replica.getState().outgoingMessages![0]!.id);
    const second = f.transport.sent.at(-1) as typeof first;
    expect(second.payload.operationId).not.toBe(first.payload.operationId);
    expect(f.replica.getState().outgoingMessages).toHaveLength(1);
    f.acknowledge(second.payload.requestId); await retry;
  } finally { f.client.stop(); }
});

it.each([false, true])('waits for delayed send acknowledgement after compaction without false failure or reconnect (echo first: %s)', async echoFirst => {
  vi.useFakeTimers();
  const f = await outgoingFixture({ requestId: () => 'slow-send' });
  try {
    const compacted = live(1, '');
    compacted.payload.event = { type: 'timeline', providerId: 'provider-neutral', item: { type: 'compaction', status: 'completed' }, resources: [] };
    f.transport.emit(compacted);
    const send = f.client.sendMessage('Continue after compaction');
    let outcome = 'pending';
    void send.then(() => { outcome = 'accepted'; }, () => { outcome = 'rejected'; });
    if (echoFirst) f.echo(2, 'Continue after compaction');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(outcome).toBe('pending');
    expect(f.transport.connections).toBe(1);
    expect(f.transport.closedConnections).toBe(0);
    expect(f.replica.getState().outgoingMessages).toEqual(echoFirst ? [] : [expect.objectContaining({ status: 'sending' })]);
    f.acknowledge('slow-send');
    await expect(send).resolves.toMatchObject({ type: 'command_acknowledged' });
    if (!echoFirst) f.echo(2, 'Continue after compaction');
    expect(f.replica.getState().outgoingMessages).toEqual([]);
    expect(f.transport.sent.filter(message => message.type === 'send_message')).toHaveLength(1);
  } finally { f.client.stop(); vi.useRealTimers(); }
});

it('retains exact ordered content through failure and retry without mutating its outbox snapshot', async () => {
  const f = await outgoingFixture();
  const content = [{ type: 'text' as const, text: 'Compare ' }, { type: 'image' as const, attachmentId: 'image-a', label: '[image #1]' }];
  try {
    const first = f.client.sendMessageContent(content, { imageDigests: { 'image-a': 'a'.repeat(64) } });
    const sent = f.transport.sent.at(-1) as Extract<ClientMessage, { type: 'send_message' }>;
    content[0]!.text = 'Changed';
    f.transport.emit({ protocolVersion: '1.8.0', type: 'protocol_error', payload: { requestId: sent.payload.requestId, code: 'invalid_image_input', message: 'Native rejected', recoverable: true } });
    await expect(first).rejects.toThrow('Native rejected');
    const outgoing = f.replica.getState().outgoingMessages![0]!;
    expect(outgoing.status).toBe('failed');
    expect(outgoing.content?.[0]).toEqual({ type: 'text', text: 'Compare ' });
    const retry = f.client.retryMessage(outgoing.id);
    const retried = f.transport.sent.at(-1) as typeof sent;
    expect(retried.payload.operationId).not.toBe(sent.payload.operationId);
    expect(retried.payload).toMatchObject({ content: outgoing.content });
    expect(retried.payload).not.toHaveProperty('text');
    f.acknowledge(retried.payload.requestId); await retry;
    f.echo(1, 'Compare [image #1]');
    expect(f.replica.getState().outgoingMessages).toHaveLength(1);
    for (const [seq, sha256] of [[2, 'b'.repeat(64)], [3, 'a'.repeat(64)]] as const) {
      const message = live(seq, '');
      message.payload.event = { type: 'timeline', providerId: 'provider-neutral', resources: [], item: {
        type: 'user_message', text: 'Compare [image #1]', content: [{ type: 'text', text: 'Compare ' }, { type: 'image', locator: 'native-image', label: 'image', sha256 }],
      } };
      f.transport.emit(message);
      expect(f.replica.getState().outgoingMessages).toHaveLength(seq === 2 ? 1 : 0);
    }
  } finally { f.client.stop(); }
});

it('does not confirm an image send from a plain-text lookalike or a missing image digest', async () => {
  const f = await outgoingFixture();
  try {
    const content = [{ type: 'image' as const, attachmentId: 'a', label: 'image #1' }];
    const send = f.client.sendMessageContent(content);
    f.acknowledge((f.transport.sent.at(-1) as Extract<ClientMessage, { type: 'send_message' }>).payload.requestId); await send;
    f.echo(1, 'image #1');
    expect(f.replica.getState().outgoingMessages).toHaveLength(1);
    const echo = live(2, '');
    echo.payload.event = { type: 'timeline', providerId: 'provider-neutral', resources: [], item: { type: 'user_message', text: 'image #1', content: [{ type: 'image', locator: 'a', label: 'image #1' }] } };
    f.transport.emit(echo);
    expect(f.replica.getState().outgoingMessages).toHaveLength(1);
  } finally { f.client.stop(); }
});

it('correlates upload receipts and cancels eight in-flight chunks without reconnecting the session', async () => {
  const { Blob } = await import('node:buffer');
  const { webcrypto, createHash } = await import('node:crypto');
  vi.stubGlobal('crypto', webcrypto);
  const f = await outgoingFixture();
  try {
    const abort = new AbortController();
    const bytes = new Uint8Array(10 * 32768);
    const pending = f.client.uploadImage(new Blob([bytes], { type: 'image/png' }) as globalThis.Blob, 'upload', { signal: abort.signal });
    const rejected = expect(pending).rejects.toThrow('paused');
    await vi.waitFor(() => expect(f.transport.sent.at(-1)?.type).toBe('image_upload_begin'));
    const begin = f.transport.sent.at(-1) as Extract<ClientMessage, { type: 'image_upload_begin' }>;
    expect(begin.payload.sha256).toBe(createHash('sha256').update(bytes).digest('hex'));
    f.transport.emit({ protocolVersion: '1.8.0', type: 'image_upload_result', payload: { requestId: begin.payload.requestId, agentId: 'agent-one', uploadId: 'upload', offset: 0 } });
    await vi.waitFor(() => expect(f.transport.sent.filter(message => message.type === 'image_upload_chunk')).toHaveLength(8));
    const chunks = f.transport.sent.filter(message => message.type === 'image_upload_chunk');
    abort.abort(); await rejected;
    for (const chunk of chunks) f.transport.emit({ protocolVersion: '1.8.0', type: 'image_upload_result', payload: { requestId: chunk.payload.requestId, agentId: 'agent-one', uploadId: 'upload', offset: chunk.payload.offset + 32768 } });
    await Promise.resolve();
    expect(f.transport.sent.some(message => message.type === 'image_upload_finish')).toBe(false);
    expect(f.transport.connections).toBe(1);
  } finally { f.client.stop(); vi.unstubAllGlobals(); }
});

it.each(['begin', 'chunks'] as const)('does not continue an upload on a new connection generation after disconnect during %s', async stage => {
  const { Blob } = await import('node:buffer');
  const { webcrypto } = await import('node:crypto');
  vi.stubGlobal('crypto', webcrypto);
  const f = await outgoingFixture({ scheduleReconnect: () => () => undefined });
  try {
    const pending = f.client.uploadImage(new Blob([new Uint8Array(10 * 32768)], { type: 'image/png' }) as globalThis.Blob, 'upload');
    const rejected = expect(pending).rejects.toMatchObject({ code: 'connection_disconnected' });
    await vi.waitFor(() => expect(f.transport.sent.at(-1)?.type).toBe('image_upload_begin'));
    if (stage === 'chunks') {
      const begin = f.transport.sent.at(-1) as Extract<ClientMessage, { type: 'image_upload_begin' }>;
      f.transport.emit({ protocolVersion: '1.8.0', type: 'image_upload_result', payload: { requestId: begin.payload.requestId, agentId: 'agent-one', uploadId: 'upload', offset: 0 } });
      await vi.waitFor(() => expect(f.transport.sent.filter(message => message.type === 'image_upload_chunk')).toHaveLength(8));
    }
    f.transport.disconnect(); await rejected;
    f.client.start(); f.transport.open(); completeSubscription(f.transport);
    await Promise.resolve();
    expect(f.transport.sent.filter(message => message.type === 'image_upload_begin')).toHaveLength(1);
    expect(f.transport.sent.filter(message => message.type === 'image_upload_chunk')).toHaveLength(stage === 'chunks' ? 8 : 0);
  } finally { f.client.stop(); vi.unstubAllGlobals(); }
});

it('loads historical rows before an empty recent page and keeps the live cursor independent', async () => {
  const transport = new FakeTransport();
  const replica = new AgentReplica();
  replica.applySnapshot(snapshot());
  replica.applyHistory(page('tail', [], { hasOlder: true }));
  const client = new RemoteSessionClient('agent-one', transport, replica);
  const pending = client.loadOlder();
  transport.resolveTimeline(page('before', [entry(-2, 0, 'Earlier conversation')], { window: { minSeq: -2, maxSeq: 0, nextSeq: 1 } }));
  await pending;
  expect(replica.getState().timeline.entries).toEqual([entry(-2, 0, 'Earlier conversation')]);
  expect(replica.getState().timeline.nextSeq).toBe(1);
  transport.emit(live(1, 'Next'));
  client.stop();
});

it('waits for initial control settlement after history, and attaches proof only to mutations', async () => {
  const transport = new FakeTransport();
  const replica = new AgentReplica();
  const client = new RemoteSessionClient('agent-one', transport, replica, { requireSessionControl: true });
  const statuses: string[] = [];
  client.subscribeStatus(status => statuses.push(status));
  try {
    client.start(); transport.open();
    transport.emit({ protocolVersion: '1.8.0', type: 'negotiated', sessionControl: true });
    transport.emit(snapshot());
    const subscription = transport.sent.find(message => message.type === 'timeline_subscription')!;
    if (subscription.type !== 'timeline_subscription') throw new Error('Missing subscription');
    transport.emit({ protocolVersion: '1.8.0', type: 'timeline_subscribed', payload: subscription.payload });
    transport.emit({ protocolVersion: '1.8.0', type: 'session_control', payload: { agentId: 'agent-one', revision: 'one', access: 'read_only', available: true } });
    const acquire = transport.sent.find(message => message.type === 'session_control_request')!;
    if (acquire.type !== 'session_control_request') throw new Error('Missing acquisition');
    transport.resolveTimeline(page('tail', [])); await transport.settle();
    expect(statuses.at(-1)).toBe('catching_up');
    transport.emit({ protocolVersion: '1.8.0', type: 'session_control', payload: { agentId: 'agent-one', revision: 'two', access: 'control', available: false, token: 'private-control-proof', requestId: acquire.payload.requestId } });
    await transport.settle();
    expect(statuses.at(-1)).toBe('ready');
    expect(JSON.stringify(replica.getState())).not.toContain('private-control-proof');
    const pending = client.cancel();
    const outgoing = transport.sent.at(-1)!;
    expect(outgoing).toMatchObject({ type: 'cancel', controlToken: 'private-control-proof' });
    if (outgoing.type !== 'cancel') throw new Error('Missing cancel');
    transport.emit({ protocolVersion: '1.8.0', type: 'command_acknowledged', payload: { agentId: 'agent-one', requestId: outgoing.payload.requestId, command: 'cancel' } });
    await pending;
  } finally { client.stop(); }
});

it('does not claim control for observers', async () => {
  for (const supported of [true]) {
    const transport = new FakeTransport();
    const replica = new AgentReplica();
    const client = new RemoteSessionClient('agent-one', transport, replica, { observeOnly: true, requireSessionControl: true });
    try {
      client.start(); transport.open();
      transport.emit({ protocolVersion: '1.8.0', type: 'negotiated', ...(supported ? { sessionControl: true } : {}) });
      if (supported) transport.emit({ protocolVersion: '1.8.0', type: 'session_control', payload: { agentId: 'agent-one', revision: 'one', access: 'read_only', available: true } });
      expect(transport.sent.some(message => message.type === 'session_control_request')).toBe(false);
      await expect(client.sendMessage('not sent')).rejects.toMatchObject({ code: 'session_read_only' });
      expect(transport.sent.some(message => message.type === 'send_message')).toBe(false);
      expect(replica.getState().sessionControl?.access).toBe('read_only');
    } finally { client.stop(); }
  }
});

it.each(['control', 'read_only'] as const)('publishes confirmed %s access only after automatic acquisition settles', async access => {
  const transport = new FakeTransport();
  const replica = new AgentReplica();
  const client = new RemoteSessionClient('agent-one', transport, replica, { requireSessionControl: true });
  try {
    client.start(); transport.open();
    transport.emit({ protocolVersion: '1.8.0', type: 'negotiated', sessionControl: true });
    const initial = { agentId: 'agent-one', access: 'read_only' as const, available: true, revision: 'initial' };
    transport.emit({ protocolVersion: '1.8.0', type: 'session_control', payload: initial });
    expect(replica.getState().sessionControl?.access).toBe('checking');
    const request = transport.sent.find(message => message.type === 'session_control_request');
    if (request?.type !== 'session_control_request') throw new Error('Missing control request');
    await expect(client.sendMessage('must not dispatch')).rejects.toMatchObject({ code: 'session_read_only' });
    expect(transport.sent.some(message => message.type === 'send_message')).toBe(false);
    const confirmed = { ...initial, access, available: false, ...(access === 'control' ? { token: 'private-proof' } : {}) };
    transport.emit({ protocolVersion: '1.8.0', type: 'session_control', payload: confirmed });
    expect(replica.getState().sessionControl?.access).toBe('checking');
    transport.emit({ protocolVersion: '1.8.0', type: 'session_control', payload: { ...confirmed, requestId: request.payload.requestId } });
    await transport.settle();
    expect(replica.getState().sessionControl?.access).toBe(access);
    expect(JSON.stringify(replica.getState().sessionControl)).not.toContain('private-proof');
  } finally { client.stop(); }
});

it('reconnects an unconfirmed control handshake instead of presenting a takeover decision', async () => {
  vi.useFakeTimers();
  const transport = new FakeTransport();
  const replica = new AgentReplica();
  const client = new RemoteSessionClient('agent-one', transport, replica, { requireSessionControl: true, connectionTimeoutMs: 20, operationTimeoutMs: 5, reconnectInitialDelayMs: 10 });
  const states: string[] = [];
  replica.subscribe(() => { const access = replica.getState().sessionControl?.access; if (access) states.push(access); });
  try {
    client.start(); transport.open();
    transport.emit({ protocolVersion: '1.8.0', type: 'negotiated', sessionControl: true });
    transport.emit({ protocolVersion: '1.8.0', type: 'session_control', payload: { agentId: 'agent-one', access: 'read_only', available: true, revision: 'initial' } });
    await vi.advanceTimersByTimeAsync(6);
    expect(transport.connections).toBe(1);
    await vi.advanceTimersByTimeAsync(25);
    expect(transport.connections).toBe(2);
    expect(states).not.toContain('read_only');
    expect(replica.getState().sessionControl?.access).toBe('checking');
  } finally { client.stop(); vi.useRealTimers(); }
});

it('pipelines socket history with subscription and waits for both confirmations', async () => {
  const transport = new FakeTransport();
  const replica = new AgentReplica();
  const client = new RemoteSessionClient('agent-one', transport, replica, {timelineRecovery: 'websocket'});
  const statuses: string[] = []; client.subscribeStatus(value => statuses.push(value));
  try {
    client.start(); transport.open();
    transport.emit({protocolVersion: '1.8.0', type: 'negotiated'});
    transport.emit(snapshot());
    const subscription = transport.sent.find(message => message.type === 'timeline_subscription')!;
    const request = transport.sent.find(message => message.type === 'timeline_request');
    expect(request?.type).toBe('timeline_request');
    if (request?.type !== 'timeline_request' || subscription.type !== 'timeline_subscription') throw new Error('Missing recovery requests');
    transport.emit(page('tail', [entry(1, 1, 'Recovered')], {requestId: request.payload.requestId}));
    await transport.settle();
    expect(statuses.at(-1)).toBe('catching_up');
    transport.emit({protocolVersion: '1.8.0', type: 'timeline_subscribed', payload: {requestId: subscription.payload.requestId, agentIds: ['agent-one']}});
    await transport.settle();
    expect(statuses.at(-1)).toBe('ready');
    expect(transport.timelineRequests).toHaveLength(0);
    expect(replica.getState().timeline.entries).toHaveLength(1);
  } finally { client.stop(); }
});

// I1 section 3: the control check runs alongside the subscription on the wire; only `ready` waits for the grant.
it('requests the subscription, control and the tail in one flight, and waits on none of them to send the next', async () => {
  const transport = new FakeTransport();
  const client = new RemoteSessionClient('agent-one', transport, new AgentReplica(), {timelineRecovery: 'websocket', requireSessionControl: true});
  const statuses: string[] = []; client.subscribeStatus(value => statuses.push(value));
  try {
    client.start(); transport.open();
    transport.emit({protocolVersion: '1.8.0', type: 'negotiated', sessionControl: true});
    transport.emit(snapshot());
    transport.emit({protocolVersion: '1.8.0', type: 'session_control', payload: {agentId: 'agent-one', access: 'read_only', available: true, revision: '1'}});
    // No reply yet: all three requests left in this one synchronous flight.
    expect(transport.sent.map(message => message.type)).toEqual(['negotiate', 'timeline_subscription', 'session_control_request', 'timeline_request']);
    const request = transport.sent.find(message => message.type === 'timeline_request')!;
    if (request.type !== 'timeline_request') throw new Error('Missing history');
    transport.emit(page('tail', [], {requestId: request.payload.requestId}));
    const subscription = transport.sent.find(message => message.type === 'timeline_subscription')!;
    if (subscription.type !== 'timeline_subscription') throw new Error('Missing subscription');
    transport.emit({protocolVersion: '1.8.0', type: 'timeline_subscribed', payload: {requestId: subscription.payload.requestId, agentIds: ['agent-one']}});
    await transport.settle(); expect(statuses.at(-1)).toBe('catching_up');
    const control = transport.sent.find(message => message.type === 'session_control_request')!;
    if (control.type !== 'session_control_request') throw new Error('Missing control');
    transport.emit({protocolVersion: '1.8.0', type: 'session_control', payload: {agentId: 'agent-one', requestId: control.payload.requestId, access: 'control', available: false, revision: '1', token: 'proof'}});
    await transport.settle(); expect(statuses.at(-1)).toBe('ready');
  } finally { client.stop(); }
});

it('follows socket recovery pages from the retained cursor without losing interleaved live events', async () => {
  const transport = new FakeTransport(); const replica = new AgentReplica();
  replica.applySnapshot(snapshot()); replica.applyHistory(page('tail', [entry(1, 1, 'Before disconnect')]));
  const client = new RemoteSessionClient('agent-one', transport, replica, {timelineRecovery: 'websocket'});
  let status = ''; client.subscribeStatus(value => {status = value;});
  const requests = () => transport.sent.filter(message => message.type === 'timeline_request');
  try {
    client.start(); transport.open(); transport.emit({protocolVersion: '1.8.0', type: 'negotiated'}); transport.emit(snapshot());
    const first = requests()[0]!; expect(first.payload).toMatchObject({direction: 'after', cursor: {epoch: 'epoch-one', seq: 1}});
    const subscription = transport.sent.find(message => message.type === 'timeline_subscription')!;
    if (subscription.type !== 'timeline_subscription') throw new Error('Missing subscription');
    transport.emit({protocolVersion: '1.8.0', type: 'timeline_subscribed', payload: {requestId: subscription.payload.requestId, agentIds: ['agent-one']}});
    transport.emit(page('after', [entry(2, 2, 'Second')], {requestId: first.payload.requestId, hasNewer: true}));
    await transport.settle();
    expect(status).toBe('catching_up');
    const second = requests()[1]!; expect(second.payload.cursor).toEqual({epoch: 'epoch-one', seq: 2});
    transport.emit(live(4, 'Live fourth'));
    transport.emit(page('after', [entry(3, 3, 'Third'), entry(4, 4, 'Live fourth')], {requestId: second.payload.requestId}));
    await transport.settle();
    expect(status).toBe('ready'); expect(replica.getState().timeline.nextSeq).toBe(5);
    expect(transport.timelineRequests).toHaveLength(0);
    expect(replica.getState().timeline.entries.map(item => item.seqEnd)).toEqual([1, 2, 3, 4]);
  } finally {client.stop();}
});

it('ignores retired socket history when a timeline replacement starts a fresh recovery', async () => {
  const transport = new FakeTransport(); const replica = new AgentReplica();
  const client = new RemoteSessionClient('agent-one', transport, replica, {timelineRecovery: 'websocket'});
  let status = ''; client.subscribeStatus(value => {status = value;});
  try {
    client.start(); transport.open(); transport.emit({protocolVersion: '1.8.0', type: 'negotiated'}); transport.emit(snapshot());
    const old = transport.sent.find(message => message.type === 'timeline_request')!;
    const subscription = transport.sent.find(message => message.type === 'timeline_subscription')!;
    if (old.type !== 'timeline_request' || subscription.type !== 'timeline_subscription') throw new Error('Missing recovery');
    transport.emit({protocolVersion: '1.8.0', type: 'timeline_subscribed', payload: {requestId: subscription.payload.requestId, agentIds: ['agent-one']}});
    transport.emit({protocolVersion: '1.8.0', type: 'timeline_replacement', payload: {agentId: 'agent-one', epoch: 'new-epoch'}});
    const current = transport.sent.filter(message => message.type === 'timeline_request').at(-1)!;
    expect(current.payload.requestId).not.toBe(old.payload.requestId);
    transport.emit(page('tail', [entry(1, 1, 'Obsolete')], {requestId: old.payload.requestId}));
    transport.emit(page('tail', [entry(1, 1, 'Current')], {requestId: current.payload.requestId, epoch: 'new-epoch', startCursor: {epoch: 'new-epoch', seq: 1}, endCursor: {epoch: 'new-epoch', seq: 1}}));
    await transport.settle();
    expect(status).toBe('ready'); expect(replica.getState().timeline.epoch).toBe('new-epoch');
    expect(replica.getState().timeline.entries).toEqual([entry(1, 1, 'Current')]);
  } finally {client.stop();}
});

it.each(['history', 'subscription'] as const)('reconnects when socket recovery lacks its %s confirmation', async missing => {
  vi.useFakeTimers();
  const transport = new FakeTransport(); const replica = new AgentReplica();
  const client = new RemoteSessionClient('agent-one', transport, replica, {timelineRecovery: 'websocket', connectionTimeoutMs: 100, reconnectInitialDelayMs: 10});
  let status = ''; client.subscribeStatus(value => {status = value;});
  try {
    client.start(); transport.open(); transport.emit({protocolVersion: '1.8.0', type: 'negotiated'}); transport.emit(snapshot());
    const request = transport.sent.find(message => message.type === 'timeline_request')!;
    const subscription = transport.sent.find(message => message.type === 'timeline_subscription')!;
    if (request.type !== 'timeline_request' || subscription.type !== 'timeline_subscription') throw new Error('Missing recovery');
    if (missing === 'history') transport.emit({protocolVersion: '1.8.0', type: 'timeline_subscribed', payload: {requestId: subscription.payload.requestId, agentIds: ['agent-one']}});
    else transport.emit(page('tail', [], {requestId: request.payload.requestId}));
    await vi.advanceTimersByTimeAsync(100);
    expect(status).toBe('disconnected');
    await vi.advanceTimersByTimeAsync(10);
    expect(transport.connections).toBe(2);
    transport.emit(page('tail', [entry(10, 10, 'Retired response')], {requestId: request.payload.requestId}));
    expect(replica.getState().timeline.entries).toHaveLength(0);
    client.stop(); expect(vi.getTimerCount()).toBe(0);
  } finally {client.stop(); vi.useRealTimers();}
});

it('exposes synchronized observation separately from native recovery and write authority', async () => {
  const transport = new FakeTransport();
  const replica = new AgentReplica();
  const client = new RemoteSessionClient('agent-one', transport, replica);
  const states: string[] = [];
  const unsubscribe = client.subscribeSessionState(state => states.push(state.runtime?.state ?? 'unknown'));
  try {
    client.start(); transport.open();
    transport.emit({ protocolVersion: '1.8.0', type: 'negotiated' });
    const restoring = snapshot();
    restoring.payload.runtimeInfo.connection = { state: 'restoring' };
    transport.emit(restoring);
    const subscription = transport.sent.at(-1)!;
    if (subscription.type !== 'timeline_subscription') throw new Error('Expected subscription');
    transport.emit({ protocolVersion: '1.8.0', type: 'timeline_subscribed', payload: { requestId: subscription.payload.requestId, agentIds: ['agent-one'] } });
    transport.resolveTimeline(page('tail', []));
    await transport.settle();
    expect(client.getSessionState()).toMatchObject({ synchronized: true, runtime: { state: 'restoring' }, operations: { send_message: { allowed: false, code: 'native_runtime_restoring' } } });
    replica.applySnapshot(snapshot());
    expect(client.getSessionState().operations.send_message).toEqual({ allowed: true });
    replica.setSessionControl({ access: 'read_only', available: true });
    expect(client.getSessionState()).toMatchObject({ synchronized: true, operations: { send_message: { allowed: false, code: 'session_read_only' } } });
    expect(states).toContain('restoring');
    expect(states).toContain('connected');
  } finally { unsubscribe(); client.stop(); }
});

it('resumes the session natively, then opens a new stream that acquires control, without a wasted acquire on the old one', async () => {
  const transport = new FakeTransport();
  const replica = new AgentReplica();
  const resumeNative = vi.fn(async () => {});
  const client = new RemoteSessionClient('agent-one', transport, replica, { controlExtension: { resumeNative }, reconnectInitialDelayMs: 1 });
  const nativeOwner = { kind: 'native_cli' as const, generation: 'native-one' };
  try {
    client.start(); transport.open();
    transport.emit({ protocolVersion: '1.8.0', type: 'negotiated', sessionControl: true });
    transport.emit(snapshot());
    const subscription = transport.sent.find(message => message.type === 'timeline_subscription')!;
    if (subscription.type !== 'timeline_subscription') throw new Error('Missing subscription');
    transport.emit({ protocolVersion: '1.8.0', type: 'timeline_subscribed', payload: subscription.payload });
    transport.resolveTimeline(page('tail', []));
    transport.emit({ protocolVersion: '1.8.0', type: 'session_control', payload: { agentId: 'agent-one', revision: 'native', access: 'read_only', available: false, nativeOwner } });
    const acquire = transport.sent.find(message => message.type === 'session_control_request');
    if (acquire?.type !== 'session_control_request') throw new Error('Missing acquisition');
    transport.emit({ protocolVersion: '1.8.0', type: 'session_control', payload: { agentId: 'agent-one', requestId: acquire.payload.requestId, revision: 'native', access: 'read_only', available: false, nativeOwner } });
    await transport.settle();
    const onRestoring = vi.fn();
    const taking = client.takeControl({ onRestoring });
    await transport.settle();
    expect(resumeNative).toHaveBeenCalledWith(nativeOwner, { checkOnly: false, signal: expect.any(AbortSignal) });
    expect(onRestoring).toHaveBeenCalledTimes(1);
    // No acquire goes to the old stream: the client opens a new one, which acquires on its own.
    expect(transport.sent.filter(message => message.type === 'session_control_request')).toHaveLength(1);
    await vi.waitFor(() => expect(transport.connections).toBe(2));
    transport.open();
    transport.emit({ protocolVersion: '1.8.0', type: 'negotiated', sessionControl: true });
    transport.emit(snapshot());
    const resubscribe = transport.sent.filter(message => message.type === 'timeline_subscription').at(-1)!;
    if (resubscribe.type !== 'timeline_subscription') throw new Error('Missing subscription');
    transport.emit({ protocolVersion: '1.8.0', type: 'timeline_subscribed', payload: resubscribe.payload });
    transport.emit({ protocolVersion: '1.8.0', type: 'session_control', payload: { agentId: 'agent-one', revision: 'restored', access: 'read_only', available: true } });
    const reacquire = transport.sent.filter(message => message.type === 'session_control_request').at(-1)!;
    if (reacquire.type !== 'session_control_request') throw new Error('Missing reacquisition');
    expect(reacquire.payload).toMatchObject({ action: 'acquire', revision: 'restored' });
    transport.emit({ protocolVersion: '1.8.0', type: 'session_control', payload: { agentId: 'agent-one', requestId: reacquire.payload.requestId, revision: 'restored', access: 'control', available: true, token: 'private' } });
    transport.resolveTimeline(page('after', []));
    await taking;
  } finally { client.stop(); }
});

it('reports unsupported native control without pretending browser takeover can resume the runtime', async () => {
  const transport = new FakeTransport();
  const client = new RemoteSessionClient('agent-one', transport, new AgentReplica());
  try {
    client.start(); transport.open();
    transport.emit({ protocolVersion: '1.8.0', type: 'negotiated', sessionControl: true });
    transport.emit({ protocolVersion: '1.8.0', type: 'session_control', payload: { agentId: 'agent-one', revision: 'native', access: 'read_only', available: false, nativeOwner: { kind: 'native_cli', generation: 'native-one' } } });
    await expect(client.takeControl()).rejects.toMatchObject({ code: 'native_control_unavailable' });
    expect(transport.sent.filter(message => message.type === 'session_control_request')).toHaveLength(1);
  } finally { client.stop(); }
});

it('stops a pending native-resume synchronization when the session lease is released', async () => {
  vi.useFakeTimers();
  const transport = new FakeTransport();
  const client = new RemoteSessionClient('agent-one', transport, new AgentReplica());
  try {
    const pending = client.takeControlAfterNativeResume();
    const result = expect(pending).rejects.toMatchObject({ code: 'native_handoff_unknown' });
    client.stop();
    await result;
    expect(transport.sent.some(message => message.type === 'session_control_request')).toBe(false);
  } finally { client.stop(); vi.useRealTimers(); }
});


it('retains uncertain handoff by owner generation for headless retries and new subscribers', async () => {
  const transport = new FakeTransport();
  const requests: { generation: string; checkOnly: boolean }[] = [];
  const client = new RemoteSessionClient('agent-one', transport, new AgentReplica(), { controlExtension: {
    async resumeNative(owner, options) { requests.push({ generation: owner.generation, checkOnly: options.checkOnly }); throw Object.assign(new Error('Reply lost'), { code: 'host_timeout' }); },
  } });
  try {
    client.start(); transport.open();
    transport.emit({ protocolVersion: '1.8.0', type: 'negotiated', sessionControl: true });
    const owner = (generation: string) => transport.emit({ protocolVersion: '1.8.0', type: 'session_control', payload: { agentId: 'agent-one', revision: generation, access: 'read_only', available: false, nativeOwner: { kind: 'native_cli', generation } } });
    owner('first');
    await expect(client.takeControl()).rejects.toMatchObject({ code: 'host_timeout' });
    const states: unknown[] = [];
    const stop = client.subscribeSessionState(state => states.push(state.handoff));
    expect(states.at(-1)).toMatchObject({ generation: 'first', phase: 'unknown' });
    await expect(client.takeControl()).rejects.toMatchObject({ code: 'host_timeout' });
    expect(requests).toEqual([{ generation: 'first', checkOnly: false }, { generation: 'first', checkOnly: true }]);
    expect(states).toContainEqual(expect.objectContaining({ phase: 'checking' }));
    owner('second');
    expect(client.getSessionState().handoff).toBeUndefined();
    await expect(client.takeControl()).rejects.toMatchObject({ code: 'host_timeout' });
    expect(requests.at(-1)).toEqual({ generation: 'second', checkOnly: false });
    stop();
  } finally { client.stop(); }
}, 2000);

it('retains uncertain handoffs when clients are destroyed and recreated in the same transport scope', async () => {
  const transport = new FakeTransport();
  const requests: boolean[] = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    const client = new RemoteSessionClient('agent-one', transport, new AgentReplica(), { controlExtension: {
      async resumeNative(_owner, options) {
        requests.push(options.checkOnly);
        throw Object.assign(new Error('Reply lost'), { code: 'host_timeout' });
      },
    } });
    try {
      client.start(); transport.open();
      transport.emit({ protocolVersion: '1.8.0', type: 'negotiated', sessionControl: true });
      transport.emit({ protocolVersion: '1.8.0', type: 'session_control', payload: { agentId: 'agent-one', revision: 'owner', access: 'read_only', available: false, nativeOwner: { kind: 'native_cli', generation: 'same-owner' } } });
      await expect(client.takeControl()).rejects.toMatchObject({ code: 'host_timeout' });
    } finally { client.stop(); }
  }
  expect(requests).toEqual([false, true]);
}, 2000);

it('reuses an explicit native-target scope across transport and public binding replacement', async () => {
  const scope = new SessionHandoffScope();
  const requests: boolean[] = [];
  for (const [agentId, handoffTarget, handoffScope] of [
    ['binding-a', 'host/provider/native', scope],
    ['binding-b', 'host/provider/native', scope],
    ['binding-c', 'other-host/provider/native', scope],
    ['binding-d', 'host/provider/native', new SessionHandoffScope()],
  ] as const) {
    const transport = new FakeTransport();
    const client = new RemoteSessionClient(agentId, transport, new AgentReplica(), { handoffScope, handoffTarget, controlExtension: {
      async resumeNative(_owner, options) { requests.push(options.checkOnly); throw new Error('Reply lost'); },
    } });
    try {
      client.start(); transport.open();
      transport.emit({ protocolVersion: '1.8.0', type: 'negotiated', sessionControl: true });
      transport.emit({ protocolVersion: '1.8.0', type: 'session_control', payload: { agentId, revision: 'owner', access: 'read_only', available: false, nativeOwner: { kind: 'native_cli', generation: 'same-owner' } } });
      await expect(client.takeControl()).rejects.toThrow('Reply lost');
    } finally { client.stop(); }
  }
  expect(requests).toEqual([false, true, false, false]);
}, 2000);

describe('settling a message the reader sent', () => {
  const refuse = (f: Awaited<ReturnType<typeof outgoingFixture>>, requestId: string) => f.transport.emit({ protocolVersion: '1.8.0', type: 'protocol_error', payload: {
    requestId, code: 'unsupported_operation', message: 'This session is read-only.', recoverable: false } });
  const sends = (f: Awaited<ReturnType<typeof outgoingFixture>>) => f.transport.sent.filter(message => message.type === 'send_message');

  it('deletes only a failed or an unconfirmed message, and keeps one that is sending or waiting for its echo', async () => {
    const f = await outgoingFixture();
    try {
      const accepted = f.client.sendMessage('Accepted');
      f.acknowledge(sends(f)[0]!.payload.requestId); await accepted;
      void f.client.sendMessage('Not yet answered');
      const [awaiting, sending] = f.replica.getState().outgoingMessages!;
      expect([awaiting?.status, sending?.status]).toEqual(['awaiting_echo', 'sending']);
      f.client.deleteMessage(sending!.id);
      f.client.deleteMessage(awaiting!.id);
      expect(f.replica.getState().outgoingMessages?.map(message => message.status)).toEqual(['awaiting_echo', 'sending']);
      f.replica.updateMessage(sending!.id, 'unconfirmed', 'Delivery is not confirmed.');
      f.replica.updateMessage(awaiting!.id, 'failed', 'Refused.');
      f.client.deleteMessage(sending!.id);
      f.client.deleteMessage(awaiting!.id);
      expect(f.replica.getState().outgoingMessages).toEqual([]);
    } finally { f.client.stop(); }
  });

  it('refuses to retry a message that is sending or waiting for its echo, and sends nothing', async () => {
    const f = await outgoingFixture();
    try {
      const accepted = f.client.sendMessage('Accepted');
      f.acknowledge(sends(f)[0]!.payload.requestId); await accepted;
      void f.client.sendMessage('Not yet answered');
      for (const message of f.replica.getState().outgoingMessages!) {
        await expect(f.client.retryMessage(message.id)).rejects.toMatchObject({ message: 'This message is not available to retry.' });
      }
      await expect(f.client.retryMessage('outgoing-unknown')).rejects.toMatchObject({ message: 'This message is not available to retry.' });
      expect(sends(f)).toHaveLength(2);
      expect(f.replica.getState().outgoingMessages?.map(message => message.status)).toEqual(['awaiting_echo', 'sending']);
    } finally { f.client.stop(); }
  });

  it('refuses to retry while the connection is not open, keeps the failed message as it was, and sends nothing', async () => {
    const f = await outgoingFixture({ requestId: () => 'send-one', scheduleReconnect: () => () => undefined });
    try {
      const send = f.client.sendMessage('Refused input');
      refuse(f, 'send-one');
      await expect(send).rejects.toThrow('This session is read-only.');
      const before = f.replica.getState().outgoingMessages;
      f.transport.disconnect();
      await expect(f.client.retryMessage(before![0]!.id)).rejects.toMatchObject({ code: 'connection_not_ready' });
      expect(f.replica.getState().outgoingMessages).toEqual(before);
      expect(sends(f)).toHaveLength(1);
    } finally { f.client.stop(); }
  });
});

describe('settling a message whose delivery is unknown, once the session is ready again (gap 5)', () => {
  /** A send cut off by a lost connection, then the reconnect: what the client asks, and the Host's answer. */
  async function cutOff() {
    let reconnect: (() => void) | undefined;
    const f = await outgoingFixture({ scheduleReconnect: (_delay, next) => { reconnect = next; return () => undefined; } });
    const send = f.client.sendMessage('Cut off');
    const operationId = (f.transport.sent.at(-1) as Extract<ClientMessage, { type: 'send_message' }>).payload.operationId;
    f.transport.disconnect();
    await expect(send).rejects.toMatchObject({ code: 'connection_disconnected' });
    expect(f.replica.getState().outgoingMessages?.[0]?.status).toBe('unconfirmed');
    reconnect!();
    f.transport.open();
    completeSubscription(f.transport);
    await f.transport.settle();
    const settlements = () => f.transport.sent.filter((message): message is Extract<ClientMessage, { type: 'send_message' }> => message.type === 'send_message' && message.payload.settle === true);
    return { ...f, operationId, settlements };
  }

  it('asks the Host once, with the same operation and sending nothing, and lets a message that arrived wait for its echo', async () => {
    const f = await cutOff();
    try {
      expect(f.settlements()).toHaveLength(1);
      expect(f.settlements()[0]!.payload).toMatchObject({ operationId: f.operationId, text: 'Cut off', settle: true });
      expect(f.transport.sent.filter(message => message.type === 'send_message' && !message.payload.settle)).toHaveLength(1);
      f.acknowledge(f.settlements()[0]!.payload.requestId);
      await f.transport.settle();
      expect(f.replica.getState().outgoingMessages).toMatchObject([{ status: 'awaiting_echo' }]);
      f.echo(1, 'Cut off');
      expect(f.replica.getState().outgoingMessages).toEqual([]);
    } finally { f.client.stop(); }
  });

  it('says Not sent for a message native history shows never arrived, and Retry sends it as a new message', async () => {
    const f = await cutOff();
    try {
      f.transport.emit({ protocolVersion: '1.8.0', type: 'protocol_error', payload: { requestId: f.settlements()[0]!.payload.requestId, code: 'input_not_delivered', message: 'This message did not reach the native CLI, so it was not sent.', recoverable: true } });
      await f.transport.settle();
      expect(f.replica.getState().outgoingMessages).toMatchObject([{ status: 'failed', error: 'This message did not reach the agent, so it was not sent. Retry sends it.', retryRequiresNewOperation: true }]);
      void f.client.retryMessage(f.replica.getState().outgoingMessages![0]!.id).catch(() => undefined);
      const retried = f.transport.sent.at(-1) as Extract<ClientMessage, { type: 'send_message' }>;
      expect(retried.payload).toMatchObject({ text: 'Cut off' });
      expect(retried.payload.settle).toBeUndefined();
      expect(retried.payload.operationId).not.toBe(f.operationId);
    } finally { f.client.stop(); }
  });

  it('leaves the message unknown for any other answer', async () => {
    const f = await cutOff();
    try {
      f.transport.emit({ protocolVersion: '1.8.0', type: 'protocol_error', payload: { requestId: f.settlements()[0]!.payload.requestId, code: 'operation_outcome_unknown', message: 'Not known yet.', recoverable: true } });
      await f.transport.settle();
      expect(f.replica.getState().outgoingMessages).toMatchObject([{ status: 'unconfirmed' }]);
    } finally { f.client.stop(); }
  });
});

it('sends a file read made while the session connects once the connection opens, and fails it when the connection stays closed', async () => {
  vi.useFakeTimers();
  const transport = new FakeTransport();
  const client = new RemoteSessionClient('agent-one', transport, new AgentReplica(), { requestId: () => 'early-read', operationTimeoutMs: 1_000 });
  try {
    client.start();
    const early = client.resolveResource('/work/neck/index.html');
    await vi.advanceTimersByTimeAsync(500);
    expect(transport.sent.filter(message => message.type === 'resource_resolve_request')).toEqual([]);
    transport.open();
    await vi.advanceTimersByTimeAsync(0);
    expect(transport.sent.filter(message => message.type === 'resource_resolve_request')).toHaveLength(1);
    const binding = { locator: '/work/neck/index.html', resourceId: 'page', status: 'available' as const };
    transport.emit({ protocolVersion: '1.8.0', type: 'resource_resolve_response', payload: { requestId: 'early-read', agentId: 'agent-one', binding,
      state: { status: 'available', mediaType: 'text/html', byteLength: 10, sha256: 'digest' } } });
    await expect(early).resolves.toEqual(binding);

    transport.disconnect();
    const late = client.resolveResource('/work/neck/notes.html');
    const refused = expect(late).rejects.toMatchObject({ code: 'connection_not_ready' });
    await vi.advanceTimersByTimeAsync(1_000);
    await refused;
  } finally { client.stop(); vi.useRealTimers(); }
});
