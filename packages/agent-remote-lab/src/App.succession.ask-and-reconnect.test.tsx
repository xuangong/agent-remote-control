import { writeDeviceProcessMode } from './conversation/useProcessMode.js';
import 'fake-indexeddb/auto';
import { type ComponentProps } from 'react';
import { WebSocket } from 'ws';
import { beforeAll, expect, it, vi } from 'vitest';
import { createWindowView, type WorkspaceWindow, type ProjectedTimelineEntry, type SessionSuccessionReplay, type Team } from '@orchardworks/agent-remote-protocol';
import { App } from './App.js';
import { type OpenedSession, type SuccessionDescription } from './kernel/directory-client.js';
import { DraftStore } from './kernel/draft-store.js';
import { readCompositionDocument, parseComposition, saveCompositionDocument, createCompositionDocument, createCompositionSlot, createAskOwner } from './kernel/session-composition.js';
import { flushRecoveryWrites } from './kernel/recovery-writes.js';
import * as trackingHooks from './features/sessions/useSessionTracking.js';
import * as askHooks from './features/team/useAskConversations.js';
import * as successionHooks from './hooks/useSessionSuccession.js';
import { ForkStore, referenceForkContext } from './kernel/session-forks.js';
import { sessionKey } from './kernel/session-tree.js';
import { saveTrackedSessions } from './kernel/tracking-state.js';
import * as remoteReact from '@orchardworks/agent-client-web/react';
import * as imageDrafts from '@orchardworks/agent-client-web/browser';
import * as managerComponents from './features/sessions/ChatSessionManager.js';
import { act, cleanups, committed, editVisiblePrompt, failureFixture, native, setGlobalAskVisible, settleApp, settleAppEagerly, testDeadline, visibleQuery, waitFor } from './App.succession.fixture.js';
import { loadScreens } from './app/lazy-screens.js';

// The succession dialog and the previews are chunks the page warms when idle; a test opens them as a settled page would.
beforeAll(() => loadScreens());

it('keeps post-upgrade view preferences and owners when opening the same Window in a new tab', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
  const real = successionHooks.useSessionSuccession, realAsk = askHooks.useAskConversations, realManager = managerComponents.ChatSessionManager;
  let succession!: ReturnType<typeof real>, ask!: ReturnType<typeof realAsk>, manager!: ComponentProps<typeof realManager>;
  vi.spyOn(successionHooks, 'useSessionSuccession').mockImplementation((...args) => { succession = real(...args); return succession; });
  vi.spyOn(askHooks, 'useAskConversations').mockImplementation((...args) => { ask = realAsk(...args); return ask; });
  vi.spyOn(managerComponents, 'ChatSessionManager').mockImplementation(props => { manager = props; return realManager(props); });
  const f = await failureFixture(false, 'B', false, '', { chain: [] });
  await settleAppEagerly(() => expect(succession.binding?.session.nativeSessionId).toBe('A'));
  await act(async () => manager.onOpen({ hostId: 'host', providerId: 'recorded', nativeSessionId: 'D', title: 'Post-upgrade D' }));
  await settleAppEagerly(() => expect(succession.binding?.session.nativeSessionId).toBe('D'));
  const windowId = new URL(window.location.href).searchParams.get('window')!;
  const original = structuredClone(succession.desired!.slot), owner = succession.ownerFor(original.id);
  await act(async () => ask.toggle(succession.binding!.session, owner));
  const primary = () => visibleQuery(f.view, '.lab-primary-conversation')!;
  // The device's process default is chosen in Settings > Assistants, and every tab follows it.
  await act(async () => writeDeviceProcessMode('full'));
  await f.newTab('D', windowId);
  await settleAppEagerly(() => expect(succession.binding?.session.nativeSessionId).toBe('D'));
  expect(succession.desired?.slot.id).toBe(original.id);
  expect(succession.desired?.slot.owners).toEqual(original.owners);
  expect(succession.ownerFor(original.id)).toBe(owner);
  expect(ask.isEnabled(succession.binding!.session, owner)).toBe(true);
  expect(localStorage.getItem('agent-remote:process-mode')).toBe('full');
  expect(f.frames.filter(frame => frame.message && ['send_message', 'execute_command', 'image_upload_begin'].includes(frame.message.type))).toEqual([]);
});

