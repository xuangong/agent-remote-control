// The Workbench screen: the context providers, the Window-mode shell and the Bot-mode surfaces, composed from the views of the views directory.
import { openWorkSession } from '../kernel/work-session-open.js';
import { useWatchTeamRoster } from '../kernel/useTeamRoster.js';
import { LiveConnectionsContext } from '../kernel/useLiveBudget.js';
import { WindowSessionBridgeContext } from '../kernel/window-session-bridge-context.js';
import { SharedDraftsContext } from '../conversation/useSharedDraft.js';
import { SessionConversationSurfaces } from '../conversation/SessionConversationSurfaces.js';
import { WindowLayoutContext, WindowPresentationContext } from '../kernel/window-workspace-context.js';
import { SharedFeedsContext } from '../kernel/shared-feeds.js';
import { SessionViewOperationsContext } from '../conversation/session-view-operations.js';
import { SessionDescriptionsContext } from '../kernel/session-description-context.js';
import { AskViewScope } from '../kernel/useAskVisibility.js';
import { ConversationConnectionScope } from '../conversation/conversation-connections.js';
import { TrackViewScope } from '../kernel/useSessionAttention.js';
import { ToastActivity } from '../kernel/Toast.js';
import { useCallback, useMemo, type ReactNode } from 'react';
import { HostUninstallationsContext, type HostUninstallations } from '../kernel/host-uninstallations.js';
import { EndedWorkSessionsContext, endedWorkSessions } from '../kernel/ended-work-sessions.js';
import { IncidentReportContext, type IncidentReporting } from '../kernel/incident-report.js';
import { hookUrlOf } from './hook-url.js';
import { PushOffNotice } from '../app-shell/PushOffNotice.js';
import { bringBackText, taskDirectory } from '../features/tasks/task-directory.js';
import { sendPersonInput } from '../conversation/fork-actions.js';
import { BotThreadClient, hostCondition, MoveClient, PresenceClient, RemoteChainClient, RemoteTeamClient } from '@orchardworks/agent-client';
import { workspaceFetch } from '../kernel/workspace-access.js';
import { HttpPreviewClient } from '@orchardworks/agent-client';
import { RecoveryScope } from '../kernel/conversation-recovery.js';
import type { RemoteHost } from '../kernel/remote-host.js';
import { SurfacePlaceContext, PreviewProvider, PreviewWorkspace, SessionExcerptNavigation, TaskDirectoryContext, useTranslate, type TaskDirectory } from '@orchardworks/agent-client-web/react';
import { SessionDockProvider } from '../kernel/SessionDock.js';
import { SidebarResize } from '../features/windows/SidebarResize.js';
import { VscodeTunnelScope } from '../kernel/vscode-tunnel.js';
import type { AppScope } from './types.js';
import { WindowRecovery } from './views/WindowRecovery.js';
import { WindowMenus } from './views/WindowMenus.js';
import { AskWorkspaces } from './views/AskWorkspaces.js';
import { MobileNavigation } from './views/MobileNavigation.js';
import { NavigationChrome } from './views/NavigationChrome.js';
import { PageSurface } from './views/PageSurface.js';
import { usePhoneLayout } from '../kernel/usePhoneLayout.js';
import { GlobalViewOptions } from './views/GlobalViewOptions.js';
import { AppBar } from './views/AppBar.js';
import { ContextRail } from './views/ContextRail.js';
import { ShortcutSlots } from './views/ShortcutSlots.js';
import { SessionsPage } from './views/SessionsPage.js';
import { WindowToolbarRow } from './views/WindowToolbarRow.js';
import { SessionWindows } from './views/SessionWindows.js';
import { EmptyWindow } from './views/EmptyWindow.js';
import { WorkspaceNotices } from './views/WorkspaceNotices.js';
import { SessionDocks } from './views/SessionDocks.js';
import { TraceSection } from './views/TraceSection.js';
import { LazyCommandPalette, LazyShortcutsSheet, useScreenPreload, useSurfaceIntent } from './lazy-screens.js';
import { SessionDialogs } from './views/SessionDialogs.js';
import { InspectorRail } from './views/InspectorRail.js';
import { WindowSheets } from './views/WindowSheets.js';
import { BotWorkbenchProvider } from './views/BotWorkbenchProvider.js';
import { BotModeSurfaces } from './views/BotModeSurfaces.js';
import { AssistantNamesContext } from '../kernel/names-context.js';
import { DesktopFrame, useDetailsBeside } from '../shell/DesktopFrame.js';
import { hostLabels, hostSystem } from '../kernel/host-display.js';
import { hostOsLabel } from '@orchardworks/agent-remote-protocol';
import { shownAssistantName } from '../kernel/window-title.js';

