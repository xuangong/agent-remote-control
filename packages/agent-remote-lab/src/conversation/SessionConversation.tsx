import { LiveConnectionsContext } from '../kernel/useLiveBudget.js';
import { HostUninstallationsContext } from '../kernel/host-uninstallations.js';
import type { LiveRegistration } from '../kernel/live-budget.js';
import { useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type ComponentProps } from 'react';
import type { AgentReplicaState, RemoteAgentTransport } from '@orchardworks/agent-client';
import { CommunicationNavigationContext, useTranslate, type AgentChildSessionView } from '@orchardworks/agent-client-web/react';
import type { SessionWindowTarget } from '../kernel/useSessionWindows.js';
import { WorkspaceReady } from '../kernel/workspace-access.js';
import { ConversationConnectionScope } from './conversation-connections.js';
import { SessionLink } from '../kernel/SessionLink.js';
import { SessionHeadingActions } from './SessionHeadingActions.js';
import { SessionControlNotice } from './SessionControlNotice.js';
import { AgentReplica, errorWords, SessionHandoffRejectedError, sessionHandoffScope } from '@orchardworks/agent-client';
import type { NativeSessionOwner, NativeSessionRef } from '@orchardworks/agent-remote-protocol';
import { DirectoryError, nativeSessionMissing, sessionHistoryUnavailable, SessionDirectoryClient, type OpenedSession } from '../kernel/directory-client.js';
import { EndedWorkSessionsContext, unopenableSessions } from '../kernel/ended-work-sessions.js';
import { unavailableSessions } from '../kernel/unavailable-sessions.js';
import { forgetStoredSession, workspaceDisplayState } from '../kernel/stored-display.js';
import { useStoredDisplay } from './useStoredDisplay.js';
import { useConversationSession } from './useConversationSession.js';
import { useSharedDraft } from './useSharedDraft.js';
import type { ImageDraftBinding, ImageDraftRecipient } from '@orchardworks/agent-client-web/browser';
import type { DraftBinding } from '../kernel/draft-store.js';
import { sessionViewNavigation, type SessionViewNavigationActions, type SessionViewNavigationFactory } from '../kernel/session-view-navigation.js';
import { sessionKey, type SessionEntry } from '../kernel/session-tree.js';
import { LabWorkbench } from './LabWorkbench.js';
import type { ViewBinding } from '../kernel/view-binding.js';
import { SessionLocatorSynchronizingError, SessionViewOperationsContext } from './session-view-operations.js';
import { useSuccessionContext } from './useSuccessionContext.js';

export type FamilySessionPresentationContext = ReturnType<typeof useConversationSession> & {
  session: OpenedSession; viewId?: string; windowViewId?: string;
  conversation: ReturnType<typeof useConversationSession>;
  pending: boolean; offline: boolean; isRoot: boolean; controls?: ReactNode; menuActions?: ReactNode;
};