it('keeps a synchronized native binding alive while composition replay is pending', async () => {
  const real = successionHooks.useSessionSuccession;
  let succession!: ReturnType<typeof real>, options!: Parameters<typeof real>[0];
  vi.spyOn(successionHooks, 'useSessionSuccession').mockImplementation((...args) => { options = args[0]; succession = real(...args); return succession; });
  const f = await failureFixture(false, 'B');
  const releaseAttach = f.holdAttach('B');
  let releaseCurrent = () => {};
  const nativeSetTimeout = globalThis.setTimeout;
  const deadlineSpy = vi.spyOn(globalThis, 'setTimeout').mockImplementation((callback, delay, ...args) => {
    if (delay === 15000) return nativeSetTimeout(callback, 200, ...args);
    return nativeSetTimeout(callback, delay, ...args);
  });
  try {
    await settleAppEagerly(() => expect(f.requests.some(request => request.url.endsWith('/attach') && request.body?.nativeSessionId === 'B')).toBe(true));
    releaseCurrent = f.holdCurrent();
    const currentRequests = f.requests.filter(request => request.url.includes('/session-successions/current')).length;
    let outcome = 'pending', failure: unknown;
    await act(async () => { void succession.refreshCommitted('primary-op-2').then(() => { outcome = 'confirmed'; }, error => { outcome = 'failed'; failure = error; }); });
    await settleAppEagerly(() => expect(f.requests.filter(request => request.url.includes('/session-successions/current')).length).toBeGreaterThan(currentRequests));
    await act(async () => releaseAttach());
    const nativeConnection = () => options.connections.find({ hostId: 'host', providerId: 'recorded', nativeSessionId: 'B' });
    await settleApp(() => {
      expect(nativeConnection()?.replica.getState().agent?.runtimeInfo.sessionId).toBe('B');
      expect(nativeConnection()?.replica.getState().timeline.initialized).toBe(true);
      expect(nativeConnection()?.client.getSessionState().synchronized).toBe(true);
      expect(nativeConnection()?.client.getSessionState().runtime?.state).toBe('connected');
      expect(nativeConnection()?.client.getSessionState().controlChecking).toBe(false);
      expect(nativeConnection()?.client.getSessionState().recovering).toBe(false);
    });
    const synchronizedConnection = nativeConnection()!;
    deadlineSpy.mockRestore();
    expect(outcome).toBe('pending');
    expect(succession.binding).toBeUndefined();
    await act(async () => { await new Promise(resolve => nativeSetTimeout(resolve, 250)); });
    expect(succession.error).toBeUndefined();
    expect(outcome).toBe('pending');
    expect(nativeConnection()).toBe(synchronizedConnection);
    await act(async () => releaseCurrent());
    await settleApp(() => { expect(failure).toBeUndefined(); expect(outcome).toBe('confirmed'); });
    expect(succession.error).toBeUndefined();
    expect(succession.binding?.isCurrent()).toBe(true);
    expect(succession.binding?.client).toBe(synchronizedConnection.client);
    expect(succession.binding?.session.nativeSessionId).toBe('B');
    expect(succession.document.roles[0]?.appliedRevision).toBe(2);
    expect(f.requests.filter(request => request.url.endsWith('/attach') && request.body?.nativeSessionId === 'B')).toHaveLength(1);
  } finally { deadlineSpy.mockRestore(); releaseAttach(); releaseCurrent(); }
}, testDeadline);


it.each(['history', 'control', 'runtime'] as const)('keeps a matching session alive while %s is still recovering', async phase => {
  const real = successionHooks.useSessionSuccession;
  let succession!: ReturnType<typeof real>, options!: Parameters<typeof real>[0];
  vi.spyOn(successionHooks, 'useSessionSuccession').mockImplementation((...args) => { options = args[0]; succession = real(...args); return succession; });
  const nativeSetTimeout = globalThis.setTimeout;
  vi.spyOn(globalThis, 'setTimeout').mockImplementation((callback, delay, ...args) =>
    nativeSetTimeout(callback, delay === 15000 ? 200 : delay, ...args));
  const f = await failureFixture(false, 'B', false, '', {
    holdTimelineInitially: phase === 'history', holdAccessInitially: phase === 'control',
    nativeConnection: phase === 'runtime' ? 'restoring' : 'connected',
  });
  const connection = () => options.connections.find({ hostId: 'host', providerId: 'recorded', nativeSessionId: 'B' });
  await settleAppEagerly(() => expect(connection()?.replica.getState().agent?.runtimeInfo.sessionId).toBe('B'));
  const initial = connection()!;
  await act(async () => { await new Promise(resolve => nativeSetTimeout(resolve, 300)); });
  expect(succession.error).toBeUndefined();
  // A restoring runtime does not hide which session this is: the view binds to show it, but grants nothing.
  if (phase === 'runtime') expect(succession.binding?.client).toBe(initial.client);
  else { expect(succession.binding).toBeUndefined(); expect(succession.sessionState.synchronized).toBe(false); }
  expect(succession.sessionState.operations.send_message.allowed).toBe(false);
  expect(succession.imageRecipient).toBeUndefined();
  expect(succession.sessionState.connection).toBe(initial.client.getSessionState().connection);
  if (phase === 'control') expect(succession.sessionState.controlChecking).toBe(true);
  if (phase === 'runtime') expect(succession.sessionState.runtime?.state).toBe('restoring');
  if (phase === 'history') expect(succession.sessionState.connection).toBe('catching_up');
  await editVisiblePrompt(f.view, 'Keep this draft while recovering');
  expect(f.frames.filter(frame => frame.message && ['send_message', 'interaction_response', 'image_upload_begin'].includes(frame.message.type))).toEqual([]);
  await act(async () => { f.releaseTimeline(); f.releaseAccess(); f.updatesByAgent.get('agent-B')?.('B'); });
  await settleAppEagerly(() => expect(succession.binding?.session.nativeSessionId).toBe('B'));
  expect(succession.error).toBeUndefined();
  expect(succession.binding?.client).toBe(initial.client);
  expect(visibleQuery(f.view, '[data-testid="prompt-input"]')?.textContent).toBe('Keep this draft while recovering');
  expect(f.requests.filter(request => request.url.endsWith('/attach'))).toHaveLength(1);
});

