import 'fake-indexeddb/auto';
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { PROTOCOL_VERSION, type ClientMessage } from '@orchardworks/agent-remote-protocol';
import type { RemoteAgentTransport, RemoteServerMessage, RemoteTransportListener } from '@orchardworks/agent-client';
import { buildSnapshot, buildTailPage } from '@orchardworks/agent-client/testing';
import { SessionDirectoryClient } from '../kernel/directory-client.js';
import { DraftStore } from '../kernel/draft-store.js';
import { EndedWorkSessionsContext, unopenableSessions } from '../kernel/ended-work-sessions.js';
import { SessionViewOperationsContext } from './session-view-operations.js';
import { render } from '../test/setup.js';
import { SessionConversation } from './SessionConversation.js';

// An ended sub-session opens read-only from the Relay's journal: the page asks for the journal only, never the ordinary attach, and its
// composer is replaced by an Ended note. When the Relay keeps no history of it, the page says it cannot be opened and its rows learn so.
afterEach(() => { vi.restoreAllMocks(); });

function relay(agentId: string, nativeSessionId: string): RemoteAgentTransport {
  const snapshot = buildSnapshot({ id: agentId, providerId: 'recorded', nativeSessionId, runtimeInfo: { providerId: 'recorded', sessionId: nativeSessionId, status: 'idle' } });
  return {
    fetchSnapshot: async () => ({ protocolVersion: PROTOCOL_VERSION, type: 'agent_snapshot', payload: snapshot }),
    fetchTimeline: async () => buildTailPage([], { agentId }),
    onDiagnostic: () => () => {}, onProtocolMessage: () => () => {},
    connect(_agent: string, listener: RemoteTransportListener) {
      const emit = (message: RemoteServerMessage) => listener.onMessage(message);
      queueMicrotask(() => listener.onOpen());
      return { close() {}, send(message: ClientMessage) {
        if (message.type === 'negotiate') { emit({ protocolVersion: PROTOCOL_VERSION, type: 'negotiated', sessionControl: true }); emit({ protocolVersion: PROTOCOL_VERSION, type: 'agent_snapshot', payload: snapshot }); }
        else if (message.type === 'timeline_subscription') emit({ protocolVersion: PROTOCOL_VERSION, type: 'timeline_subscribed', payload: { requestId: message.payload.requestId, agentIds: [agentId] } });
      } };
    },
  } as unknown as RemoteAgentTransport;
}

/** journal: the Relay's answer to the read-only open, as a response or as what the client returns. */
async function open(nativeSessionId: string, ended: boolean, journal: (() => Promise<{ agentId: string; nativeSessionId: string }>) | Response) {
  const target = { hostId: 'host', providerId: 'recorded', nativeSessionId, title: 'Native process lifecycle' };
  const scope = `ended-${crypto.randomUUID()}`, transport = relay(`${nativeSessionId}-agent`, nativeSessionId);
  const directory = new SessionDirectoryClient('http://fixture', journal instanceof Response ? (async () => journal) as unknown as typeof fetch : undefined, 'host');
  const attach = vi.spyOn(directory, 'attach').mockResolvedValue({ agentId: `${nativeSessionId}-agent`, nativeSessionId });
  const attachEnded = journal instanceof Response ? vi.spyOn(directory, 'attachEnded') : vi.spyOn(directory, 'attachEnded').mockImplementation(journal);
  const container = await render(<EndedWorkSessionsContext.Provider value={{ endedAt: session => ended && session.nativeSessionId === nativeSessionId ? 1 : undefined }}>
    <SessionViewOperationsContext.Provider value={{ storageScope: scope, transport, enabled: true, directory: () => { throw new Error('Unused'); }, refreshSettled: async () => {}, resolveTarget: () => ({ target }) }}>
      <SessionConversation target={target} viewId="view" familyRoot={false} entries={[target]} onNavigate={async () => {}} directoryFor={() => directory} baseUrl="http://fixture" storageScope={scope}
        hostLabel="Host" compact={false} active offline={false} transport={transport} draftStore={new DraftStore(scope)} />
    </SessionViewOperationsContext.Provider></EndedWorkSessionsContext.Provider>);
  await act(async () => { for (let turn = 0; turn < 10; turn++) await Promise.resolve(); });
  return { container, attach, attachEnded, target };
}

it('opens an ended sub-session from the journal only, and an Ended note takes the composer\'s place', async () => {
  const f = await open('ended-1', true, async () => ({ agentId: 'ended-1-agent', nativeSessionId: 'ended-1' }));
  expect(f.attachEnded).toHaveBeenCalledTimes(1);
  expect(f.attach).not.toHaveBeenCalled();
  expect(f.container.querySelector('.lab-composer-ended')?.textContent).toBe('Ended. This sub-session takes no more messages; its conversation is kept to read.');
  expect(f.container.querySelector<HTMLElement>('.lab-composer-input-shell')?.hidden).toBe(true);
});

it('opens a sub-session that has not ended as before, with its composer', async () => {
  const f = await open('live-1', false, async () => { throw new Error('Unused'); });
  expect(f.attach).toHaveBeenCalledTimes(1);
  expect(f.attachEnded).not.toHaveBeenCalled();
  expect(f.container.querySelector('.lab-composer-ended')).toBeNull();
});

it('says an ended sub-session of which no history is kept cannot be opened, and records it for its rows', async () => {
  const f = await open('lost-1', true, new Response(JSON.stringify({ code: 'session_history_unavailable', error: 'This session has ended and the Relay keeps no history of it.' }), { status: 404, headers: { 'content-type': 'application/json' } }));
  expect(unopenableSessions.has(f.target)).toBe(true);
  expect(f.container.querySelector('[role="alert"]')?.textContent).toContain('no history of it is kept, so it cannot be opened');
  expect(f.attach).not.toHaveBeenCalled();
});
