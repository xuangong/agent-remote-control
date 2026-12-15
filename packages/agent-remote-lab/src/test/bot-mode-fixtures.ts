import 'fake-indexeddb/auto';
import { act, createElement, useContext, useState } from 'react';
import { vi } from 'vitest';
import { PROTOCOL_VERSION, applyGroupOperation, type AgentChildSession, createWindowView, type WindowGroup, type SessionSuccessionReplay, type ProjectedTimelineEntry, type SessionTitleUpdate } from '@orchardworks/agent-remote-protocol';
import type { AgentReplicaState } from '@orchardworks/agent-client';
import { SessionDraftStore, SessionOutboxStore, SessionReadStore, SessionStateStore, WindowWorkspaceClient, type RemoteTransportListener, type SessionDraftsFrame, type SessionOutboxFrame, type SessionReadsFrame, type SessionStatesFrame } from '@orchardworks/agent-client';
import { App, type LabTransport } from '../App.js';
import { DirectoryError, SessionDirectoryClient } from '../kernel/directory-client.js';
import * as workspaceHooks from '../features/windows/useWindowWorkspace.js';
import * as successionHooks from '../hooks/useSessionSuccession.js';
import { replicaState } from './fixtures.js';
import { render, unmount } from './setup.js';
import { WorkspaceReady } from '../kernel/workspace-access.js';
import { loadScreens } from '../app/lazy-screens.js';

// A mounted Workbench has its on-demand sheets and dialogs warmed, as a page that has been idle after its first rows; they load when
// the test file loads, so no test's time counts them.
await loadScreens();