it('reconnects automatically when the initial snapshot does not arrive before the public deadline', async () => {
  const real = successionHooks.useSessionSuccession;
  let succession!: ReturnType<typeof real>;
  vi.spyOn(successionHooks, 'useSessionSuccession').mockImplementation((...args) => { succession = real(...args); return succession; });
  // The attach (15 s) and synchronization (20 s) deadlines wait on a held clock that the test runs out once the subscription is sent.
  const nativeSetTimeout = globalThis.setTimeout, nativeClearTimeout = globalThis.clearTimeout;
  const deadlines = new Map<object, { delay: number; run(): void }>();
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((callback: (...values: unknown[]) => void, delay?: number, ...args: unknown[]) => {
    if (delay !== 15000 && delay !== 20000) return nativeSetTimeout(callback, delay, ...args);
    const handle = { ref() { return handle; }, unref() { return handle; }, hasRef: () => false };
    deadlines.set(handle, { delay, run: () => callback(...args) });
    return handle;
  }) as typeof setTimeout);
  vi.spyOn(globalThis, 'clearTimeout').mockImplementation(handle => {
    if (handle && typeof handle === 'object' && deadlines.delete(handle)) return;
    nativeClearTimeout(handle);
  });
  const passDeadlines = () => {
    const due = [...deadlines].sort(([, a], [, b]) => a.delay - b.delay);
    deadlines.clear();
    for (const [, deadline] of due) deadline.run();
  };
  const f = await failureFixture(false, 'B', false, '', { holdSnapshotInitially: true });
  await settleAppEagerly(() => expect(f.frames.some(frame => frame.type === 'subscribe' && frame.agentId === 'agent-B')).toBe(true));
  expect(succession.sessionState.connection).not.toBe('disconnected');
  await act(async () => passDeadlines());
  await settleAppEagerly(() => expect(succession.sessionState.connection).toBe('disconnected'));
  expect(succession.error).toBeUndefined();
  expect(succession.binding).toBeUndefined();
  expect(succession.sessionState.operations.send_message.allowed).toBe(false);
  await act(async () => f.releaseSnapshot());
  await settleAppEagerly(() => expect(succession.binding?.session.nativeSessionId).toBe('B'));
  expect(succession.error).toBeUndefined();
  expect(f.frames.filter(frame => frame.type === 'subscribe' && frame.agentId === 'agent-B').length).toBeGreaterThanOrEqual(2);
  expect(f.requests.filter(request => request.url.endsWith('/attach'))).toHaveLength(1);
});

it('clears an identity error as soon as a matching snapshot arrives while history is still pending', async () => {
  const real = successionHooks.useSessionSuccession;
  let succession!: ReturnType<typeof real>;
  vi.spyOn(successionHooks, 'useSessionSuccession').mockImplementation((...args) => { succession = real(...args); return succession; });
  const f = await failureFixture(false, 'wrong-native', false, '', { holdTimelineInitially: true });
  await settleAppEagerly(() => expect(succession.error).toBe('The native session identity could not be confirmed.'));
  expect(succession.binding).toBeUndefined();
  expect(succession.sessionState.operations.send_message.allowed).toBe(false);
  await act(async () => f.updatesByAgent.get('agent-B')?.('B'));
  await settleApp(() => expect(succession.error).toBeUndefined());
  expect(succession.binding).toBeUndefined();
  expect(succession.sessionState.operations.send_message.allowed).toBe(false);
  await act(async () => f.releaseTimeline());
  await settleAppEagerly(() => expect(succession.binding?.session.nativeSessionId).toBe('B'));
  expect(f.requests.filter(request => request.url.endsWith('/attach'))).toHaveLength(1);
});

it('retires a slow attachment when navigating away and ignores its late identity updates', async () => {
  const real = successionHooks.useSessionSuccession;
  let succession!: ReturnType<typeof real>;
  vi.spyOn(successionHooks, 'useSessionSuccession').mockImplementation((...args) => { succession = real(...args); return succession; });
  const f = await failureFixture(false, 'B', false, '', { holdTimelineInitially: true });
  await settleAppEagerly(() => expect(f.updatesByAgent.has('agent-B')).toBe(true));
  expect(succession.binding).toBeUndefined();
  await act(async () => succession.open({ hostId: 'host', providerId: 'recorded', nativeSessionId: 'D', title: 'Other session' }));
  await settleAppEagerly(() => expect(f.updatesByAgent.has('agent-D')).toBe(true));
  await act(async () => { f.updatesByAgent.get('agent-B')?.('wrong-native'); f.releaseTimeline(); });
  await settleAppEagerly(() => expect(succession.binding?.session.nativeSessionId).toBe('D'));
  expect(succession.error).toBeUndefined();
  expect(succession.selected?.nativeSessionId).toBe('D');
  expect(f.frames.filter(frame => frame.message && ['send_message', 'interaction_response', 'image_upload_begin'].includes(frame.message.type))).toEqual([]);
});

it('follows an Ask native prefix with an execution recipient while preserving the association anchor', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const realAsk = askHooks.useAskConversations, realSuccession = successionHooks.useSessionSuccession;
  let ask!: ReturnType<typeof realAsk>, succession!: ReturnType<typeof realSuccession>;
  vi.spyOn(askHooks, 'useAskConversations').mockImplementation((...args) => { ask = realAsk(...args); return ask; });
  vi.spyOn(successionHooks, 'useSessionSuccession').mockImplementation((...args) => { succession = realSuccession(...args); return succession; });
  const prefix = committed('X', 'Y', 2, 'ask');
  const preparation = { kind: 'native_prefix' as const, turnId: 'turn', messageId: 'message' };
  prefix.projection.receipt.preparation = preparation; prefix.projection.receipt.prepared!.preparation = preparation;
  let anchor!: OpenedSession, original!: OpenedSession;
  const f = await failureFixture(false, 'B', false, '', { chain: [committed(), prefix], seed(scope, source) {
    original = source; anchor = { ...source, nativeSessionId: 'X', agentId: 'agent-X', title: 'Ask X' };
    const store = new ForkStore(`ask:${scope}`, sessionStorage);
    const record = store.prepare(referenceForkContext(source), { sourceNativeSessionId: source.nativeSessionId });
    store.bind(record.id, anchor); store.markConfigured(record.id); store.finishCreation(record.id);
  } });
  await settleAppEagerly(() => expect(succession.binding?.session.nativeSessionId).toBe('B'));
  const owner = succession.ownerFor(succession.desired!.slot.id);
  await setGlobalAskVisible(f.view, true);
  await act(async () => { await ask.open(undefined, succession.binding!.session, '', false, { associationOwner: owner }); });
  await settleAppEagerly(() => expect(succession.recipientFor(anchor, owner)?.isCurrent()).toBe(true));
  expect(succession.recipientFor(anchor, owner)?.identity).toContain('agent-Y');
  expect(ask.entryFor(original, owner).record?.target).toEqual(anchor);
  expect(ask.entryFor(original, owner).record?.source).toEqual(original);
  expect(f.requests.filter(request => request.url.endsWith('/attach')).some(request => request.body?.nativeSessionId === 'X')).toBe(false);
  expect(succession.binding?.session.nativeSessionId).toBe('B');
  expect(f.frames.some(frame => frame.message?.type === 'send_message')).toBe(false);
}, testDeadline);

