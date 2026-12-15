// Attention, tracking and the bot roster.
import { useLastKnownReplies } from './useLastKnownReplies.js';
import { attentionDestination, attentionSets, botDirectorySources as botDirectorySourcesOf, keySignature, readableSessions as readableSessionsOf } from '../features/sessions/attention-targets.js';
import { assistantAddress, botViews, pushTag, windowPrimaryViewId, type SubSessionLive, type TaskView } from '@orchardworks/agent-remote-protocol';
import { windowSessionAddress } from '../kernel/reminder-notification.js';
import { useOtherSessions, type OtherSessionSource } from '../features/chats/useOtherSessions.js';
import { projectBotRoster, type BotRosterOptions, type BotRow } from '../kernel/bot-roster.js';
import { projectShared } from '../features/chats/shared-roster.js';
import { endedWorkSessions } from '../kernel/ended-work-sessions.js';
import { mainSessionBusyMinutes, workingSubSessions } from '../features/tasks/task-directory.js';
import { anythingHiddenInChats } from '../kernel/hidden-in-chats.js';
import { assistantReminders, type Reminder } from '../kernel/assistant-groups.js';
import { sharedReminders } from '../features/chats/bot-attention.js';
import { appBadgeCount, browserBadge, installedApp, unreadInTitle } from '../kernel/app-badge.js';
import { sessionReadKey, shownReplyAt, useSharedFeedOf, type SharedFeedsSnapshot } from '../kernel/shared-feeds.js';
import { sessionActivity } from '../kernel/session-activity-status.js';
import { hostCondition, type AgentReplica, type SessionStateRef } from '@orchardworks/agent-client';
import { type SessionEntry, sessionKey } from '../kernel/session-tree.js';
import { useSessionAttention } from '../kernel/useSessionAttention.js';
import { useSessionTracking } from '../features/sessions/useSessionTracking.js';
import { sessionConnectionFailure } from '../kernel/SessionConnectionNotice.js';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { lendTurnRunning } from '../app-shell/register.js';
import { useTranslate } from '@orchardworks/agent-client-web/react';
import { compositionSelection } from '../kernel/session-composition.js';
import { SessionDirectoryClient } from '../kernel/directory-client.js';
import { viewKey } from './helpers.js';
import { subscribeAfterPaint } from './after-paint.js';
import type { WorkbenchShellSlice } from './useWorkbenchShell.js';
import type { SideNavigationSlice } from './useSideNavigation.js';
import type { SessionSuccessionBindingSlice } from './useSessionSuccessionBinding.js';
import type { WindowModeActionsSlice } from './useWindowModeActions.js';
import type { PanelsAndShortcutsSlice } from './usePanelsAndShortcuts.js';
import type { SideSelectionSlice } from './useSideSelection.js';
import type { FocusedAskSlice } from './useFocusedAsk.js';
import type { SessionOpeningSlice } from './useSessionOpening.js';
import type { ConversationConnectionsSlice } from './useConversationConnections.js';
import type { RequestedSessionSlice } from './useRequestedSession.js';
import type { WindowViewActionsSlice } from './useWindowViewActions.js';
import type { ProviderCreationSlice } from './useProviderCreation.js';
import type { ViewSessionStateSlice } from './useViewSessionState.js';
import type { WorkbenchRecordsSlice } from './useWorkbenchRecords.js';
import type { ViewTargetsSlice } from './useViewTargets.js';
import type { SharedFeedsSlice } from './useSharedFeeds.js';
import type { ProviderStateSlice } from './useProviderState.js';
import type { RemoteHostStateSlice } from './useRemoteHostState.js';
import type { DocksAndBotSelectionSlice } from './useDocksAndBotSelection.js';
import type { AppInputs } from './types.js';
import type { AppLate } from './types.js';
import { useKeyedCallback } from '../kernel/keyed-callback.js';