/** Window mode's inspector column (app.css), which its stage keeps beside it. */
const WINDOW_INSPECTOR_WIDTH = 320;

export function WorkbenchView({ scope }: { readonly scope: AppScope }) {
  const { remoteHosts, assistantNames, activated, activeAgentId, activeOpened, activeView, askView, attention, backgroundInert, baseUrl, commandItems, searchMessageText, compactLayout, connections, contextOpen, contextVisible, desktopContextVisible, focusManagedWindow, headerHidden, inspectorOpen, liveConnections, nativeTakeover, navigation, openExcerptSource, pageOpen, presentedPrimaryViewId, presentedViewId, previewClient, previewHost, promptMigrations, readingPositions, searchOpen, sessionDescriptions, sessionNotice, sessionViewOperations, setSearchOpen, setShortcutsOpen, sharedDrafts, sharedFeeds, sharedWindow, shellRef, shortcutsOpen, sidebar, state, supportingRailOpen, tracking, transport, userScoped, vscodeTunnelClient, windowMode, windowPageTitle, windowWorkspace, workbenchPanelRef , teamRoster , openSession , updateTaskRoster, sessionUseDialog } = scope;
  const t = useTranslate();
  useScreenPreload();
  useSurfaceIntent();
  const phone = usePhoneLayout();
  const closeShortcuts = useCallback(() => setShortcutsOpen(false), [setShortcutsOpen]);
  const pageShown = !!navigation.page;
  const incidentReporting = useMemo<IncidentReporting>(() => ({ hosts: remoteHosts, service: scope.hostClient }), [remoteHosts, scope.hostClient]);
  const uninstallations = useMemo<HostUninstallations>(() => ({
    uninstalledAt: hostId => { const host = remoteHosts.find(candidate => candidate.id === hostId); return host && hostCondition(host).state === 'uninstalled' ? host.uninstalledAt : undefined; },
    openComputers: () => navigation.open({ destination: 'settings', group: 'computers' }, 'push'),
    hostPlace: hostId => { const host = remoteHosts.find(candidate => candidate.id === hostId); return host ? { label: hostLabels(remoteHosts).get(host.id) ?? host.name, ...(hostSystem(host) ? { system: hostOsLabel(hostSystem(host)!) } : {}), online: host.online, ...(host.providers ? { providers: Object.fromEntries(host.providers.map(provider => [provider.providerId, provider.displayName])) } : {}) } : undefined; },
    openComputer: hostId => navigation.open({ destination: 'settings', group: 'computers', computer: hostId }, 'push') }), [remoteHosts, navigation.open]);
  const detailsBeside = useDetailsBeside(phone);
  const tasks = teamRoster?.baseUrl === baseUrl ? teamRoster.tasks : undefined;
  const endedWork = useMemo(() => endedWorkSessions(tasks), [tasks]);
  // A team page is a card that bots rewrite as they work, so the roster is followed closely while one exists.
  useWatchTeamRoster(!!tasks?.some(team => team.inbox?.pages?.some(page => page.team)));
  const taskClient = useMemo(() => new RemoteTeamClient(baseUrl, workspaceFetch), [baseUrl]);
  const presenceClient = useMemo(() => new PresenceClient(baseUrl, workspaceFetch), [baseUrl]);
  const botThreadClient = useMemo(() => new BotThreadClient(baseUrl, workspaceFetch), [baseUrl]);
  const moveClient = useMemo(() => new MoveClient(baseUrl, workspaceFetch), [baseUrl]);
  const chainClient = useMemo(() => new RemoteChainClient(baseUrl, workspaceFetch), [baseUrl]);
  const tasksDirectory = useMemo(() => taskDirectory(tasks, worker => {
      // In Chats a sub-session opens as a work session of its bot, nested under it, and is never saved as a bot of its own.
      if (!windowMode && worker.owner) {
        const opened = openWorkSession(windowWorkspace.groups, worker.owner, worker);
        navigation.select(opened.place);
        if (opened.save) void windowWorkspace.operateGroup(opened.save.groupId, opened.save.operation).catch(() => undefined);
        return;
      }
      void openSession(worker, undefined, undefined, false, undefined, undefined, undefined, undefined, compactLayout ? 'primary' : undefined);
    },
    async (taskId, action) => { const team = await taskClient.action({ teamId: taskId, action }); updateTaskRoster(baseUrl, [...(tasks ?? []).filter(item => item.id !== team.id), team]); }, windowWorkspace.groups,
    async (botId, chief) => { await chainClient.act({ action: 'set_chief', botId, chief }); },
    async (source, bot, text) => { const team = await taskClient.ask({ operationId: crypto.randomUUID(), source, bot: bot.botId, text }); updateTaskRoster(baseUrl, [...(tasks ?? []).filter(item => item.id !== team.id), team]); },
    async (botId, edit) => {
      try { return await chainClient.writeBoard(botId, edit); }
      finally {
        // Refresh after a conflict too. A failed refresh must not hide a refusal or make a committed edit look unsaved.
        await taskClient.list().then(teams => updateTaskRoster(baseUrl, teams.filter(team => !!team.task || !!team.inbox || !!team.ask))).catch(() => undefined);
      }
    },
    (card, agentId) => sendPersonInput(transport, agentId, bringBackText(card, t)),
    async (botId, primary) => { await chainClient.act({ action: 'set_primary', botId, primary }); }),
    [tasks, openSession, windowMode, navigation.select, compactLayout, taskClient, chainClient, updateTaskRoster, baseUrl, windowWorkspace.groups, transport, t]);
  // The routines of the bots come with the roster; the account's side (time zone, pause, budget) is read when a bot's details are open.
  const routineDirectory = useMemo(() => ({ ...tasksDirectory,
    routinesOf: (botId: string) => tasks?.find(team => team.inbox?.botId === botId && team.status === 'active')?.inbox?.routines ?? (tasks?.some(team => team.inbox?.botId === botId) ? [] : undefined),
    reviewOf: (botId: string) => tasks?.find(team => team.inbox?.botId === botId && team.status === 'active')?.inbox?.reviewLog ?? [],
    missionsOf: (botId: string) => tasks?.find(team => team.inbox?.botId === botId && team.status === 'active')?.inbox?.missions ?? [],
    undoReview: async (botId: string, entry: number) => {
      const result = await chainClient.act({ action: 'review_undo', botId, entry }) as { undone?: boolean };
      updateTaskRoster(baseUrl, (await taskClient.list()).filter(team => !!team.task || !!team.inbox || !!team.ask));
      return result.undone === true;
    },
    botThreads: botThreadClient,
    presenceLog: { read: (botId: string) => presenceClient.read(botId), act: (botId: string, action: Parameters<PresenceClient['act']>[1]) => presenceClient.act(botId, action) },
    moveBot: { status: (botId: string) => moveClient.status(botId), start: (botId: string, target: Parameters<MoveClient['start']>[1]) => moveClient.start(botId, target), check: (botId: string, target: Parameters<MoveClient['check']>[1]) => moveClient.check(botId, target),
      hosts: () => remoteHosts.filter(host => host.access !== 'shared' && host.teamManagement).map(host => ({ id: host.id, name: host.name, online: host.online, providers: (host.providers ?? []).map(provider => ({ providerId: provider.providerId, displayName: provider.displayName })) })) },
    unattendedOf: () => chainClient.list().then(view => view.unattended),
    setUnattended: async (patch: Parameters<NonNullable<TaskDirectory['setUnattended']>>[0]) => { await chainClient.act({ action: 'set_unattended', patch }); },
    routineAct: async (action: Parameters<NonNullable<TaskDirectory['routineAct']>>[0]) => {
      const result = await chainClient.act(action);
      updateTaskRoster(baseUrl, (await taskClient.list()).filter(team => !!team.task || !!team.inbox || !!team.ask));
      return result;
    },
    hookUrl: (token: string) => hookUrlOf(baseUrl, token) }), [tasksDirectory, tasks, chainClient, presenceClient, botThreadClient, moveClient, remoteHosts, taskClient, updateTaskRoster, baseUrl]);
  // Where the person is: a lazy surface's waiting or failure card closes with its surface when they switch chats or places.
  const surfacePlace = JSON.stringify([navigation.mode, navigation.destination, navigation.place, activeOpened?.hostId, activeOpened?.providerId, activeOpened?.nativeSessionId]);
  return <SurfacePlaceContext.Provider value={surfacePlace}><IncidentReportContext.Provider value={incidentReporting}><EndedWorkSessionsContext.Provider value={endedWork}><HostUninstallationsContext.Provider value={uninstallations}><TaskDirectoryContext.Provider value={routineDirectory}><AssistantNamesContext.Provider value={assistantNames}><BotWorkbenchProvider scope={scope}><SharedFeedsContext.Provider value={sharedFeeds}><SharedDraftsContext.Provider value={sharedDrafts}><LiveConnectionsContext.Provider value={liveConnections.stable}><SessionDescriptionsContext.Provider value={sessionDescriptions}><SessionExcerptNavigation.Provider value={openExcerptSource}><SessionViewOperationsContext.Provider value={sessionViewOperations}><AskViewScope.Provider value={askView.execute}><WindowSessionBridgeContext.Provider value={windowWorkspace.sessionBridge}><WindowLayoutContext.Provider value={windowWorkspace.authority}><SessionDockProvider key={baseUrl} storageScope={baseUrl} enabled={windowMode && !compactLayout && activeView === 'workbench'}><TrackViewScope.Provider value={userScoped ? attention.executeTrack : undefined}><ConversationConnectionScope.Provider value={connections}><VscodeTunnelScope service={vscodeTunnelClient} host={previewHost} polling={windowMode && (compactLayout ? contextOpen : desktopContextVisible || pageOpen)}><PreviewScope client={previewClient} host={previewHost} polling={windowMode && (compactLayout ? contextOpen : desktopContextVisible || pageOpen)}><RecoveryScope.Provider value={readingPositions}><SessionConversationSurfaces scope={baseUrl} transport={transport} mode={navigation.mode}>{/* The frame sizes the rail and Bot mode's panels, leaving Window mode's own sidebar and inspector the room they take; the window's
     title names the assistant on screen, or Window mode's own title. */}
  <DesktopFrame surface={pageShown ? 'page' : windowMode ? 'window' : 'bot'} phone={phone}
    windowBeside={compactLayout ? 0 : (desktopContextVisible ? sidebar.width : 0) + (inspectorOpen ? WINDOW_INSPECTOR_WIDTH : 0)}
    title={windowMode ? windowPageTitle : shownAssistantName(navigation.place, !phone || !navigation.rosterVisible, assistantNames)}><NavigationChrome scope={scope} /><ToastActivity.Provider value={windowMode}><main hidden={!windowMode || pageShown} {...(!windowMode || pageShown ? { inert: '' } : {})} data-workbench-mode="window" ref={shellRef} onPointerDownCapture={focusManagedWindow} onFocusCapture={focusManagedWindow} style={sidebar.style} className={`lab-shell lab-window-mode${headerHidden ? ' lab-header-hidden' : ''}${!compactLayout && !desktopContextVisible ? ' lab-context-hidden' : ''}${state?.agent ? ' lab-has-agent' : ''}${supportingRailOpen ? ' lab-supporting-open' : ''}${inspectorOpen ? ' lab-inspector-open' : ''}`}>
    <WindowRecovery scope={scope} />
    {activated ? tracking.observers : null}
    {!windowWorkspace.unavailable ? <>
    <WindowMenus scope={scope} />
    <AskWorkspaces scope={scope} />
    <WindowPresentationContext.Provider value={presentedViewId}>
    <MobileNavigation scope={scope} />
    <GlobalViewOptions scope={scope} />
    <AppBar scope={scope} />
    <ContextRail scope={scope} />
    <ShortcutSlots scope={scope} />
    {!compactLayout && contextVisible ? <SidebarResize width={sidebar.width} maximum={sidebar.maximum} onChange={sidebar.setWidth} /> : null}
    <PreviewWorkspace resourceScope={JSON.stringify([activeOpened?.hostId, activeAgentId])} className="lab-main-stage" {...backgroundInert}>
      <SessionsPage scope={scope} />
      <section
        ref={workbenchPanelRef}
        className={sharedWindow ? 'lab-window-workbench' : (sessionNotice && !nativeTakeover && !(compactLayout && contextOpen)) || promptMigrations.notice ? 'lab-workbench-with-notice' : undefined}
        id="lab-workbench"
        data-testid="workbench"
        data-window-pending={!sharedWindow && windowMode && !!windowWorkspace.client && !windowWorkspace.unavailable || undefined}
        data-window-provisional={windowWorkspace.provisional || undefined}
        aria-busy={windowWorkspace.provisional || undefined}
        role="tabpanel"
        aria-labelledby="lab-workbench-tab"
        tabIndex={-1}
        hidden={activeView !== 'workbench' || pageOpen}
      >
        <WindowToolbarRow scope={scope} />
        <SessionWindows scope={scope} />
        <EmptyWindow scope={scope} />
        {/* While the address names a Window that is still opening, the ordinary workspace waits rather than saying it is empty. */}
        <div className="lab-ordinary-workspace" hidden={!!sharedWindow && (!sharedWindow.views.length || compactLayout && !presentedPrimaryViewId)
          || !sharedWindow && windowMode && !windowWorkspace.unavailable && typeof location !== 'undefined' && new URLSearchParams(location.search).has('window')}>
        <WorkspaceNotices scope={scope} />
        <SessionDocks scope={scope} />
      </div>
      </section>
      <TraceSection scope={scope} />
    </PreviewWorkspace>
    <SessionDialogs scope={scope} />
    <InspectorRail scope={scope} />
    </WindowPresentationContext.Provider>
    </> : null}
    <WindowSheets scope={scope} />
  </main></ToastActivity.Provider>
    <BotModeSurfaces scope={scope} detailsBeside={detailsBeside} />
    {userScoped ? <PushOffNotice {...(attention.notifications.push ? { push: attention.notifications.push } : {})} enabled={attention.notifications.enabled} permission={attention.notifications.permission} /> : null}
    <PageSurface scope={scope} />
    </DesktopFrame>
    {/* Mounted only while open (it closes its modal as it unmounts, returning focus), so a closed palette adds no dialog to the page. */}
    {searchOpen ? <LazyCommandPalette open items={commandItems()} searchMessages={searchMessageText} onClose={() => setSearchOpen(false)} /> : null}
    {shortcutsOpen ? <LazyShortcutsSheet windowMode={windowMode} onClose={closeShortcuts} /> : null}
    {sessionUseDialog}
  </SessionConversationSurfaces></RecoveryScope.Provider></PreviewScope></VscodeTunnelScope></ConversationConnectionScope.Provider></TrackViewScope.Provider></SessionDockProvider></WindowLayoutContext.Provider></WindowSessionBridgeContext.Provider></AskViewScope.Provider></SessionViewOperationsContext.Provider></SessionExcerptNavigation.Provider></SessionDescriptionsContext.Provider></LiveConnectionsContext.Provider></SharedDraftsContext.Provider></SharedFeedsContext.Provider></BotWorkbenchProvider></AssistantNamesContext.Provider></TaskDirectoryContext.Provider></HostUninstallationsContext.Provider></EndedWorkSessionsContext.Provider></IncidentReportContext.Provider></SurfacePlaceContext.Provider>;
}

function PreviewScope({ client, host, polling, children }: { readonly client: HttpPreviewClient; readonly host?: RemoteHost; readonly polling: boolean; readonly children: ReactNode }) {
  const enabled = !!host && host.access !== 'shared';
  return <PreviewProvider client={client} hostId={host?.id ?? ''} enabled={enabled} canManage={enabled} polling={polling}>{children}</PreviewProvider>;
}