it.each(['A', 'B'].flatMap(initial => ['native preparation', 'selected resources'].map(stage => ({ initial, stage }))))
('fences shared prompt editing from $initial after awaiting $stage over HTTP and WebSocket', async ({ initial, stage }) => {
  // The dialog checks an uncertain handoff again 1 s after an error. This test reads the refusal, which the check replaces with the
  // fixture's own answer, so that first automatic check is held back for the length of the test.
  const nativeSetTimeout = globalThis.setTimeout;
  vi.spyOn(globalThis, 'setTimeout').mockImplementation((callback, delay, ...args) => nativeSetTimeout(callback, delay === 1000 ? 600_000 : delay, ...args));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  const real = successionHooks.useSessionSuccession;
  let succession!: ReturnType<typeof real>;
  vi.spyOn(successionHooks, 'useSessionSuccession').mockImplementation((...args) => { succession = real(...args); return succession; });
  let entered = false, release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; }); cleanups.push(release);
  const prompt: ProjectedTimelineEntry = { providerId: 'recorded', seqStart: 1, seqEnd: 1, timestamp: '2026-10-15T00:00:00Z', turnId: 'selected-turn', collapsed: [], sourceSeqRanges: [{ startSeq: 1, endSeq: 1 }],
    resources: stage === 'selected resources' ? [{ locator: '/selected.png', resourceId: 'selected-image', status: 'available' }] : [],
    item: { type: 'user_message', messageId: 'selected-message', text: 'Original selected prompt', ...(stage === 'selected resources' ? { content: [{ type: 'text', text: 'Original selected prompt' }, { type: 'image', locator: '/selected.png', label: 'image #1' }] } : {}) } };
  const description: SuccessionDescription = { role: { id: 'primary', revision: initial === 'A' ? 1 : 2, origin: native('A'), current: native(initial), workspace: { controllerId: 'installation', canonicalCwd: '/fixture' } },
    targets: [{ providerId: 'recorded', displayName: 'Recorded' }], eligibility: { status: 'ready' } };
  if (stage === 'selected resources') {
    const prepare = remoteReact.preparePromptDraft;
    vi.spyOn(remoteReact, 'preparePromptDraft').mockImplementation(async (...args) => { const value = await prepare(...args); entered = true; await gate; return value; });
  }
  const f = await failureFixture(false, 'B', false, '', { chain: initial === 'A' ? [] : [committed()], timeline: [prompt], persistPrompt: true,
    successionDescription: description, async successionPrepare(body) {
      entered = true; await gate;
      return { role: description.role, record: { operationId: String(body.operationId), roleId: 'primary', expectedRevision: description.role.revision,
        from: native(initial), to: native('S'), targetProviderId: 'recorded', preparation: body.preparation as any, phase: 'ready', startedAt: 'now', updatedAt: 'now' } };
    } });
  await settleAppEagerly(() => expect(succession.binding?.session.nativeSessionId).toBe(initial));
  await settleAppEagerly(() => expect(f.view.querySelector('.lab-primary-conversation [data-prompt-edit-action]')).not.toBeNull());
  await act(async () => f.view.querySelector<HTMLButtonElement>('.lab-primary-conversation [data-prompt-edit-action]')!.click());
  await settleAppEagerly(() => expect(entered, f.view.textContent ?? '').toBe(true));
  const next = committed(initial, initial === 'A' ? 'B' : 'C', initial === 'A' ? 2 : 3); f.chain.push(next);
  await act(async () => f.notify(next));
  await settleAppEagerly(() => expect(succession.binding?.session.nativeSessionId).toBe(next.to!.nativeSessionId));
  await act(async () => release());
  if (stage === 'native preparation') {
    await settleAppEagerly(() => expect(f.view.textContent).toContain('Details'));
    await act(async () => [...f.view.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Details')!.click());
  }
  await settleAppEagerly(() => expect(f.view.textContent).toMatch(/no longer ready|connection changed/));
  const prepared = f.requests.filter(request => request.url.endsWith('/succession/prepare'));
  expect(prepared).toHaveLength(stage === 'native preparation' ? 1 : 0);
  if (prepared[0]) {
    expect(prepared[0].body).toMatchObject({ nativeSessionId: initial, preparation: { kind: 'native_prefix', turnId: 'selected-turn', messageId: 'selected-message' } });
    const retained = Object.keys(sessionStorage).filter(key => key.includes(':prefix-edit:')).map(key => JSON.parse(sessionStorage.getItem(key)!));
    expect(retained).toEqual([expect.objectContaining({ operation: expect.objectContaining({ operationId: prepared[0].body!.operationId, nativeSessionId: initial }) })]);
  }
  expect(f.requests.filter(request => request.url.endsWith('/succession/commit') || request.url.endsWith('/create'))).toEqual([]);
  expect(f.frames.filter(frame => frame.message?.type === 'resource_request').map(frame => frame.message?.payload?.agentId)).toEqual(stage === 'selected resources' ? [`agent-${initial}`] : []);
  expect(f.frames.some(frame => ['send_message', 'execute_command', 'session_setting_request'].includes(frame.message?.type ?? ''))).toBe(false);
  expect(new URL(window.location.href).searchParams.get('session')).toBe(next.to!.nativeSessionId);
});