export const botTarget = (id: string) => ({ hostId: 'local', providerId: 'recorded', nativeSessionId: id, title: id });
export function botGroup(id: string, section = true): WindowGroup {
  return { window: { schemaVersion: 3, id, revision: 0, title: id, selectedPrimaryViewId: `${id}2`, selectedViewId: `${id}2`,
    views: [createWindowView(`${id}1`, botTarget(`${id}1`), 'primary'), createWindowView(`${id}2`, botTarget(`${id}2`), 'primary')] },
    // Its bots are named as their sessions are titled, so a test finds a bot by the name it reads.
    ...(section ? { bots: { rank: id.toLowerCase(), members: { [`${id}1`]: { name: `${id}1` }, [`${id}2`]: { name: `${id}2` } } } } : {}) };
}
export function seedGroup(scope: string, group: WindowGroup) {
  localStorage.setItem(`agent-remote:recovery:${scope}:shared-window:${group.window.id}`, JSON.stringify(group));
}
export async function until(check: () => void) {
  await vi.waitFor(async () => { await act(async () => {}); check(); }, { timeout: 3000, interval: 5 });
}
export function visibleButton(container: ParentNode, label: string) {
  return [...container.querySelectorAll<HTMLButtonElement>('button')].find(button =>
    (button.getAttribute('aria-label') ?? button.textContent?.trim()) === label && !button.closest('[hidden]'))!;
}
export async function mountBotApp(scope: string, options: { hosted?: boolean; holdMessages?: boolean; timeline?: ProjectedTimelineEntry[]; holdInspect?: boolean; serverProviders?: boolean;
  /** The listed Host: offline, or with a Controller that delivers from the outbox. */
  host?: { online?: boolean; outbox?: 1 };
  /** Sessions the Host reports missing when the page attaches them. */
  missing?: readonly string[];
  /** Native subagents a session reports, by the parent's native session id; the Host attaches each as a child session. */
  children?: Readonly<Record<string, readonly AgentChildSession[]>>;
  /** What a session's snapshot says beyond the default, by native session id: a subagent's capabilities, or a request waiting for the person. */
  snapshots?: Readonly<Record<string, Partial<NonNullable<AgentReplicaState['agent']>>>>;
  /** The session's changeable settings: the Provider offers them and takes a change. */
  settings?: NonNullable<AgentReplicaState['agent']>['runtimeInfo']['settings'] } = {}) {
  let workspace!: ReturnType<typeof workspaceHooks.useWindowWorkspace>;
  let succession!: ReturnType<typeof successionHooks.useSessionSuccession>;
  // A desktop window, where Bot mode's details sit beside the conversation (jsdom's own is 1024 px wide, where they wait to be opened).
  const viewport = window.innerWidth;
  window.innerWidth = 1440;
  const useWorkspace = workspaceHooks.useWindowWorkspace, useSuccession = successionHooks.useSessionSuccession;
  const workspaceSpy = vi.spyOn(workspaceHooks, 'useWindowWorkspace').mockImplementation((...args) => { workspace = useWorkspace(...args); return workspace; });
  const successionSpy = vi.spyOn(successionHooks, 'useSessionSuccession').mockImplementation((...args) => { succession = useSuccession(...args); return succession; });
  const hostedGroups = new Map<string, WindowGroup>();
  let releaseInspect!: () => void;
  const inspectGate = new Promise<void>(resolve => { releaseInspect = resolve; });
  for (let index = 0; index < localStorage.length; index++) { const key = localStorage.key(index)!; if (key.startsWith(`agent-remote:recovery:${scope}:shared-window:`)) { try { const group = JSON.parse(localStorage.getItem(key)!); if (group.window) hostedGroups.set(group.window.id, group); } catch {} } }
  if (options.hosted) {
    vi.spyOn(WindowWorkspaceClient.prototype, 'listGroups').mockImplementation(async () => [...hostedGroups.values()]);
    vi.spyOn(WindowWorkspaceClient.prototype, 'inspect').mockImplementation(async id => {
      // A held read keeps a cached Window provisional (a cold start) until the test releases it.
      if (options.holdInspect) await inspectGate;
      const group = hostedGroups.get(id); if (!group) throw new Error('Group unavailable'); return group;
    });
    vi.spyOn(WindowWorkspaceClient.prototype, 'changes').mockImplementation((_id, _revision, signal) => new Promise((_resolve, reject) => { signal.addEventListener('abort', () => reject(signal.reason), { once: true }); }));
    vi.spyOn(WindowWorkspaceClient.prototype, 'mutate').mockImplementation(async (id, mutation) => { const group = applyGroupOperation(hostedGroups.get(id)!, mutation.operation); hostedGroups.set(id, group); return { ...group, result: { operationId: mutation.operationId, status: 'committed', revision: group.window.revision, committedAt: Date.now(), expiresAt: Date.now() + 86400000 } }; });
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'Fixture route unavailable.' }, { status: 404 })));
  }
  let replays: SessionSuccessionReplay[] = [];
  const acknowledgements: Array<() => void> = [];
  const activityListeners = new Map<string, RemoteTransportListener>();
  /** Each conversation's stream, by agent, as the Host would push to it. */
  const conversationListeners = new Map<string, Set<RemoteTransportListener>>();
  const titleListeners = new Set<(session: SessionTitleUpdate) => void>();
  // Shared session states and read positions, as the Relay pushes them on the states channel.
  const sharedStates = new SessionStateStore(), sharedReads = new SessionReadStore();
  const markedReads: Array<{ nativeSessionId: string; readAt: number; unread?: true }> = [];
  // Drafts shared across devices, as the Relay keeps them, and the ones this page saved.
  const sharedDrafts = new SessionDraftStore(), savedDrafts: Array<{ nativeSessionId: string; text: string }> = [];
  let draftRevision = 1000;
  // The outbox, as the Relay keeps it, and what this page queued and cancelled.
  const sharedOutbox = new SessionOutboxStore(), queued: Array<{ id: string; nativeSessionId: string; text: string }> = [], cancelled: string[] = [];
  const attachments: string[] = [], sendMessages: Array<{ agentId: string; text?: string }> = [];
  const settingChanges: Array<{ agentId: string; settingId: string; value: string }> = [];
  const interactionResponses: Array<{ agentId: string; requestId: string; response: unknown }> = [];
  const snapshot = (agentId: string) => ({ ...replicaState.agent!, id: agentId, status: 'idle' as const, ...options.snapshots?.[agentId.slice(6)],
    ...(options.settings ? { capabilities: { ...replicaState.agent!.capabilities, sessionSettings: true } } : {}),
    runtimeInfo: { ...replicaState.agent!.runtimeInfo, sessionId: agentId.slice(6), connection: { state: 'connected' as const }, ...(options.settings ? { settings: options.settings } : {}),
      ...(options.children?.[agentId.slice(6)] ? { childSessions: [...options.children[agentId.slice(6)]!] } : {}) } });
  const timeline = (agentId: string, requestId = 'timeline'): Awaited<ReturnType<LabTransport['fetchTimeline']>> => ({ protocolVersion: PROTOCOL_VERSION, type: 'timeline_page' as const, payload: {
    requestId, agentId, epoch: `epoch-${agentId}`, direction: 'tail' as const, reset: false, staleCursor: false, gap: false,
    window: { minSeq: 1, maxSeq: options.timeline?.at(-1)?.seqEnd ?? 0, nextSeq: (options.timeline?.at(-1)?.seqEnd ?? 0) + 1 }, startCursor: null, endCursor: null, entries: options.timeline ?? [], hasOlder: false, hasNewer: false, error: null,
  } });
  const transport: LabTransport = {
    watchSessionStates: listener => sharedStates.subscribe(listener),
    watchSessionReads: listener => sharedReads.subscribe(listener),
    markSessionRead: (session, readAt, marking) => { if (sharedReads.advance(session, readAt, !!marking?.unread)) markedReads.push({ nativeSessionId: session.nativeSessionId, readAt, ...(marking?.unread ? { unread: true as const } : {}) }); },
    watchSessionDrafts: listener => sharedDrafts.subscribe(listener),
    watchSessionOutbox: listener => sharedOutbox.subscribe(listener),
    queueMessage: async (session, text) => {
      const entry = { id: `00000000-0000-4000-8000-${(queued.length + 1).toString(16).padStart(12, '0')}`, hostId: session.hostId, providerId: session.providerId,
        nativeSessionId: session.nativeSessionId, text, createdAt: Date.now(), status: 'waiting' as const };
      queued.push({ id: entry.id, nativeSessionId: session.nativeSessionId, text });
      sharedOutbox.accept(entry);
      return entry;
    },
    cancelQueuedMessage: async id => { cancelled.push(id); sharedOutbox.remove(id); },
    retryQueuedMessage: async id => { const entry = sharedOutbox.view().all().find(item => item.id === id)!; sharedOutbox.accept({ ...entry, status: 'waiting' }); return { ...entry, status: 'waiting' }; },
    saveSessionDraft: async (session, text) => {
      savedDrafts.push({ nativeSessionId: session.nativeSessionId, text });
      const draft = { hostId: session.hostId, providerId: session.providerId, nativeSessionId: session.nativeSessionId, text, revision: ++draftRevision };
      sharedDrafts.accept(draft);
      return draft;
    },
    listProviders: async () => options.hosted && !options.serverProviders ? [] : [{ providerId: 'recorded', displayName: 'Recorded Provider' }],
    createAgent: async () => { throw new Error('No session creation in this fixture.'); },
    resumeAgent: async () => { throw new Error('Use directory attachment.'); },
    fetchSnapshot: async agentId => ({ protocolVersion: PROTOCOL_VERSION, type: 'agent_snapshot', payload: snapshot(agentId) }),
    fetchTimeline: async agentId => timeline(agentId),
    connect: (agentId: string, listener: RemoteTransportListener) => {
      queueMicrotask(() => listener.onOpen());
      return { close() { if (activityListeners.get(agentId) === listener) activityListeners.delete(agentId); }, send(message) {
        if (message.type === 'negotiate') {
          listener.onMessage({ protocolVersion: PROTOCOL_VERSION, type: 'negotiated', sessionControl: true });
          if (message.observation === 'activity') { activityListeners.set(agentId, listener); listener.onMessage({ protocolVersion: PROTOCOL_VERSION, type: 'agent_activity', payload: { agentId, status: 'idle' } }); return; }
          conversationListeners.set(agentId, (conversationListeners.get(agentId) ?? new Set()).add(listener));
          listener.onMessage({ protocolVersion: PROTOCOL_VERSION, type: 'session_control', payload: { agentId, revision: 'control', access: 'control', available: false, token: 'token' } });
          listener.onMessage({ protocolVersion: PROTOCOL_VERSION, type: 'agent_snapshot', payload: snapshot(agentId) });
        } else if (message.type === 'timeline_subscription') listener.onMessage({ protocolVersion: PROTOCOL_VERSION, type: 'timeline_subscribed', payload: { requestId: message.payload.requestId, agentIds: [agentId] } });
        else if (message.type === 'timeline_request') listener.onMessage(timeline(agentId, message.payload.requestId));
        else if (message.type === 'session_control_request') listener.onMessage({ protocolVersion: PROTOCOL_VERSION, type: 'session_control', payload: { agentId, requestId: message.payload.requestId, revision: 'control', access: 'control', available: false, token: 'token' } });
        else if (message.type === 'set_session_setting') {
          settingChanges.push({ agentId, settingId: message.payload.settingId, value: message.payload.value });
          listener.onMessage({ protocolVersion: PROTOCOL_VERSION, type: 'command_acknowledged', payload: { agentId, requestId: message.payload.requestId, command: 'set_session_setting' } });
        } else if (message.type === 'interaction_response') {
          interactionResponses.push({ agentId, requestId: message.payload.requestId, response: message.payload.response });
          listener.onMessage({ protocolVersion: PROTOCOL_VERSION, type: 'command_acknowledged', payload: { agentId, requestId: message.payload.requestId, command: 'interaction_response' } });
        } else if (message.type === 'send_message') {
          sendMessages.push({ agentId, text: 'text' in message.payload ? message.payload.text : undefined });
          const acknowledge = () => listener.onMessage({ protocolVersion: PROTOCOL_VERSION, type: 'command_acknowledged', payload: { agentId, requestId: message.payload.requestId, command: 'send_message' } });
          if (options.holdMessages) acknowledgements.push(acknowledge); else acknowledge();
        }
      } };
    }, onDiagnostic: () => () => {}, onProtocolMessage: () => () => {},
    onSessionTitle: listener => { titleListeners.add(listener); return () => titleListeners.delete(listener); },
  };
  if (options.hosted) {
    transport.fetchSessionSuccessions = async () => ({ version: 1, successions: replays, nextCursor: null });
    transport.fetchSessionSuccessionCurrent = async roleId => { const latest = replays.find(item => item.projection.role.id === roleId)!; return { version: 1, role: latest.projection.role, locator: latest.to }; };
    transport.fetchSessionSuccessionOperation = async (_roleId, operationId) => replays.find(item => item.projection.receipt.operationId === operationId)!;
  }
  const directory = new SessionDirectoryClient(scope);
  vi.spyOn(directory, 'list').mockResolvedValue({ items: [{ ...botTarget('Other'), createdAt: '2026-11-08', updatedAt: '2026-11-08', state: 'idle' }], hasMore: false, revision: '1' });
  vi.spyOn(directory, 'workspaces').mockResolvedValue({ workspaces: [] });
  vi.spyOn(directory, 'attach').mockImplementation(async (_provider, nativeSessionId) => {
    attachments.push(nativeSessionId);
    if (options.missing?.includes(nativeSessionId)) throw new DirectoryError('The native runtime could not find this session.', 'native_session_unavailable', 404);
    return { agentId: `agent-${nativeSessionId}`, nativeSessionId };
  });
  vi.spyOn(directory, 'attachChild').mockImplementation(async (_provider, _parent, nativeSessionId) => {
    attachments.push(nativeSessionId);
    return { agentId: `agent-${nativeSessionId}`, nativeSessionId };
  });
  let setAccessReady!: (ready: boolean) => void, setScope!: (scope: string) => void;
  let hostOnline = options.host?.online ?? true;
  const hostService = { hosts: async () => ({ hosts: options.hosted ? [{ id: 'local', name: 'Test Host', online: hostOnline, sessionControl: true as const, access: 'owner' as const, ...(options.host?.outbox ? { outbox: options.host.outbox } : {}),
    providers: [{ providerId: 'recorded', displayName: 'Recorded Provider' }] }] : [] }), pair: async () => { throw new Error('No pairing.'); } };
  function Access() {
    const inheritedReady = useContext(WorkspaceReady);
    const [ready, setReady] = useState(true), [baseUrl, changeScope] = useState(scope); setAccessReady = setReady; setScope = changeScope;
    return createElement(WorkspaceReady.Provider, { value: inheritedReady && ready }, createElement(App, { baseUrl, directory, transport, userScoped: options.hosted, hostService }));
  }
  const container = await render(createElement(Access));
  return { container, workspace: () => workspace, succession: () => succession, sendMessages, settingChanges, interactionResponses, attachments, transport, hostedGroups, setAccessReady: (ready: boolean) => setAccessReady(ready), setScope: (scope: string) => setScope(scope), setReplays(value: SessionSuccessionReplay[]) { replays = value; },
    activityListeners, releaseInspect: () => releaseInspect(),
    /** Whether the Host list reports the Host online from now on. */
    setHostOnline(online: boolean) { hostOnline = online; },
    /** A conversation's agent status, as its Host pushes it. */
    emitStatus(agentId: string, status: 'running' | 'idle' | 'waiting') {
      const current = snapshot(agentId);
      for (const listener of conversationListeners.get(agentId) ?? []) listener.onMessage({ protocolVersion: PROTOCOL_VERSION, type: 'agent_update',
        payload: { ...current, status, runtimeInfo: { ...current.runtimeInfo, status } } });
    },
    /** Session states (with reply facts) as the Relay shares them. */
    emitStates(frame: Omit<SessionStatesFrame, 'protocolVersion' | 'type'>) { sharedStates.apply({ protocolVersion: PROTOCOL_VERSION, type: 'session_states', ...frame }); },
    /** The account's read positions as the Relay shares them. */
    emitReads(frame: Omit<SessionReadsFrame, 'protocolVersion' | 'type'>) { sharedReads.apply({ protocolVersion: PROTOCOL_VERSION, type: 'session_reads', ...frame }); },
    markedReads,
    /** The account's drafts as the Relay shares them; revisions above 1000 are this page's saves. */
    emitDrafts(frame: Omit<SessionDraftsFrame, 'protocolVersion' | 'type'>) { sharedDrafts.apply({ protocolVersion: PROTOCOL_VERSION, type: 'session_drafts', ...frame }); },
    savedDrafts,
    /** The account's outbox as the Relay shares it. */
    emitOutbox(frame: Omit<SessionOutboxFrame, 'protocolVersion' | 'type' | 'entries'> & { entries?: SessionOutboxFrame['entries'] }) { sharedOutbox.apply({ protocolVersion: PROTOCOL_VERSION, type: 'session_outbox', entries: [], ...frame }); },
    queued, cancelled,
    releaseMessages() { for (const acknowledge of acknowledgements.splice(0)) acknowledge(); },
    /** A native title the Host reports for a session, as the Relay pushes it. */
    emitTitle(session: SessionTitleUpdate) { for (const listener of titleListeners) listener(session); },
    button: (label: string) => visibleButton(container, label),
    /** A bot's row in Bot mode's list, by its place: for a bot whose name the test does not set. */
    row: (groupId: string, viewId: string) => container.querySelector<HTMLButtonElement>(`nav[aria-label="Chats"] [data-bot-place='${JSON.stringify([groupId, viewId])}']`)!,
    /** Goes to a destination of the rail (or of the phone's tab bar): Chats, Windows or Settings. */
    async go(destination: 'Chats' | 'Windows' | 'Settings') {
      const tab = destination === 'Settings' ? 'Me' : destination;
      const target = container.querySelector<HTMLButtonElement>(`.lab-rail button[aria-label="${destination}"]`)
        ?? [...container.querySelectorAll<HTMLButtonElement>('.lab-tab')].find(item => item.textContent === tab);
      if (!target) throw new Error(`No ${destination} in the rail or the tab bar`);
      await act(async () => target.click());
    },
    async switchMode(mode: 'window' | 'bot') { await this.go(mode === 'bot' ? 'Chats' : 'Windows'); },
    async close() { await unmount(container); workspaceSpy.mockRestore(); successionSpy.mockRestore(); window.innerWidth = viewport; },
  };
}