export interface SessionConversationProps extends Pick<ComponentProps<typeof LabWorkbench>, 'consoleCommands' | 'onExecuteConsoleCommand'> {
  attachmentManaged?: boolean; attachmentNotice?: ReactNode; sessionIntent?: 'history';
  successionContext?: { operationId: string; target: NativeSessionRef };
  directoryFor?(hostId: string): SessionDirectoryClient | undefined;
  replica?: import('@orchardworks/agent-client').AgentReplica;
  replicaFor?(agentId: string): import('@orchardworks/agent-client').AgentReplica;
  onSessionBound?(session: OpenedSession, viewId?: string, windowViewId?: string): void;
  /** The Host confirmed that the view's own session no longer exists; the container presents the view as empty instead. */
  onSessionUnavailable?(target: SessionWindowTarget): void;
  onSessionReady?(session: ReturnType<typeof useConversationSession> | undefined): void;
  attachedSession?: OpenedSession; viewId?: string; windowViewId?: string; nativePrefixOnly?: boolean;
  sessionPresentation?(context: FamilySessionPresentationContext): Partial<ComponentProps<typeof LabWorkbench>>;
  renderSessionFooter?(context: FamilySessionPresentationContext): ReactNode;
  storageScope: string; baseUrl: string; target: SessionWindowTarget; hostLabel: string;
  compact: boolean; active: boolean; offline: boolean; controls?: ReactNode; menuActions?: ReactNode;
  transport: RemoteAgentTransport; draftStore: DraftBinding['store']; draftBinding?: DraftBinding; imageDraftBinding?: ImageDraftBinding; imageRecipient?: ImageDraftRecipient; navigation?: SessionViewNavigationFactory;
  displayBinding?: ViewBinding;
  visible?: boolean;
  /** The pane is folded into a slim card: its conversation is released at once (see LiveBudget). */
  folded?: boolean;
  attachmentEnabled?: boolean; mutationBlocked?: boolean; onPendingInputChange?(count: number): void;
  familyRoot: boolean; entries: SessionWindowTarget[];
  onNavigate(destination: SessionEntry | AgentChildSessionView, childrenFor: (id: string) => readonly AgentChildSessionView[], source: OpenedSession): Promise<void>;
}
const ignoreChanges = () => () => {};
/** How long a view waits for its locator before it reports the wait with a Retry. */
export const locatorSynchronizingNoticeMs = 30_000;
export function SessionConversation(props: SessionConversationProps) {
  const t = useTranslate();
  const { target, baseUrl, attachmentEnabled = true } = props;
  const operations = useContext(SessionViewOperationsContext);
  const [inputOwner, setInputOwner] = useState<{ source: SessionWindowTarget; target: SessionWindowTarget; count: number }>();
  let currentTarget = target, historyRoleId: string | undefined, resolutionError: string | undefined, synchronizing = false, staleLocator = false;
  try {
    const resolved = operations?.resolveTarget(target, { viewId: props.viewId, nativePrefixOnly: props.nativePrefixOnly });
    if (resolved) { currentTarget = { ...target, ...resolved.target, hostId: resolved.target.hostId ?? 'local' }; historyRoleId = resolved.historyRoleId; }
  } catch (error) {
    resolutionError = errorWords(error, t, 'sessions.conversation.locatorUnavailable');
    synchronizing = error instanceof SessionLocatorSynchronizingError;
    staleLocator = error instanceof SessionLocatorSynchronizingError && error.stale;
  }
  // A discovery refresh briefly withholds every locator. Keep attaching the target this view last resolved, so a refresh
  // does not cancel an attachment in flight and start another; input still waits until the locator is confirmed again.
  const resolutionRequest = JSON.stringify([sessionKey(target), props.viewId ?? null, !!props.nativePrefixOnly]);
  const lastResolution = useRef<{ request: string; target: SessionWindowTarget; historyRoleId?: string }>();
  const retainedResolution = synchronizing && lastResolution.current?.request === resolutionRequest ? lastResolution.current : undefined;
  if (!resolutionError) lastResolution.current = { request: resolutionRequest, target: currentTarget, historyRoleId };
  else if (retainedResolution) { currentTarget = retainedResolution.target; historyRoleId = retainedResolution.historyRoleId; }
  const attachmentError = retainedResolution ? undefined : resolutionError;
  // Keep the same source's queue observable while its live locator follows succession. Explicit navigation admits its own target.
  const retainingInput = !!inputOwner?.count && sessionKey(inputOwner.source) === sessionKey(target)
    && sessionKey(inputOwner.target) !== sessionKey(currentTarget);
  if (retainingInput) {
    currentTarget = inputOwner!.target;
    resolutionError ??= t('sessions.conversation.inputPending');
  }
  // Synchronizing is a wait, not a failure: the view shows it as opening, without an alert and its Retry, unless the
  // wait lasts long enough to need one.
  const [synchronizingOverdue, setSynchronizingOverdue] = useState(false);
  useEffect(() => {
    setSynchronizingOverdue(false);
    if (!synchronizing) return;
    const timer = setTimeout(() => setSynchronizingOverdue(true), locatorSynchronizingNoticeMs);
    return () => clearTimeout(timer);
  }, [synchronizing]);
  const resolutionNotice = synchronizing && !retainingInput && !synchronizingOverdue ? undefined : resolutionError;
  const retrySynchronizing = synchronizing && synchronizingOverdue && operations?.synchronize
    ? () => { setSynchronizingOverdue(false); operations.synchronize!(); } : undefined;
  // This device keeps a bounded set of conversations live (see LiveBudget): one on screen or with pending input is live;
  // a released one shows its cached history, keeps its draft and attaches again by itself once it is live.
  const liveConnections = useContext(LiveConnectionsContext);
  const folded = !!props.folded, onScreen = (props.visible ?? true) && props.active && !folded, pinned = !!inputOwner?.count;
  const registration = useRef<LiveRegistration>();
  const liveState = { visible: onScreen, pinned, folded };
  const latestLiveState = useRef(liveState); latestLiveState.current = liveState;
  useEffect(() => {
    if (!liveConnections || !props.viewId) return;
    const current = liveConnections.register(props.viewId, latestLiveState.current);
    registration.current = current;
    return () => { current.release(); if (registration.current === current) registration.current = undefined; };
  }, [liveConnections?.register, props.viewId]);
  useEffect(() => { registration.current?.update({ visible: onScreen, pinned, folded }); }, [onScreen, pinned, folded]);
  // Read through a subscription: a change of another conversation's liveness does not render this one.
  const viewId = props.viewId;
  const disconnected = useSyncExternalStore(liveConnections?.subscribe ?? ignoreChanges, () => !!viewId && liveConnections?.live(viewId) === false);
  const discardedAttachment = useRef(false);
  if (disconnected) discardedAttachment.current = true;
  const canAttach = attachmentEnabled && !disconnected && !retainingInput;
  const connections = useContext(ConversationConnectionScope);
  const enabled = useContext(WorkspaceReady);
  const preview = useStoredDisplay(baseUrl, currentTarget);
  const localDirectory = useMemo(() => new SessionDirectoryClient(baseUrl, undefined, currentTarget.hostId), [baseUrl, currentTarget.hostId]);
  const directory = props.directoryFor?.(currentTarget.hostId) ?? localDirectory;
  const [session, setSession] = useState<OpenedSession | undefined>(props.attachedSession), [error, setError] = useState(''), [attempt, setAttempt] = useState(0);
  /** The session whose Host was heard, on its stream, not to have it; its next open asks the Host (see `watchMissing`). */
  const missingReported = useRef<string>();
  const targetKey = sessionKey(currentTarget);
  const endedWork = useContext(EndedWorkSessionsContext);
  const ended = !currentTarget.parentNativeSessionId && endedWork.endedAt(currentTarget) !== undefined;
  const [nativeOwner, setNativeOwner] = useState<{ targetKey: string; owner: NativeSessionOwner }>();
  const owner = nativeOwner?.targetKey === targetKey ? nativeOwner.owner : undefined;
  const restorations = useRef(new Set<AbortController>());
  useEffect(() => () => {
    for (const request of restorations.current) request.abort();
    restorations.current.clear();
  }, [baseUrl, props.transport, targetKey, directory, enabled, canAttach]);
  const handoff = sessionHandoffScope(props.transport).forTarget(targetKey);
  const unavailable = unavailableSessions(props.transport);
  const [, refreshHandoff] = useState(0);
  useEffect(() => handoff.subscribe(() => refreshHandoff(value => value + 1)), [handoff]);
  const availability = useRef({ targetKey, enabled: enabled && canAttach, offline: props.offline });
  availability.current = { targetKey, enabled: enabled && canAttach, offline: props.offline };
  const nativeTakeover = props.attachmentManaged ? props.attachmentNotice : owner ? <><SessionControlNotice control={{ access: 'read_only', available: false, nativeOwner: owner }}
    connected={enabled && canAttach && !props.offline} handoff={handoff.getState(owner.generation)} onTakeControl={async options => {
      const abort = new AbortController(); restorations.current.add(abort);
      try { await handoff.run(owner.generation, async progress => {
        if (!availability.current.enabled || availability.current.offline || availability.current.targetKey !== targetKey)
          throw new SessionHandoffRejectedError(t('sessions.conversation.accessRestoring'));
        const value = await directory.attach(currentTarget.providerId, currentTarget.nativeSessionId, abort.signal, progress.checkOnly ? undefined : owner.generation);
        abort.signal.throwIfAborted();
        progress.onRestoring();
        if (!availability.current.enabled || availability.current.targetKey !== targetKey) throw new Error(t('sessions.conversation.navigationChanged'));
        if (value.nativeSessionId && value.nativeSessionId !== currentTarget.nativeSessionId) throw new Error(t('sessions.conversation.differentSession'));
        const restored = { ...currentTarget, agentId: value.agentId };
        const lease = connections?.acquire(value.agentId, props.replicaFor?.(value.agentId) ?? new AgentReplica(), restored);
        setSession(restored); setError('');
        try { await lease?.client.takeControlAfterNativeResume(); } finally { lease?.release(); }
      }, options); } catch (failure) { if (!abort.signal.aborted) setError(errorWords(failure, t, 'sessions.conversation.restoreFailed')); throw failure; }
      finally { restorations.current.delete(abort); }
      setNativeOwner(current => current?.targetKey === targetKey && current.owner.generation === owner.generation ? undefined : current);
    }} />{error ? <p role="alert">{error}</p> : null}</> : undefined;
  useEffect(() => {
    if (disconnected) { setSession(undefined); setError(''); setNativeOwner(undefined); return; }
    if (props.attachmentManaged) {
      setError(''); setNativeOwner(undefined);
      if (props.attachedSession && sessionKey(props.attachedSession) === targetKey) setSession(props.attachedSession);
      return;
    }
    if (!enabled || !canAttach) return;
    let stopped = false; const abort = new AbortController(); setError('');
    if (attachmentError) { setError(synchronizing ? '' : attachmentError); return; }
    // A session its Host was heard not to have is asked of the Host again, past the attachment and connection this page holds for it.
    const reportedMissing = missingReported.current === targetKey;
    if (!reportedMissing && !discardedAttachment.current && props.attachedSession && sessionKey(props.attachedSession) === sessionKey(currentTarget) && !historyRoleId) { setSession(props.attachedSession); return; }
    if (session && sessionKey(session) === targetKey && !historyRoleId) return;
    const cached = reportedMissing ? undefined : connections?.find(currentTarget);
    if (cached && !historyRoleId) { setSession({ ...currentTarget, agentId: cached.agentId }); return () => { stopped = true; abort.abort(); }; }
    // A Host known to be offline is not asked: the conversation says so and opens by itself when the Host is back (below).
    if (props.offline) return;
    const client = directory;
    // A session its Host already reported missing is not asked for again by another mount of this view (see unavailableSessions).
    const known = historyRoleId ? undefined : unavailable.get(currentTarget);
    // An ended work session is read from the Relay's journal only, never resumed (ended-work-sessions.ts).
    const attachment = known ? Promise.reject(known) : ended ? client.attachEnded(currentTarget.providerId, currentTarget.nativeSessionId, abort.signal)
      : currentTarget.parentNativeSessionId
      ? client.attachChild(currentTarget.providerId, currentTarget.parentNativeSessionId, currentTarget.nativeSessionId, abort.signal)
      : historyRoleId ? client.attachHistorical(currentTarget.providerId, currentTarget.nativeSessionId, historyRoleId, abort.signal)
      : client.attach(currentTarget.providerId, currentTarget.nativeSessionId, abort.signal);
    void attachment.then(value => {
      if (stopped || !availability.current.enabled || availability.current.targetKey !== targetKey) return;
      if (value.nativeSessionId && value.nativeSessionId !== currentTarget.nativeSessionId) throw new Error(t('sessions.conversation.differentSessionReopen'));
      if (missingReported.current === targetKey) missingReported.current = undefined;
      setSession({ ...currentTarget, agentId: value.agentId }); setNativeOwner(undefined);
    }).catch(error => {
      // A person who lost access to a conversation keeps nothing of it on this device.
      if (error instanceof DirectoryError && (error.status === 403 || error.code === 'session_forbidden' || nativeSessionMissing(error))) forgetStoredSession(baseUrl, currentTarget);
      if (!historyRoleId) unavailable.remember(currentTarget, error);
      if (sessionHistoryUnavailable(error)) unopenableSessions.add(currentTarget);
      if (stopped || !availability.current.enabled || availability.current.targetKey !== targetKey) return;
      if (props.familyRoot && props.onSessionUnavailable && nativeSessionMissing(error) && !historyRoleId && !currentTarget.parentNativeSessionId
        && sessionKey(currentTarget) === sessionKey(target)) { props.onSessionUnavailable(currentTarget); return; }
      setError(error instanceof DirectoryError && error.nativeOwner ? '' : errorWords(error, t, 'sessions.conversation.openFailed'));
      setNativeOwner(error instanceof DirectoryError && error.nativeOwner ? { targetKey, owner: error.nativeOwner } : undefined);
    });
    return () => { stopped = true; abort.abort(); };
  }, [baseUrl, currentTarget.hostId, currentTarget.providerId, currentTarget.nativeSessionId, currentTarget.parentNativeSessionId, historyRoleId, attachmentError, attempt, connections, enabled, canAttach, directory, props.attachedSession?.agentId, props.attachmentManaged, disconnected, ended]);
  // A journal-served open is answered before its Host is asked. A Host that turns out not to have the session says so on the session's
  // stream; the view then attaches again, and that attach answers with the Host's own refusal, which shows as for any open.
  const openedKey = session && sessionKey(session) === targetKey ? targetKey : undefined;
  useEffect(() => {
    if (!openedKey || !session || !connections || historyRoleId || props.attachmentManaged) return undefined;
    return connections.watchMissing(session, () => {
      missingReported.current = openedKey;
      setSession(undefined); setAttempt(value => value + 1);
    });
  }, [connections, openedKey, session?.agentId, historyRoleId, props.attachmentManaged]);
  // A Host that comes back opens the conversation again when an attempt failed, or none was made, while it was away.
  const wasOffline = useRef(props.offline);
  useEffect(() => {
    const returned = wasOffline.current && !props.offline;
    wasOffline.current = props.offline;
    if (returned && (error || !session)) { unavailable.forget(currentTarget); setAttempt(value => value + 1); }
  }, [props.offline]);
  const displayedSession = session && sessionKey(session) === targetKey ? session : undefined;
  // A view whose locator was restored while the Relay is unreachable keeps showing its last resolved target, attached;
  // only its input waits (it queues) until a discovery confirms the locator again.
  const locatorWaiting = !!retainedResolution && staleLocator && !retainingInput;
  const pending = disconnected || !!resolutionError && !locatorWaiting || !displayedSession;
  // The view could not open its session: its attach failed or its locator was refused, and it says so with a Retry. A locator
  // that is still synchronizing is a wait, as an attach in flight is; a released view or an offline Host has not failed either.
  const openFailed = !disconnected && !owner && !props.offline && (!!error || !!resolutionError && !(synchronizing && !retainingInput));
  // A view opening its first session, or opening it again after its connection was lost, takes messages, which wait until it
  // is ready (target T4). A failure, an offline Host and a view whose target changed under a previous session do not: the
  // composer's draft may belong to that previous session.
  const opening = pending && !session && !openFailed && !props.offline;
  return <FamilyChat {...props} ended={ended} disconnected={disconnected} opening={opening} openFailed={openFailed} onPendingInputChange={count => {
      setInputOwner(previous => count ? previous?.count === count && sessionKey(previous.source) === sessionKey(target) && sessionKey(previous.target) === sessionKey(currentTarget)
        ? previous : { source: target, target: currentTarget, count } : undefined);
      props.onPendingInputChange?.(count);
    }} session={session ?? { ...currentTarget, agentId: '' }} attachmentAvailable={!disconnected && !!session} target={currentTarget} pending={pending} preview={preview} availabilityError={disconnected || owner ? undefined : resolutionNotice ?? error} nativeTakeover={nativeTakeover}
    onRetryAttachment={retrySynchronizing ?? (enabled && canAttach && !props.offline && !props.attachmentManaged ? () => { unavailable.forget(currentTarget); setAttempt(value => value + 1); } : undefined)} />;
}
function FamilyChat({ ended, disconnected, opening, openFailed, hostLabel, visible = true, mutationBlocked = false, onPendingInputChange, session, pending, transport, navigation, draftStore, draftBinding, imageDraftBinding, imageRecipient: explicitImageRecipient, controls, menuActions, offline, entries, onNavigate, displayBinding, baseUrl, target, preview, viewId, nativePrefixOnly, availabilityError, onRetryAttachment, consoleCommands, onExecuteConsoleCommand, replica, replicaFor, onSessionReady, onSessionBound, windowViewId, sessionPresentation, renderSessionFooter, familyRoot, nativeTakeover, sessionIntent, attachmentAvailable, compact, successionContext: explicitContext, directoryFor }: SessionConversationProps & { ended: boolean; disconnected: boolean; opening: boolean; openFailed: boolean; nativeTakeover?: ReactNode; attachmentAvailable: boolean; session: OpenedSession; pending: boolean; preview?: AgentReplicaState; availabilityError?: string; onRetryAttachment?(): void }) {
  const t = useTranslate();
  const uninstalledAt = useContext(HostUninstallationsContext).uninstalledAt(target.hostId);
  const conversation = useConversationSession(session, transport, replica ?? replicaFor?.(session.agentId), pending, { viewId, nativePrefixOnly, externalAttachment: true, sessionIntent, attachmentAvailable });
  const { state, sessionState, status, actions, questions, setQuestions, imageRecipient, operationBinding } = conversation;
  const nativeIdentityMatches = state?.agent?.id === session.agentId && state.agent.providerId === session.providerId
    && state.agent.runtimeInfo.providerId === session.providerId && state.agent.runtimeInfo.sessionId === session.nativeSessionId;
  const bound = nativeIdentityMatches && !!state?.timeline.initialized && !pending;
  const identityMismatch = !!state?.agent && !nativeIdentityMatches;
  const retainedDisplay = useRef<{ key: string; state: AgentReplicaState }>();
  if (!pending && nativeIdentityMatches && state?.timeline.initialized) retainedDisplay.current = { key: sessionKey(session), state: workspaceDisplayState(state) };
  const retainedState = retainedDisplay.current?.key === sessionKey(target) ? retainedDisplay.current.state : undefined;
  const displayedState = !pending && nativeIdentityMatches && state?.timeline.initialized ? state : retainedState ?? preview ?? (!pending && nativeIdentityMatches ? state : undefined);
  const presentedSession = pending ? { ...target, agentId: session.agentId } : session;
  const safeActions = pending || identityMismatch ? {} : actions;
  const boundReceiver = useRef(onSessionBound); boundReceiver.current = onSessionBound;
  useEffect(() => {
    if (bound) boundReceiver.current?.(session, viewId, windowViewId);
  }, [session.hostId, session.providerId, session.nativeSessionId, session.agentId, viewId, windowViewId, bound]);
  useEffect(() => { onSessionReady?.(conversation); return () => onSessionReady?.(undefined); }, [onSessionReady, conversation.sendQueuedInput, actions.sendMessage]);
  const open = (destination: SessionEntry | AgentChildSessionView) => {
    if (pending) throw new Error(t('sessions.conversation.stillOpening'));
    if (offline) throw new Error(t('sessions.conversation.hostOffline'));
    return onNavigate(destination, childrenFor, presentedSession);
  };
  const navigationActions: SessionViewNavigationActions = {
    openChildSession: async child => open(child), openSession: async target => { await open(target); return true; },
  };
  const source = viewId ? { ...session, viewId } : session;
  const inherited = navigation?.(source, displayedState, navigationActions);
  const local = sessionViewNavigation({ source, state: displayedState, entries, ...navigationActions });
  const childrenFor = (id: string) => {
    const children = new Map((inherited?.childrenFor(id) ?? []).map(child => [child.nativeSessionId, child]));
    for (const child of local.childrenFor(id)) children.set(child.nativeSessionId, { ...children.get(child.nativeSessionId), ...child });
    return [...children.values()];
  };
  const key = JSON.stringify([target.hostId, target.providerId, target.nativeSessionId]);
  const composerDraft = draftBinding ?? { store: draftStore, key: `session:${key}` };
  // The draft follows the owner to every device, for the session this composer writes to: not history, not a subagent.
  useSharedDraft(composerDraft, target, !operationBinding.historical && !target.parentNativeSessionId);
  const presentationContext: FamilySessionPresentationContext = {
    ...conversation, session: presentedSession, viewId, windowViewId, conversation, pending, offline, controls, menuActions, isRoot: familyRoot,
    actions: safeActions,
    state: displayedState,
    imageRecipient: explicitImageRecipient ?? imageRecipient,
  };
  const presentation = sessionPresentation?.(presentationContext);
  const ready = useContext(WorkspaceReady), operations = useContext(SessionViewOperationsContext);
  const succession = explicitContext ?? operations?.successionContextFor?.(viewId);
  const matches = !operationBinding.historical && !session.parentNativeSessionId && succession?.target.providerId === session.providerId
    && succession.target.nativeSessionId === session.nativeSessionId;
  const localDirectory = useMemo(() => new SessionDirectoryClient(baseUrl, undefined, session.hostId), [baseUrl, session.hostId]);
  const [refreshKey, setRefreshKey] = useState(0);
  const context = useSuccessionContext({ directory: directoryFor?.(session.hostId ?? 'local') ?? localDirectory,
    operationId: matches ? succession.operationId : undefined, target: matches ? succession.target : undefined,
    enabled: ready && !offline && !disconnected, refreshKey });
  const contextKey = matches ? JSON.stringify([succession.operationId, viewId, session.hostId, session.providerId, session.nativeSessionId]) : undefined;
  const evidence = `${state?.timeline.epoch}:${state?.timeline.entries.at(-1)?.seqEnd}`;
  const observed = useRef({ contextKey, evidence });
  useEffect(() => {
    if (contextKey && observed.current.contextKey === contextKey && observed.current.evidence !== evidence) setRefreshKey(value => value + 1);
    observed.current = { contextKey, evidence };
  }, [contextKey, evidence]);
  const pendingInput = useRef<{ key: string; count: number }>();
  const reportPendingInput = (count: number) => {
    onPendingInputChange?.(count);
    presentation?.onPendingInputChange?.(count);
    if (!contextKey) return;
    const previous = pendingInput.current;
    pendingInput.current = { key: contextKey, count };
    if (previous?.key === contextKey && previous.count > 0 && count === 0) setRefreshKey(value => value + 1);
  };
  const firstInputPresentation = contextKey ? {
    pendingFirstInputContext: context && context.state !== 'materialized' ? { state: context.state, onRetry: context.onRetry } : undefined,
  } : undefined;
  return <CommunicationNavigationContext.Provider value={inherited?.communication}><LabWorkbench displayBinding={familyDisplayBinding({ displayBinding, target, entries, viewId, windowViewId })} headingMode={compact ? 'toolbar' : 'inline'}
    sessionIdentity={presentedSession} hostLabel={hostLabel} host={{ online: !offline, ...(hostLabel ? { name: hostLabel } : {}), ...(uninstalledAt === undefined ? {} : { uninstalled: true as const, uninstalledAt }) }} consoleCommands={consoleCommands} onExecuteConsoleCommand={onExecuteConsoleCommand} nativeTakeover={nativeTakeover}
    childrenFor={childrenFor} onOpenChildSession={navigationActions.openChildSession}
    resolveSessionLink={id => inherited?.resolveSessionLink(id) ?? local.resolveSessionLink(id)} revealEntry={inherited?.revealEntry}
    state={displayedState} sessionState={pending ? undefined : sessionState} sessionStatus={pending ? 'connecting' : status} attachingAgentId={operationBinding.source.agentId} actions={safeActions} operationBinding={operationBinding}
    draftSessionKey={key} draftBinding={composerDraft} imageDraftBinding={imageDraftBinding} imageRecipient={pending ? undefined : explicitImageRecipient ?? imageRecipient} questionDrafts={pending ? {} : questions}
    onQuestionDraftChange={(id, value) => setQuestions(current => ({ ...current, [id]: value }))}
    conversationPath={<strong className="agent-session-title">{presentedSession.title}</strong>} {...presentation} {...firstInputPresentation}
    visible={visible && presentation?.visible !== false} mutationBlocked={mutationBlocked || presentation?.mutationBlocked}
    draftOnly={pending && !opening || identityMismatch || !!presentation?.draftOnly} openFailed={openFailed}
    sessionManager={presentation?.sessionManager ?? <>{controls}<SessionHeadingActions sessionKey={key} alwaysCollapsed={!!menuActions}><SessionLink session={target} />{menuActions}</SessionHeadingActions></>}
    onPendingInputChange={reportPendingInput} headingStart={presentation?.headingStart} {...(ended ? { endedNote: t('sessions.conversation.endedNote') } : {})}
    composerNotice={<>{/* While the Host is away the conversation opens again by itself once it is back; nothing to retry. */}
      {availabilityError && !offline ? <p role="alert">{availabilityError} <button type="button" onClick={onRetryAttachment} disabled={!onRetryAttachment}>{t('common.retry')}</button></p> : null}{presentation?.composerNotice}</>} />{renderSessionFooter?.(presentationContext)}</CommunicationNavigationContext.Provider>;
}

function familyDisplayBinding({ displayBinding, target, entries, viewId, windowViewId }: Pick<SessionConversationProps, 'displayBinding' | 'target' | 'entries' | 'viewId' | 'windowViewId'>) {
  return displayBinding && { ...displayBinding, key: target.nativeSessionId === entries[0]?.nativeSessionId
    ? displayBinding.key : (displayBinding.key === viewId || displayBinding.key === windowViewId) ? displayBinding.key : `${displayBinding.key}:${target.nativeSessionId}` };
}