it('persists adopted Window mappings across reload without changing native owners or Ask references', async () => {
  const real = successionHooks.useSessionSuccession;
  let succession!: ReturnType<typeof real>;
  vi.spyOn(successionHooks, 'useSessionSuccession').mockImplementation((...args) => { succession = real(...args); return succession; });
  const f = await failureFixture(false, 'B');
  await settleAppEagerly(() => expect(succession.binding?.session.nativeSessionId).toBe('B'));
  const slotId = succession.desired!.slot.id;
  const owners = structuredClone(succession.desired!.slot.owners);
  const askOwnerId = succession.ownerFor(slotId);
  const windowId = new URL(window.location.href).searchParams.get('window')!;
  await settleApp(() => {
    const read = readCompositionDocument(f.scope);
    expect(read.status).toBe('ready');
    if (read.status === 'ready') expect(read.document.windowBindings).toEqual(expect.arrayContaining([expect.objectContaining({ windowId, viewId: 'main', slotId })]));
  });
  await f.reload();
  await settleAppEagerly(() => expect(succession.binding?.session.nativeSessionId).toBe('B'));
  expect(succession.desired!.slot.id).toBe(slotId);
  expect(succession.desired!.slot.owners).toEqual(owners);
  expect(succession.ownerFor(slotId)).toBe(askOwnerId);
  expect(visibleQuery(f.view, '[data-testid="prompt-input"]')?.textContent).toBe('A local draft');
}, testDeadline);

it('restores an open Ask with its original source after rebinding main and opening a fresh page', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
  const real = successionHooks.useSessionSuccession, realAsk = askHooks.useAskConversations, realManager = managerComponents.ChatSessionManager;
  let succession!: ReturnType<typeof real>, ask!: ReturnType<typeof realAsk>, manager!: ComponentProps<typeof realManager>;
  vi.spyOn(successionHooks, 'useSessionSuccession').mockImplementation((...args) => { succession = real(...args); return succession; });
  vi.spyOn(askHooks, 'useAskConversations').mockImplementation((...args) => { ask = realAsk(...args); return ask; });
  vi.spyOn(managerComponents, 'ChatSessionManager').mockImplementation(props => { manager = props; return realManager(props); });
  const f = await failureFixture(false, 'B', false, '', { chain: [], seed(scope, source) {
    const store = new ForkStore(`ask:${scope}`, sessionStorage);
    const record = store.prepare(referenceForkContext(source), { sourceNativeSessionId: source.nativeSessionId });
    store.bind(record.id, { ...source, nativeSessionId: 'T', agentId: 'agent-T', title: 'Ask for A' });
    store.markConfigured(record.id); store.finishCreation(record.id);
  } });
  await settleAppEagerly(() => expect(succession.binding?.session.nativeSessionId).toBe('A'));
  const sourceA = succession.binding!.session, ownerA = succession.ownerFor(sourceA.viewId);
  await setGlobalAskVisible(f.view, true);
  await act(async () => f.view.querySelector<HTMLButtonElement>('[aria-label="Ask about this session"]')!.click());
  await settleAppEagerly(() => expect(ask.isOpen(sourceA, ownerA)).toBe(true));
  await settleAppEagerly(() => expect(f.view.querySelector('[role="dialog"][aria-label="Ask"] [data-testid="prompt-input"]')).not.toBeNull());
  const windowId = new URL(window.location.href).searchParams.get('window')!;
  await act(async () => manager.onOpen({ hostId: 'host', providerId: 'recorded', nativeSessionId: 'B', title: 'Main B' }));
  await settleAppEagerly(() => expect(succession.binding?.session.nativeSessionId).toBe('B'));
  const sourceB = succession.binding!.session, ownerB = succession.ownerFor(sourceB.viewId);
  expect(ask.sharedView(ownerB)).toBeUndefined();
  expect(ask.entryFor(sourceB, ownerB).record?.target?.nativeSessionId).not.toBe('T');
  expect(ask.entryFor(sourceA, ownerA).record?.source.nativeSessionId).toBe('A');
  expect(ask.entryFor(sourceA, ownerA).record?.target?.nativeSessionId).toBe('T');
  await f.newTab('B', windowId);
  await settleAppEagerly(() => expect(succession.binding?.session.nativeSessionId).toBe('B'));
  await settleAppEagerly(() => expect(f.view.querySelectorAll('[role="dialog"][aria-label="Ask"]')).toHaveLength(1));
  const restoredOwners = succession.document.asks.filter(owner => ask.sharedView(owner.id));
  expect(restoredOwners).toHaveLength(1);
  const restoredSlot = succession.document.slots.find(slot => slot.id === restoredOwners[0]!.sourceSlot)!;
  expect(restoredSlot.intent.target.native.nativeSessionId).toBe('A');
  const currentOwner = succession.ownerFor(succession.binding!.session.viewId);
  expect(ask.sharedView(currentOwner)).toBeUndefined();
  expect(ask.entryFor(succession.binding!.session, currentOwner).record?.target?.nativeSessionId).not.toBe('T');
  expect(() => parseComposition(succession.document, f.scope)).not.toThrow();
  await act(async () => f.view.querySelector<HTMLElement>('.lab-primary-conversation')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })));
  expect(f.view.querySelectorAll('[aria-label="Ask about this session"]')).toHaveLength(1);
  await settleAppEagerly(() => expect(f.view.querySelector<HTMLButtonElement>('[aria-label="Ask about this session"]')!.disabled).toBe(false));
  await act(async () => f.view.querySelector<HTMLButtonElement>('[aria-label="Ask about this session"]')!.click());
  await settleAppEagerly(() => expect(ask.entryFor(succession.binding!.session, currentOwner).record?.target?.nativeSessionId).toBe('S'));
  expect(f.requests.filter(request => request.url.endsWith('/create')).map(request => request.body?.sourceNativeSessionId)).toEqual(['B']);
  expect(f.view.querySelectorAll('[role="dialog"][aria-label="Ask"]')).toHaveLength(2);
  expect(ask.entryFor(sourceA, restoredOwners[0]!.id).record?.target?.nativeSessionId).toBe('T');
});