export function useAttentionAndRoster(scope: Pick<AppInputs & WorkbenchShellSlice & SideNavigationSlice & SessionSuccessionBindingSlice & WindowModeActionsSlice & PanelsAndShortcutsSlice & SideSelectionSlice & FocusedAskSlice & SessionOpeningSlice & ConversationConnectionsSlice & RequestedSessionSlice & WindowViewActionsSlice & ProviderCreationSlice & ViewSessionStateSlice & WorkbenchRecordsSlice & ViewTargetsSlice & SharedFeedsSlice & ProviderStateSlice & RemoteHostStateSlice & DocksAndBotSelectionSlice, 'accessReady' | 'canRead' | 'activated' | 'addressSession' | 'ask' | 'askActivitySessions' | 'baseUrl' | 'beginCatchUp' | 'bindDirectorySession' | 'botBinding' | 'botTargets' | 'closeContext' | 'closeInspector' | 'compactLayoutRef' | 'connections' | 'currentBotSession' | 'directory' | 'directoryDestination' | 'earlierBotSessions' | 'latestEligible' | 'letterRequest' | 'navigation' | 'openAsk' | 'openSession' | 'openWindows' | 'pageVisible' | 'providers' | 'readableBots' | 'rememberTrackedView' | 'remoteHosts' | 'replicaFor' | 'revealSession' | 'selectedBot' | 'selectedHost' | 'setDetachedSideRoot' | 'setFailure' | 'setNativeTakeover' | 'setSessionNotice' | 'sharedFeeds' | 'showView' | 'sourceStateFor' | 'succession' | 'teamRoster' | 'trackEntryId' | 'trackedViews' | 'transitionRef' | 'transport' | 'userScoped' | 'visibleBots' | 'visibleWindows' | 'windowMode' | 'windowModeRef' | 'windowWorkspace'>, late: AppLate) {
  const { accessReady, canRead, activated, addressSession, ask, askActivitySessions, baseUrl, beginCatchUp, bindDirectorySession, botBinding, botTargets, closeContext, closeInspector, compactLayoutRef, connections, currentBotSession, directory, directoryDestination, earlierBotSessions, latestEligible, letterRequest, navigation, openAsk, openSession, openWindows, pageVisible, providers, readableBots, rememberTrackedView, remoteHosts, replicaFor, revealSession, selectedBot, selectedHost, setDetachedSideRoot, setFailure, setNativeTakeover, setSessionNotice, sharedFeeds, showView, sourceStateFor, succession, teamRoster, trackEntryId, trackedViews, transitionRef, transport, userScoped, visibleBots, visibleWindows, windowMode, windowModeRef, windowWorkspace } = scope;

  const attention = useSessionAttention(baseUrl, userScoped && accessReady, item => {
    const destination = attentionDestination(sessionKey(item), {
      windowMode, eligibleKeys: latestEligible.current, openWindows, keyOf: sessionKey,
      askTargetKey: session => { const target = ask.entryFor(session, succession.ownerFor(viewKey(session))).record?.target; return target ? sessionKey(target) : undefined; },
    });
    if (destination.kind === 'ignore') return;
    if (destination.kind === 'bot-row') {
      const row = projectBotRoster(windowWorkspace.groups, [], { status: () => 'unknown', current: currentBotSession }).sections
        .flatMap(section => section.rows).find(row => sessionKey(row.session) === sessionKey(item));
      if (row) navigation.select({ kind: 'bot', groupId: row.groupId, viewId: row.viewId });
      return;
    }
    showView('workbench'); closeContext(); closeInspector();
    if (destination.kind === 'reveal') revealSession(destination.session);
    else if (destination.kind === 'ask') { revealSession(destination.source); openAsk(destination.source, sourceStateFor(destination.source)); }
    else void openSession(item, undefined, undefined, false, undefined, 'history');
  }, navigation.mode);

  // Bot mode reminds from the shared channel (below), so only Window mode's observations notify.
  const observeAttention = useCallback((session: SessionEntry, value: import('../kernel/tracking-state.js').SessionObservation) => {
    if (windowModeRef.current && latestEligible.current.has(sessionKey(session))) attention.observe(session, value);
  }, [attention.observe]);

  // Bot mode follows its bots through the states the Relay shares, not a stream each (decision 11).
  const tracking = useSessionTracking(baseUrl, transport, windowMode && addressSession ? sessionKey(addressSession) : undefined,
    windowMode ? openWindows : [], windowMode ? askActivitySessions : [], connections, accessReady && succession.observerReady,
    windowMode ? visibleWindows : visibleBots, observeAttention, !windowMode ? { includeTracked: false, additionalSessions: [] } : undefined);

  async function openTrackedSession(item: SessionEntry): Promise<void> {
    if (!directory || transitionRef.current) return;
    try {
      const destination = directoryDestination();
      if (destination && windowWorkspace.readWindow()?.views.find(view => view.id === destination.viewId)?.placement !== 'primary') {
        await bindDirectorySession(item, destination);
        showView('workbench'); closeContext();
        return;
      }
      rememberTrackedView();
      const entryId = trackEntryId(item), slot = succession.document.slots.find(slot => slot.id === trackedViews.entry(entryId)?.slotId) ?? succession.ensureView(item);
      trackedViews.bind(entryId, slot.id);
      const view = tracking.observations[sessionKey(item)]?.changed ? undefined : trackedViews.get(entryId);
      const primary = view?.primary ?? compositionSelection(slot);
      const observation = tracking.observations[sessionKey(primary)];
      if (observation?.agentId && observation.connection === 'ready') beginCatchUp(replicaFor(observation.agentId), observation.cursor);
      if (!destination) {
        if (await openSession(primary, undefined, undefined, false, view ? () => trackedViews.get(entryId) : undefined, undefined, undefined, view?.primarySlot ?? slot.id)) trackedViews.select(entryId);
        return;
      }
      // The session lands in the destination, or beside it when the destination is a bot (rule 6): the selected primary group shows it.
      const selectedDestination = () => {
        const current = windowWorkspace.readWindow(), viewId = current?.selectedPrimaryViewId, binding = current?.views.find(view => view.id === viewId)?.binding;
        return current?.id === destination.windowId && !!viewId && windowPrimaryViewId(current, current.selectedViewId) === viewId
          && binding && sessionKey(binding) === sessionKey(primary) && binding.parentNativeSessionId === primary.parentNativeSessionId && !binding.sessionIntent;
      };
      letterRequest.current?.abort(); trackedViews.select();
      setDetachedSideRoot(undefined); setNativeTakeover(undefined);
      showView('workbench'); setFailure(undefined); setSessionNotice(undefined); closeContext();
      if (compactLayoutRef.current) closeInspector();
      const opened = await bindDirectorySession(primary, destination, { primarySlot: view?.primarySlot ?? slot.id,
        read: view ? () => selectedDestination() && windowWorkspace.readWindow()?.selectedViewId === windowWorkspace.readWindow()?.selectedPrimaryViewId ? trackedViews.get(entryId) : undefined : undefined });
      if (opened && selectedDestination()) trackedViews.select(entryId);
    } catch (error) { setSessionNotice(sessionConnectionFailure(error, false)); }
  }

  const { eligible, displayed } = attentionSets({ enabled: attention.enabled, windowMode, tracked: tracking.sessions, openWindows, askSessions: askActivitySessions.map(entry => entry.session), botTargets });

  latestEligible.current = new Set(eligible.map(sessionKey));

  const eligibleKeys = keySignature(eligible, sessionKey);

  const displayedKeys = keySignature(displayed, sessionKey);

  useLayoutEffect(() => {
    attention.notifier.setEligible(eligible);
    attention.notifier.setDisplayed(displayed);
  }, [attention.notifier, eligibleKeys, displayedKeys, attention.enabled, navigation.mode]);

  // Reads the latest shared states; components that show statuses render again when they change (useSharedStates).
  const windowSessionStatus = useCallback((session: SessionStateRef) => sessionActivity(session, tracking.liveObservations, sharedFeeds.get().states), [tracking.liveObservations, sharedFeeds]);

  // A new build waits while an agent's turn runs in a conversation on screen (app-shell/new-version.ts): the person is watching it arrive.
  const onScreenNow = useRef<readonly { hostId?: string; providerId: string; nativeSessionId: string }[]>([]);
  onScreenNow.current = windowMode ? visibleWindows : visibleBots;
  const statusNow = useRef(windowSessionStatus);
  statusNow.current = windowSessionStatus;
  useEffect(() => lendTurnRunning(() => onScreenNow.current.some(({ hostId, providerId, nativeSessionId }) => {
    if (!hostId) return false;
    const status = statusNow.current({ hostId, providerId, nativeSessionId });
    return status === 'running' || status === 'starting';
  })), []);

  // Bot mode's reminders: a bot that starts waiting or finishes, unless its conversation is on screen.
  const sharedAttention = useRef(new Map<string, import('@orchardworks/agent-remote-protocol').SessionActivityState>());

  const botTargetKeys = JSON.stringify(botTargets.map(sessionKey).sort());

  // The chats on this page's screen: no page reminds of one while a visible page shows it.
  const onScreen = windowMode ? visibleWindows : readableBots;
  const onScreenKeys = keySignature(onScreen, sessionKey);
  useLayoutEffect(() => { attention.notifier.setOnScreen(onScreen); }, [attention.notifier, onScreenKeys]);

  useEffect(() => {
    if (windowMode || !attention.enabled) { sharedAttention.current = new Map(); return; }
    // Follows the shared states as they arrive, without rendering App for them.
    let seen: SharedFeedsSnapshot['states'] | null = null;
    const remind = () => {
      const states = sharedFeeds.get().states;
      if (states === seen) return;
      seen = states;
      const { next, reminders } = sharedReminders(sharedAttention.current, botTargets, states);
      sharedAttention.current = next;
      // The notifier leaves out a chat any visible page of this browser shows, this one included.
      for (const { session, reminder, identity } of reminders) void attention.notifier.remind(session, reminder, identity);
    };
    remind();
    return sharedFeeds.subscribe(remind);
  }, [sharedFeeds, windowMode, attention.enabled, attention.notifier, botTargetKeys]);

  const botDirectorySources = useMemo<OtherSessionSource[]>(() => botDirectorySourcesOf({
    localProviders: providers, selectedHostId: selectedHost.id, selectedDirectory: directory, hosts: remoteHosts,
    directoryFor: hostId => new SessionDirectoryClient(baseUrl, undefined, hostId),
  }), [baseUrl, providers, remoteHosts, directory, selectedHost.id]);

  const otherSessions = useOtherSessions(botDirectorySources, !windowMode && activated && accessReady);


  const t = useTranslate();
  // Who the bots are, for App's own use (search, the selected bot), named in the reader's words as the roster on screen names
  // them; the roster on screen adds the shared IM state itself.
  const botRoster = useMemo(() => projectBotRoster(windowWorkspace.groups, otherSessions.sessions, { status: () => 'unknown',
    current: currentBotSession, earlier: earlierBotSessions, t }), [windowWorkspace.groups, otherSessions.sessions, currentBotSession, earlierBotSessions, t]);

  // A muted assistant or group sends no reminders, and a group set to "needs you" only that one, in either mode.
  const reminderRules = useRef(new Map<string, readonly Reminder[]>());
  reminderRules.current = new Map(botRoster.sections.flatMap(section => {
    const group = windowWorkspace.readGroup(section.groupId);
    return section.rows.map(row => [sessionKey(row.session), assistantReminders(group, row.details)] as const);
  }));
  // While push is on for this device, the Relay reminds it of every assistant of the account (a bot view of any group), so the page does not too.
  const pushed = useRef({ on: false, sessions: new Set<string>() });
  pushed.current = { on: attention.pushOn, sessions: new Set(windowWorkspace.groups.flatMap(group => botViews(group).map(view => sessionKey(view.binding)))) };
  useEffect(() => { attention.notifier.setReminderRule((key, reminder) => !(pushed.current.on && pushed.current.sessions.has(key)) && (reminderRules.current.get(key)?.includes(reminder) ?? true)); }, [attention.notifier]);
  // A page's reminder says what a push of it says: the assistant as the roster names it (a staff bot's need under its chief), the start
  // of its unread reply unless this device hides previews, and the conversation's address; a session outside any assistant, its title.
  const senderFacts = useRef({ rows: new Map<string, BotRow>(), previews: true });
  senderFacts.current = { rows: new Map(botRoster.sections.flatMap(section => section.rows.map(row => [sessionKey(row.session), row] as const))),
    previews: attention.notifications.push?.previews ?? true };
  useEffect(() => { attention.notifier.setReminderSenders((session, reminder) => {
    const { rows, previews } = senderFacts.current, row = rows.get(sessionKey(session));
    const ref = { hostId: session.hostId ?? 'local', providerId: session.providerId, nativeSessionId: session.nativeSessionId };
    const shared = sharedFeeds.get(), reply = shared.states?.reply(ref);
    // The Relay's rule (`reminderText`): the reply's preview while the reply is after the session's read position.
    const readAt = shared.reads?.readAt(ref);
    const text = previews && reply && (readAt === undefined || reply.replyAt > readAt) ? reply.preview : undefined;
    if (!row) return { name: session.title, url: windowSessionAddress(session), ...(text ? { text } : {}) };
    const chief = reminder === 'waiting' && row.details.chief ? [...rows.values()].find(other => other.details.botId === row.details.chief) : undefined;
    return { ...(chief ? { name: chief.name, member: row.name, tag: pushTag(chief.binding) } : { name: row.name }), url: assistantAddress(row.groupId, row.viewId), ...(text ? { text } : {}) };
  }); }, [attention.notifier, sharedFeeds]);

  /** A Host as the Relay last said, named as the Hosts list names it. */
  const hostFacts = (shared: SharedFeedsSnapshot) => (hostId: string) => {
    const sharedHost = shared.states?.host(hostId), listed = remoteHosts.find(host => host.id === hostId), name = listed?.name;
    const online = sharedHost?.online ?? listed?.online, reconnecting = !online && (sharedHost ? sharedHost.reconnecting === true : listed?.reconnecting === true);
    const gone = listed && hostCondition(listed).state === 'uninstalled' ? listed : undefined;
    return online === undefined && !gone ? undefined : { online: gone ? false : online!, ...(reconnecting && !gone ? { reconnecting: true as const } : {}), ...(name ? { name } : {}), ...(gone ? { uninstalled: true as const, ...(gone.uninstalledAt === undefined ? {} : { uninstalledAt: gone.uninstalledAt }) } : {}) };
  };
  /** Whether a Host offers a provider, from the providers it listed; unknown while it listed none. */
  const providerFacts = (hostId: string, providerId: string) => {
    const listed = remoteHosts.find(host => host.id === hostId)?.providers;
    if (!listed?.length) return undefined;
    const found = listed.find(provider => provider.providerId === providerId);
    return { name: found?.displayName ?? providerId, available: !!found };
  };
  const lastReply = useLastKnownReplies(baseUrl, canRead, windowWorkspace.groups, sharedFeeds);
  const endedWork = useMemo(() => endedWorkSessions(teamRoster?.baseUrl === baseUrl ? teamRoster.tasks : undefined), [baseUrl, teamRoster]);
  /** What a sub-session's own Host says of its session now: the Host's condition, the session's state and whether its runtime is resident. */
  const subSessionLive = (shared: SharedFeedsSnapshot) => (worker: TaskView['worker']): SubSessionLive | undefined => {
    const known = hostFacts(shared)(worker.hostId), host = known ? hostCondition(known).state : undefined;
    if (!worker.nativeSessionId) return host ? { host } : undefined;
    const session = { hostId: worker.hostId, providerId: worker.providerId, nativeSessionId: worker.nativeSessionId }, residency = shared.states?.residency(session);
    return { ...(host ? { host } : {}), state: sessionActivity(session, tracking.liveObservations, shared.states), ...(residency ? { resident: residency.resident } : {}) };
  };
  const rosterOptions = (shared: SharedFeedsSnapshot): BotRosterOptions => ({ workEndedAt: endedWork.endedAt,
    status: session => sessionActivity(session, tracking.liveObservations, shared.states), host: hostFacts(shared), t,
    residency: session => shared.states?.residency(session), provider: providerFacts,
    workingSubSessions: session => workingSubSessions(teamRoster?.baseUrl === baseUrl ? teamRoster.tasks : undefined, session, subSessionLive(shared)),
    mainSessionBusy: session => mainSessionBusyMinutes(teamRoster?.baseUrl === baseUrl ? teamRoster.tasks : undefined, session, Date.now()),
    current: currentBotSession, earlier: earlierBotSessions, reply: session => shared.states?.reply(session) ?? lastReply(session), unread: (session, replyAt) => !!shared.reads?.unread(session, replyAt),
    draft: session => shared.drafts?.draft(session)?.text, waiting: session => (shared.outbox?.entries(session).length ?? 0) > 0,
    activityAt: session => latestOf(shared.states?.state(session).updatedAt, (shared.states?.reply(session) ?? lastReply(session))?.replyAt) });
  // The roster's projections change with what they read; the shared IM state is their argument, read where they are shown.
  const rosterKeys = [windowWorkspace.groups, otherSessions.sessions, endedWork, tracking.liveObservations, remoteHosts, teamRoster, baseUrl,
    currentBotSession, earlierBotSessions, lastReply, t];
  const projectSharedRoster = useKeyedCallback((shared: SharedFeedsSnapshot) => projectBotRoster(windowWorkspace.groups, otherSessions.sessions, rosterOptions(shared)), rosterKeys);
  // The app badge's number follows the shared state (unread chats and needs you) while the page runs; the service worker sets it with each push.
  // In a browser tab the title carries the same number; the installed app's title does not, as its icon's badge shows it.
  // The committed render's projection, the one the roster on screen holds, so the count reuses the roster's projection of a snapshot.
  const projectedRoster = useRef(projectSharedRoster);
  useLayoutEffect(() => { projectedRoster.current = projectSharedRoster; });
  useEffect(() => {
    if (!accessReady) return;
    const badge = browserBadge(), inTab = !installedApp();
    let shown: number | undefined;
    // The whole roster is projected again for the count, so it runs after the paint of the first rows and of each push's rows,
    // at most once a frame however many pushes arrive.
    const stop = subscribeAfterPaint(sharedFeeds.subscribe, () => {
      // The roster on screen projected this snapshot with this render's inputs already; the count reads that projection.
      const next = appBadgeCount(projectShared(projectedRoster.current, sharedFeeds.get()).sections.flatMap(section => section.rows));
      if (next === shown) return;
      shown = next;
      if (inTab) unreadInTitle.set(next);
      if (badge) void (next ? badge.set(next) : badge.clear()).catch(() => undefined);
    }, { initial: true });
    return () => { stop(); unreadInTitle.set(0); };
  }, [sharedFeeds, accessReady, windowWorkspace.groups]);
  /** Everyone: every assistant of the account, the hidden and resting ones included (the Hidden section of Chats lists what Chats leaves out). */
  const projectSharedDirectory = useKeyedCallback((shared: SharedFeedsSnapshot) => anythingHiddenInChats(windowWorkspace.groups)
    ? projectBotRoster(windowWorkspace.groups, [], { ...rosterOptions(shared), everyone: true }) : { sections: [], other: [] }, rosterKeys);

  // A conversation on screen, with the page visible, is read up to its latest reply on every device. In Bot mode it
  // continues into the session before a handoff, whose last reply may still be the latest.
  const readableSessions: Array<Pick<SessionEntry, 'hostId' | 'providerId' | 'nativeSessionId'>> = readableSessionsOf({
    windowMode, visibleWindows, visibleBots: readableBots, botSession: selectedBot.group && selectedBot.view ? botBinding : undefined,
    earlier: () => earlierBotSessions(selectedBot.group!.window.id, selectedBot.view!.id, botBinding!),
  });

  const readableKeys = readableSessions.map(sessionKey).join('\n');

  useEffect(() => {
    if (!pageVisible || !transport.markSessionRead) return;
    const before = sharedFeeds.positionsBeforeReading, keys = new Set<string>();
    const refs = readableSessions.map(session => ({ hostId: session.hostId ?? 'local', providerId: session.providerId, nativeSessionId: session.nativeSessionId }));
    // Up to a reply the conversation shows, or the latest one its Host shares, whichever arrives first: the position only moves forward.
    // A chat the owner marked unread is read again once it shows, with or without a reply.
    const markAt = (ref: (typeof refs)[number], replyAt: number | undefined) => {
      const { reads } = sharedFeeds.get();
      if (!reads?.unread(ref, replyAt)) return;
      const key = sessionReadKey(ref), from = reads.readAt(ref) ?? reads.since;
      if (!before.has(key) && from !== undefined) { before.set(key, from); keys.add(key); }
      const at = replyAt ?? from;
      if (at !== undefined) transport.markSessionRead!(ref, at);
    };
    // Marks as the shared states and read positions arrive, without rendering App for them.
    const markShared = () => { for (const ref of refs) markAt(ref, sharedFeeds.get().states?.reply(ref)?.replyAt); };
    // Marks as each conversation on screen renders a reply, following its connection's replica.
    const shown = new Map<string, { replica?: AgentReplica; stop(): void }>();
    const follow = () => {
      for (const ref of refs) {
        const key = sessionReadKey(ref), replica = connections.find(ref)?.replica, current = shown.get(key);
        if (current?.replica === replica) continue;
        current?.stop();
        const read = () => markAt(ref, replica && shownReplyAt(replica.getState().timeline.entries));
        shown.set(key, { ...(replica ? { replica } : {}), stop: replica ? replica.subscribe(read) : () => {} });
        read();
      }
    };
    markShared(); follow();
    const stopShared = sharedFeeds.subscribe(() => { markShared(); follow(); }), stopConnections = connections.subscribe(follow);
    return () => { stopShared(); stopConnections(); for (const { stop } of shown.values()) stop(); for (const key of keys) before.delete(key); };
  }, [pageVisible, readableKeys, sharedFeeds, transport, connections]);

  const botPlace = navigation.place?.kind === 'bot' ? navigation.place : undefined;

  /** The selected bot's activity: a finished turn may have named its session. */
  const selectedBotSessionRef = botPlace ? botRoster.sections.find(section => section.groupId === botPlace.groupId)?.rows.find(row => row.viewId === botPlace.viewId)?.session : undefined;

  // Only the window titles' trigger: the shown conversation renders its own state, so App does not render again for it.
  const selectedBotStatus = useSharedFeedOf(sharedFeeds, shared => selectedBotSessionRef ? sessionActivity(selectedBotSessionRef, tracking.liveObservations, shared.states, { shown: false }) : undefined);
  late.tracking = tracking;
  return { attention, tracking, openTrackedSession, windowSessionStatus, otherSessions, botRoster, projectSharedRoster, projectSharedDirectory, selectedBotStatus };
}

export type AttentionAndRosterSlice = ReturnType<typeof useAttentionAndRoster>;

/** The later of two times, either of which may be unknown. */
function latestOf(a: number | undefined, b: number | undefined): number | undefined {
  return a === undefined ? b : b === undefined ? a : Math.max(a, b);
}