it('keeps one global Ask launcher and retains the original Ask draft when another primary root is selected', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
  const f = await failureFixture(false, 'A', false, '&window=global-ask-roots', { chain: [], seed(scope, source) {
    const binding = (id: string) => ({ hostId: 'host', providerId: 'recorded', nativeSessionId: id, title: `Root ${id}` });
    const document: WorkspaceWindow = { schemaVersion: 3, id: 'global-ask-roots', title: 'Ask roots', revision: 0,
      selectedPrimaryViewId: 'primary-A', selectedViewId: 'primary-A',
      views: [createWindowView('primary-A', binding('A'), 'primary'), createWindowView('primary-X', binding('X'), 'primary')] };
    localStorage.setItem(`agent-remote:recovery:${scope}:shared-window:${document.id}`, JSON.stringify(document));
    const store = new ForkStore(`ask:${scope}`, sessionStorage);
    const record = store.prepare(referenceForkContext(source), { sourceNativeSessionId: 'A' });
    store.bind(record.id, { ...source, nativeSessionId: 'T', agentId: 'agent-T', title: 'Ask for A' });
    store.markConfigured(record.id); store.finishCreation(record.id);
  } });
  const group = (id: string) => f.view.querySelector<HTMLElement>(`[data-primary-group-id="${id}"]`)!;
  const trigger = () => f.view.querySelector<HTMLButtonElement>('[aria-label="Ask about this session"]')!;
  await settleAppEagerly(() => expect(f.view.querySelectorAll('.lab-primary-group [data-testid="prompt-input"]'), f.view.textContent ?? '').toHaveLength(2));
  expect(trigger()).toBeNull();
  await setGlobalAskVisible(f.view, true);
  expect(f.view.querySelectorAll('[aria-label="Ask about this session"]')).toHaveLength(1);
  expect(trigger().closest('[data-view-id], [data-primary-group-id]')).toBeNull();
  expect(f.requests.filter(request => request.url.endsWith('/create'))).toHaveLength(0);
  await settleAppEagerly(() => expect(trigger().disabled).toBe(false));
  await act(async () => trigger().click());
  await settleAppEagerly(() => expect(f.view.querySelector('[role="dialog"][aria-label="Ask"] [data-testid="prompt-input"]')).not.toBeNull());
  const original = f.view.querySelector<HTMLElement>('[role="dialog"][aria-label="Ask"]')!;
  await editVisiblePrompt(original, 'Keep the question about A');
  await act(async () => group('primary-X').dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })));
  await settleAppEagerly(() => expect(group('primary-X').getAttribute('data-selected')).toBe('true'));
  expect(f.view.contains(original)).toBe(true);
  expect(original.closest('[hidden]')).toBeNull();
  await settleAppEagerly(() => expect(original.querySelector('[data-testid="prompt-input"]')?.textContent).toBe('Keep the question about A'));
  expect(f.view.querySelectorAll('[aria-label="Ask about this session"]')).toHaveLength(1);
  await settleAppEagerly(() => expect(trigger().disabled).toBe(false));
  await act(async () => trigger().click());
  await settleAppEagerly(() => expect(f.requests.filter(request => request.url.endsWith('/create')).map(request => request.body?.sourceNativeSessionId)).toEqual(['X']));
  await settleAppEagerly(() => expect(f.view.querySelectorAll('[role="dialog"][aria-label="Ask"] [data-testid="prompt-input"]')).toHaveLength(2));
  expect(f.view.contains(original)).toBe(true);
  expect(original.querySelector('[data-testid="prompt-input"]')?.textContent).toBe('Keep the question about A');
  expect(f.view.querySelectorAll('[aria-label="Ask about this session"]')).toHaveLength(1);
  await setGlobalAskVisible(f.view, false);
  expect(f.view.querySelector('[aria-label="Ask about this session"]')).toBeNull();
  expect(f.view.querySelector('[role="dialog"][aria-label="Ask"]')).toBeNull();
  await setGlobalAskVisible(f.view, true);
  await settleAppEagerly(() => expect([...f.view.querySelectorAll('[role="dialog"][aria-label="Ask"] [data-testid="prompt-input"]')]
    .map(input => input.textContent)).toContain('Keep the question about A'));
  expect(f.requests.filter(request => request.url.endsWith('/create')).map(request => request.body?.sourceNativeSessionId)).toEqual(['X']);
}, testDeadline);

it.each(['global-hidden', 'source-collapsed', 'source-rebound'] as const)('tracks Ask read state from its global presentation when %s', async scenario => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  const realTracking = trackingHooks.useSessionTracking;
  let tracking!: ReturnType<typeof realTracking>;
  vi.spyOn(trackingHooks, 'useSessionTracking').mockImplementation((...args) => { tracking = realTracking(...args); return tracking; });
  const realManager = managerComponents.ChatSessionManager;
  let manager!: ComponentProps<typeof realManager>;
  vi.spyOn(managerComponents, 'ChatSessionManager').mockImplementation(props => { if (props.current?.nativeSessionId === 'A') manager = props; return realManager(props); });
  const f = await failureFixture(false, 'A', false, '&window=global-ask-read-state', { chain: [], liveActivity: true, seed(scope, source) {
    const binding = (id: string) => ({ hostId: 'host', providerId: 'recorded', nativeSessionId: id, title: `Root ${id}` });
    const document: WorkspaceWindow = { schemaVersion: 3, id: 'global-ask-read-state', title: 'Ask read state', revision: 0,
      selectedPrimaryViewId: 'primary-A', selectedViewId: 'primary-A',
      views: [createWindowView('primary-A', binding('A'), 'primary'), createWindowView('primary-X', binding('X'), 'primary')] };
    localStorage.setItem(`agent-remote:recovery:${scope}:shared-window:${document.id}`, JSON.stringify(document));
    const target = { ...source, nativeSessionId: 'T', agentId: 'agent-T', title: 'Ask for A', hostId: 'host', starredAt: 1 };
    saveTrackedSessions(scope, [target]);
    const store = new ForkStore(`ask:${scope}`, sessionStorage);
    const record = store.prepare(referenceForkContext(source), { sourceNativeSessionId: 'A' });
    store.bind(record.id, target); store.markConfigured(record.id); store.finishCreation(record.id);
  } });
  const key = sessionKey({ hostId: 'host', providerId: 'recorded', nativeSessionId: 'T' });
  await setGlobalAskVisible(f.view, true);
  const trigger = () => f.view.querySelector<HTMLButtonElement>('[aria-label="Ask about this session"]')!;
  await settleAppEagerly(() => expect(trigger().disabled).toBe(false));
  await act(async () => trigger().click());
  await settleAppEagerly(() => expect(f.view.querySelector('[role="dialog"][aria-label="Ask"] [data-testid="prompt-input"]')).not.toBeNull());
  await settleAppEagerly(() => expect(tracking.observations[key]?.connection).toBe('ready'));
  if (scenario === 'global-hidden') {
    await setGlobalAskVisible(f.view, false);
    expect(f.view.querySelector('[role="dialog"][aria-label="Ask"]')).toBeNull();
  } else if (scenario === 'source-rebound') {
    await act(async () => manager.onOpen({ hostId: 'host', providerId: 'recorded', nativeSessionId: 'B', title: 'Main B' }));
    await settleAppEagerly(() => expect(f.view.querySelector('[data-primary-group-id="primary-A"]')?.textContent).toContain('Main B'));
    expect(f.view.querySelector('[role="dialog"][aria-label="Ask"]')?.closest('[hidden]')).toBeNull();
  } else {
    const sourceGroup = f.view.querySelector<HTMLElement>('[data-primary-group-id="primary-A"]')!;
    await act(async () => sourceGroup.querySelector<HTMLButtonElement>('.lab-primary-group-minimize')!.click());
    const other = f.view.querySelector<HTMLElement>('[data-primary-group-id="primary-X"]')!;
    await act(async () => other.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })));
    await settleAppEagerly(() => expect(other.getAttribute('data-selected')).toBe('true'));
    expect(f.view.querySelector('[role="dialog"][aria-label="Ask"]')?.closest('[hidden]')).toBeNull();
  }
  await act(async () => f.emitActivity('agent-T', 'running'));
  await settleAppEagerly(() => expect(tracking.observations[key]?.activity).toBe('running'));
  await act(async () => f.emitActivity('agent-T', 'waiting'));
  await settleAppEagerly(() => expect(tracking.observations[key]?.activity).toBe('waiting'));
  expect(tracking.observations[key]?.attention).toBe(scenario === 'global-hidden' ? 'pending' : undefined);
}, testDeadline);

it('opens the global Ask overlay from the foreground session on a narrow screen', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
  vi.stubGlobal('matchMedia', vi.fn((query: string) => ({ matches: query.includes('max-width: 1180px'), media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })));
  const binding = (id: string) => ({ hostId: 'host', providerId: 'recorded', nativeSessionId: id, title: `Root ${id}` });
  const document: WorkspaceWindow = { schemaVersion: 3, id: 'global-ask-mobile', title: 'Mobile Ask', revision: 0,
    selectedPrimaryViewId: 'primary-X', selectedViewId: 'primary-X',
    views: [createWindowView('primary-A', binding('A'), 'primary'), createWindowView('primary-X', binding('X'), 'primary')] };
  const f = await failureFixture(false, 'A', false, `&window=${document.id}`, { chain: [], selected: 'X', seed(scope) {
    localStorage.setItem(`agent-remote:recovery:${scope}:shared-window:${document.id}`, JSON.stringify(document));
  } });
  await settleAppEagerly(() => expect(visibleQuery(f.view, '[data-primary-group-id="primary-X"] [data-testid="prompt-input"]')).not.toBeNull());
  expect(f.view.querySelector('[data-primary-group-id="primary-A"]')?.closest('[hidden]')).not.toBeNull();
  await setGlobalAskVisible(f.view, true);
  const trigger = f.view.querySelector<HTMLButtonElement>('[aria-label="Ask about this session"]')!;
  expect(trigger.closest('[hidden], [data-view-id], [data-primary-group-id]')).toBeNull();
  expect(trigger.disabled).toBe(false);
  await act(async () => trigger.click());
  await settleAppEagerly(() => expect(f.requests.filter(request => request.url.endsWith('/create')).map(request => request.body?.sourceNativeSessionId)).toEqual(['X']));
  await settleAppEagerly(() => expect(visibleQuery(f.view, '[role="dialog"][aria-label="Ask"] [data-testid="prompt-input"]')).not.toBeNull());
  expect(f.view.querySelector('[role="dialog"][aria-label="Ask"]')?.closest('[data-primary-group-id]')).toBeNull();
  expect(f.view.querySelectorAll('[aria-label="Ask about this session"]')).toHaveLength(1);
}, testDeadline);

it('keeps both primary conversations mounted with separate drafts and creates an empty dock without a primary selector', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
  const f = await failureFixture(false, 'A', false, '&window=multi-primary-test', { chain: [], async seed(scope, source) {
    const secondary = { ...source, nativeSessionId: 'X', agentId: 'agent-X', title: 'Secondary X' };
    localStorage.setItem(`agent-remote-opened:${scope}`, JSON.stringify([source, secondary]));
    const view = (id: string, session: OpenedSession) => ({ id, placement: 'primary', width: 520, collapsed: false,
      display: { mode: 'content', lettersVisible: true }, bindingPolicy: 'replaceable',
      binding: { hostId: session.hostId, providerId: session.providerId, nativeSessionId: session.nativeSessionId, title: session.title } });
    localStorage.setItem(`agent-remote:recovery:${scope}:shared-window:multi-primary-test`, JSON.stringify({
      schemaVersion: 3, id: 'multi-primary-test', title: 'Parallel work', revision: 0,
      selectedPrimaryViewId: 'primary-A', selectedViewId: 'primary-A', views: [view('primary-A', source), view('primary-X', secondary)],
    }));
  } });
  const group = (id: string) => f.view.querySelector<HTMLElement>(`[data-primary-group-id="${id}"]`);
  await settleAppEagerly(() => expect(group('primary-X')).not.toBeNull());
  expect(f.view.querySelector('[aria-label="Primary session groups"]')).toBeNull();
  expect(f.view.querySelector('[aria-label="New primary group"]')).toBeNull();
  const a = f.view.querySelector('[data-primary-group-id="primary-A"]');
  await settleAppEagerly(() => expect(f.view.querySelectorAll('.lab-primary-group [data-testid="prompt-input"]')).toHaveLength(2));
  const conversations = [...f.view.querySelectorAll<HTMLElement>('.lab-primary-group')];
  expect(conversations.some(pane => pane.querySelector('[data-testid="prompt-input"]')?.textContent === 'A local draft')).toBe(true);
  await settleApp(() => {
    const editor = visibleQuery(conversations[1]!, '[data-testid="prompt-input"]');
    expect(editor).not.toBeNull();
    expect(editor?.getAttribute('aria-disabled')).not.toBe('true');
  });
  await editVisiblePrompt(conversations[1]!, 'X independent draft');
  expect(conversations[0]!.querySelector('[data-testid="prompt-input"]')?.textContent).toBe('A local draft');
  expect(conversations[1]!.querySelector('[data-testid="prompt-input"]')?.textContent).toBe('X independent draft');
  expect(group('primary-X')!.closest('[hidden]')).toBeNull();
  await act(async () => { group('primary-X')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); });
  await settleAppEagerly(() => expect(group('primary-X')!.getAttribute('data-selected')).toBe('true'));
  if (a) expect(f.view.contains(a)).toBe(true);
  expect(conversations.every(pane => f.view.contains(pane))).toBe(true);
  const add = f.view.querySelector<HTMLButtonElement>('.lab-session-dock-add');
  expect(add).not.toBeNull(); expect(add!.closest('[hidden]')).toBeNull();
  await act(async () => add!.click());
  await settleApp(() => {
    const saved = JSON.parse(localStorage.getItem(`agent-remote:recovery:${f.scope}:shared-window:multi-primary-test`)!).window;
    expect(saved.views).toHaveLength(3);
    expect(saved.views.filter((view: { placement: string }) => view.placement === 'primary')).toHaveLength(2);
    expect(saved.views.find((view: { id: string }) => view.id === saved.selectedViewId)).toMatchObject({ placement: 'dock' });
    expect(saved.views.find((view: { id: string }) => view.id === saved.selectedViewId)?.binding).toBeUndefined();
    expect(saved.selectedPrimaryViewId).toBe('primary-X');
  });
  expect(conversations.every(pane => f.view.contains(pane))).toBe(true);
  expect(conversations[0]!.querySelector('[data-testid="prompt-input"]')?.textContent).toBe('A local draft');
  expect(conversations[1]!.querySelector('[data-testid="prompt-input"]')?.textContent).toBe('X independent draft');
  for (const pane of conversations) {
    await settleApp(() => expect(pane.querySelector<HTMLButtonElement>('[data-testid="prompt-submit"]')?.disabled).toBe(false));
    await act(async () => { const submit = pane.querySelector<HTMLButtonElement>('[data-testid="prompt-submit"]')!; submit.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); submit.click(); });
  }
  await settleAppEagerly(() => expect(f.frames.filter(frame => frame.message?.type === 'send_message')).toHaveLength(2));
  expect(f.frames.filter(frame => frame.message?.type === 'send_message').map(frame => frame.message!.payload).map(payload => [payload?.agentId, payload?.text]))
    .toEqual([['agent-A', 'A local draft'], ['agent-X', 'X independent draft']]);

});
