// The conversation surface both views draw: the frame that composes a session's heading, timeline, composer, command
// details and the assistant's details, from the session's state and the actions its operations allow.
import { useCallback, useContext, useEffect, useId, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { conversationSync, createSyncMeter, type SyncObservation, remoteSessionState, sessionActivityLabel, sessionNotice, sessionNoticeWords, type SessionFacts, type ShownSession } from '@orchardworks/agent-client';
import { sessionStateWithBackground, type AgentCommand, type BotFact } from '@orchardworks/agent-remote-protocol';
import { LazyAgentCommandDetails, LocaleContext, OpeningReplyContext, PreviewDock, ProcessModeContext, SessionAttributions, TimelineLettersVisible, useTranslate } from '@orchardworks/agent-client-web/react';
import { SessionViewFrame } from './SessionViewFrame.js';
import { SessionViewOptions } from './SessionViewOptions.js';
import { SessionHeadingActionsPresentationContext } from './SessionHeadingActions.js';
import { AssistantDetailsHostContext, type AssistantDetailsHost } from './assistant/details-host.js';
import { usePhoneLayout } from '../kernel/usePhoneLayout.js';
import { useBrowserOnline } from '../kernel/useBrowserOnline.js';
import { useSyncSlowReport } from '../kernel/incident-report.js';
import { useLettersVisible, useProcessMode } from './useProcessMode.js';
import { ConversationComposer } from './ConversationComposer.js';
import { ConversationDetails } from './ConversationDetails.js';
import { ConversationHeading, TileDetailsPanel, type TileDetails } from './ConversationHeading.js';
import { ConversationTimeline } from './ConversationTimeline.js';
import { sessionActions } from './session-actions.js';
import { useActionFeedback } from './useActionFeedback.js';
import type { SessionWorkbenchProps } from './session-workbench-props.js';
import { deviceSyncTrace } from '../kernel/device-sync-trace.js';
import { SharedFeedsContext, useSharedFeed } from '../kernel/shared-feeds.js';
import { sessionActivity } from '../kernel/session-activity-status.js';

export type { LabWorkbenchActions, SessionWorkbenchProps } from './session-workbench-props.js';

const noAuthenticationError = () => false;

export function SessionWorkbench({ assistant, details, conversationTitle: _conversationTitle, nativeSession, sessionDescription, onNavigateAttribution, processAssistant, sessionState: suppliedSessionState, handoff, workspaceLink, readingPositions: suppliedReadingPositions, draftScope, imageDraftBinding, imageRecipient, isAuthenticationError = noAuthenticationError, authenticationNotice, renderSessionSettingError, renderCommandError, readOnlyHint, endedNote, readOnly: recordingReadOnly = false, draftOnly = false, opening = false, openFailed = false, mutationBlocked = false, pendingFirstInputContext, onPendingInputChange, onInspectEntry, revealEntry, state, sessionStatus: connectionStatus, attachingAgentId, actions: suppliedActions, visible = true, questionDrafts, onQuestionDraftChange, messageDraft, draftSessionKey, onMessageDraftChange, onOpenChildSession, childrenFor, resolveSessionLink, conversationPath, headingStart, headingMode = 'inline', sessionManager, headingContext, composerContext, composerNotice, composerStatus, nativeTakeover, consoleCommands, onExecuteConsoleCommand, entrySelection, timelineStart, timelineEnd, sendLater, loadingNotice, offlineNotice, host, mentions, hostId }: SessionWorkbenchProps) {
  const displayScope = draftSessionKey ?? state?.agent?.runtimeInfo.sessionId ?? attachingAgentId;
  const providedHost = useContext(AssistantDetailsHostContext);
  const assistantChrome = headingMode === 'assistant', tileChrome = headingMode === 'tile';
  // A tile opens its assistant's details over the window, or as a sheet on a phone.
  const phone = usePhoneLayout();
  const [tileDetailsOpen, setTileDetailsOpen] = useState(false);
  const [tileDetailsSlot, setTileDetailsSlot] = useState<HTMLElement | null>(null);
  const tileDetailsId = useId();
  const tileDetails: TileDetails = { open: tileDetailsOpen, id: tileDetailsId, setOpen: setTileDetailsOpen };
  const detailsHost: AssistantDetailsHost | undefined = providedHost ?? (tileChrome ? { surface: phone ? 'sheet' : 'panel', slot: tileDetailsSlot, open: tileDetailsOpen,
    setOpen: setTileDetailsOpen } : undefined);
  const process = useProcessMode(processAssistant);
  // A bot's conversation shows its exchanges with other bots as marker lines: the timeline is told which bot it is.
  const assistantBotId = processAssistant?.details?.botId;
  const timelineAssistant = useMemo(() => assistant && assistantBotId ? { ...assistant, botId: assistantBotId } : assistant, [assistant, assistantBotId]);
  const mission = processAssistant ? { text: processAssistant.details?.mission ?? '', ...(processAssistant.details?.guidance ? { guidance: processAssistant.details.guidance } : {}), save: (text: string) => {
    const { mission: _previous, ...rest } = processAssistant.details ?? {};
    processAssistant.update(text ? { ...rest, mission: text } : rest);
  } } : undefined;
  const personality = processAssistant ? { text: processAssistant.details?.personality ?? '', save: (text: string) => {
    const { personality: _previous, ...rest } = processAssistant.details ?? {};
    processAssistant.update(text ? { ...rest, personality: text } : rest);
  } } : undefined;
  const memory = processAssistant ? { facts: processAssistant.details?.memory ?? [], save: (facts: readonly BotFact[]) => {
    const { memory: _previous, ...rest } = processAssistant.details ?? {};
    processAssistant.update(facts.length ? { ...rest, memory: [...facts] } : rest);
  } } : undefined;
  const [lettersVisible] = useLettersVisible();
  const session = suppliedSessionState ?? remoteSessionState(state, connectionStatus);
  const sessionStatus = session.connection;
  const controlReadOnly = !!nativeTakeover || (!draftOnly && session.readOnly);
  const readOnly = recordingReadOnly || controlReadOnly || !!endedNote;
  // The composer presents failures of its own setting and command controls where they happen.
  const { actions: suppliedFeedbackActions, reauthenticate } = useActionFeedback(suppliedActions, state?.agent?.id, isAuthenticationError,
    renderCommandError ? ['composer.action.setting', 'composer.action.command'] : ['composer.action.setting']);
  const t = useTranslate();
  const offlineHost = host?.online === false ? host.name ?? t('client.notice.theHost') : undefined;
  const actions = sessionActions({ draftOnly, readOnly, mutationBlocked, session, ...(offlineHost !== undefined ? { offlineHost } : {}) }, suppliedFeedbackActions);
  const localPositions = useMemo(() => new Map(), []);
  const readingPositions = suppliedReadingPositions ?? localPositions;
  const [timelineToolsTarget, setTimelineToolsTarget] = useState<HTMLDivElement | null>(null);
  const [headingSearchTarget, setHeadingSearchTarget] = useState<HTMLSpanElement | null>(null);
  const [inspected, setInspected] = useState<{ agentId: string; command: AgentCommand }>();
  const selectedCommand = inspected?.agentId === state?.agent?.id ? inspected?.command : undefined;
  const hasReplica = state !== undefined;
  const nativeFailure = state?.agent?.runtimeInfo.failure;
  const failureInTimeline = !!nativeFailure?.turnId && state?.timeline.entries.some(entry =>
    entry.turnId === nativeFailure.turnId && entry.item.type === 'error' && entry.item.message === nativeFailure.message);
  const runtimeMutationDisabled = mutationBlocked || !session.operations.interaction_response.allowed;
  // A message quoted from the timeline's menu goes into this conversation's composer, when the composer takes text.
  const [quote, setQuote] = useState<{ id: number; text: string }>();
  const quoteMessage = useCallback((text: string) => setQuote(previous => ({ id: (previous?.id ?? 0) + 1, text })), []);
  // Each message the person sends from the composer: the timeline shows it at the latest.
  const [ownSends, setOwnSends] = useState(0);
  const countOwnSend = useCallback(() => setOwnSends(count => count + 1), []);
  // Rows kept from an earlier read stay on screen at once; while the Relay has not confirmed them the header says so and their requests wait.
  const online = useBrowserOnline();
  const sync = conversationSync(state, { online, ...(host ? { hostOnline: host.online } : {}) });
  // How long "Syncing…" lasts is measured per open; one of 3 s or more is reported with the time spent in each stage, so the next slow case explains itself.
  const syncMeter = useMemo(() => createSyncMeter(), [state?.agent?.id]);
  const reportSlowSync = useSyncSlowReport(hostId, state?.agent?.id ?? attachingAgentId);
  // The same episodes, stage by stage, stay on this device for Trace and the Replica Inspector.
  const traceAgentId = state?.agent?.id ?? attachingAgentId;
  const syncStage = sync === 'host_offline' ? 'host' : opening || (attachingAgentId !== undefined && !state?.agent) ? 'attach' : connectionStatus === 'ready' || connectionStatus === 'catching_up' ? 'first_page' : 'connection';
  const syncWaiting = sync === 'syncing' || sync === 'host_offline';
  useEffect(() => {
    const look = () => {
      const observation: SyncObservation = { syncing: syncWaiting, stage: syncStage }, now = Date.now();
      if (traceAgentId) deviceSyncTrace.observe(traceAgentId, observation, now);
      const slow = syncMeter.observe(observation, now); if (slow) reportSlowSync(slow);
    };
    look();
    if (!syncWaiting) return undefined;
    const timer = setInterval(look, 1000);
    return () => clearInterval(timer);
  }, [syncMeter, syncWaiting, syncStage, reportSlowSync, traceAgentId]);
  const reportSync = providedHost?.reportSync;
  useEffect(() => {
    reportSync?.(sync);
    return () => reportSync?.(undefined);
  }, [reportSync, sync]);
  const quotable = !readOnly && !mutationBlocked && !nativeTakeover && (hasReplica || draftOnly);
  // The one business notice of the session (target T5), said once: above the timeline for a refused, failed or unavailable
  // session, in the composer's context for an offline Host or a usage limit, and by the composer's control notice for a read-only lease.
  const facts: SessionFacts = { session, host, replica: state, now: Date.now() };
  const locale = useContext(LocaleContext);
  const notice = sessionNotice(facts);
  // The "writing" line and Stop read the activity the header's presence reads (conversation-column V27); without shared states the replica speaks alone.
  const slash = nativeSession?.indexOf('/') ?? -1;
  const sessionRef = hostId && nativeSession && slash > 0 ? { hostId, providerId: nativeSession.slice(0, slash), nativeSessionId: nativeSession.slice(slash + 1) } : undefined;
  const shownActivity = useSharedFeed(shared => sessionRef && shared.states ? sessionActivity(sessionRef, undefined, shared.states) : undefined);
  // The conversation on screen is its session's state on this page while it is live, and showing it has its Host open the runtime, so its presence
  // reads as waking, not dormant, until the Host says it is resident (bot-presence P20).
  const feeds = useContext(SharedFeedsContext), statesShared = useSharedFeed(shared => shared.states !== undefined);
  const shownKey = visible && sessionRef ? JSON.stringify([sessionRef.hostId, sessionRef.providerId, sessionRef.nativeSessionId]) : undefined;
  const [shown, setShown] = useState<ShownSession>();
  useEffect(() => {
    if (!shownKey || !statesShared) return undefined;
    const [shownHost, providerId, nativeSessionId] = JSON.parse(shownKey) as [string, string, string];
    const opened = feeds?.get().states?.open?.({ hostId: shownHost, providerId, nativeSessionId });
    setShown(opened);
    return () => { opened?.end(); setShown(undefined); };
  }, [feeds, shownKey, statesShared]);
  // A turn that ended while its CLI's background work runs reads as that, never idle, from the line's own source (conversation-column V28).
  const liveActivity = session.connection === 'ready' && state?.agent ? sessionStateWithBackground(state.agent.status, state.agent.runtimeInfo.backgroundTasks, state.agent.runtimeInfo.childSessions) : undefined;
  useEffect(() => { shown?.live(liveActivity); }, [shown, liveActivity]);
  const activity = !sync && session.activity === 'idle' && liveActivity === 'background' ? liveActivity : session.activity;
  const activityLabel = activity === 'background' ? t('state.background') : sessionActivityLabel(facts, false, t) ?? '';
  const timelineNotice = notice && (notice.kind === 'unavailable' || notice.kind === 'agent_unavailable' || notice.kind === 'failed' && !failureInTimeline) ? notice : undefined;
  const hasTarget = (draftSessionKey ?? attachingAgentId) !== undefined;
  const hostNotice = (notice?.kind === 'host_offline' || notice?.kind === 'host_reconnecting') && !(state === undefined && loadingNotice) || notice?.kind === 'usage_limited'
    ? notice.kind === 'host_offline' && offlineNotice || sessionNoticeWords(notice, t, locale) : undefined;
  const viewOptions = <SessionViewOptions key={displayScope} process={process} />;
  const layoutClass = [selectedCommand ? 'lab-command-details-open' : '', headingMode !== 'inline' ? 'lab-workbench-toolbar-heading' : ''].filter(Boolean).join(' ');
  return <ProcessModeContext.Provider value={process.mode}><TimelineLettersVisible.Provider value={lettersVisible}>
    <SessionAttributions description={sessionDescription} onNavigate={onNavigateAttribution}>{({ toggle, details: attributionDetails }) => <SessionViewFrame className={layoutClass} nativeSession={nativeSession}>
    <ConversationHeading mode={headingMode} assistant={assistant} conversationPath={conversationPath} sessionManager={sessionManager} headingStart={headingStart} workspaceLink={workspaceLink}
      viewOptions={viewOptions} headingContext={headingContext} attributionToggle={toggle} attributionDetails={attributionDetails} activity={activity} activityLabel={activityLabel}
      host={host} notice={notice} goal={state?.agent?.runtimeInfo.goal} titled={hasReplica || hasTarget} displayScope={displayScope} tileDetails={tileDetails} searchSlotRef={setHeadingSearchTarget} />
    <PreviewDock sessionId={state?.agent?.id ?? attachingAgentId} />
    <OpeningReplyContext.Provider value={detailsHost?.latestReply}><ConversationTimeline hostId={hostId} toolsTargetRef={setTimelineToolsTarget} toolsCollapsible={headingMode === 'toolbar'} toolsScope={displayScope}
      searchTriggerTarget={headingMode === 'inline' || tileChrome ? headingSearchTarget : assistantChrome ? detailsHost?.tools ?? null : undefined} nativeTakeover={!!nativeTakeover} readOnly={readOnly} state={state} sessionStatus={sessionStatus} attachingAgentId={attachingAgentId}
      visible={visible} readingPositions={readingPositions} actions={actions} revealEntry={revealEntry}
      notice={timelineNotice} hasTarget={hasTarget} runtimeMutationDisabled={runtimeMutationDisabled} syncing={sync !== undefined}
      onInspectEntry={onInspectEntry} onOpenChildSession={onOpenChildSession} childrenFor={childrenFor} resolveSessionLink={resolveSessionLink}
      questionDrafts={questionDrafts} onQuestionDraftChange={onQuestionDraftChange} entrySelection={entrySelection} timelineStart={timelineStart} timelineEnd={timelineEnd} loadingNotice={loadingNotice} assistant={timelineAssistant}
      onQuote={quotable ? quoteMessage : undefined} ownSends={ownSends} {...(shownActivity ? { activity: shownActivity } : {})} /></OpeningReplyContext.Provider>
    {headingMode === 'toolbar' && timelineToolsTarget ? createPortal(<SessionHeadingActionsPresentationContext.Provider value="inline">{workspaceLink}{sessionManager}{viewOptions}{toggle}</SessionHeadingActionsPresentationContext.Provider>, timelineToolsTarget) : null}
    <ConversationComposer composerStatus={composerStatus} composerContext={composerContext} composerNotice={composerNotice} authenticationNotice={authenticationNotice} reauthenticate={reauthenticate}
      hostNotice={hostNotice} {...(notice?.kind === 'host_uninstalled' ? { uninstalledNotice: notice } : {})} nativeTakeover={nativeTakeover} host={host} opening={opening} openFailed={openFailed} onPendingInputChange={onPendingInputChange}
      pendingFirstInputContext={pendingFirstInputContext} consoleCommands={consoleCommands} onExecuteConsoleCommand={onExecuteConsoleCommand} draftSessionKey={draftSessionKey}
      draftScope={draftScope} imageDraftBinding={imageDraftBinding} imageRecipient={imageRecipient} messageDraft={messageDraft} onMessageDraftChange={onMessageDraftChange}
      sendLater={sendLater} readOnlyHint={readOnlyHint} {...(endedNote ? { endedNote } : {})} renderSessionSettingError={renderSessionSettingError} renderCommandError={renderCommandError} handoff={handoff} state={state} session={session}
      sessionStatus={sessionStatus} {...(shownActivity ? { activity: shownActivity } : {})} syncing={sync !== undefined} visible={visible} draftOnly={draftOnly} hasTarget={hasTarget} readOnly={readOnly} controlReadOnly={controlReadOnly} recordingReadOnly={recordingReadOnly}
      mutationBlocked={mutationBlocked} chromeless={assistantChrome || tileChrome} recipient={assistant?.name} actions={actions} feedbackActions={suppliedFeedbackActions}
      takeControl={suppliedActions.takeControl} mentions={mentions} onInspectCommand={command => { if (state?.agent) setInspected({ agentId: state.agent.id, command }); }} onOwnSend={countOwnSend} quote={quote} />
    {selectedCommand && state ? <LazyAgentCommandDetails key={`${state.agent?.id}:${selectedCommand.id}`} command={selectedCommand} resources={state.resources}
      onRequestResource={actions.requestResource} onResolveResource={actions.resolveResource}
      resourceScopeKey={JSON.stringify([state.agent?.id, selectedCommand.id])}
      onClose={() => setInspected(undefined)} /> : null}
    {tileChrome && !phone ? <TileDetailsPanel tileDetails={tileDetails} slotRef={setTileDetailsSlot} /> : null}
    <ConversationDetails host={detailsHost} visible={visible} state={state} details={details} assistant={assistant} displayScope={displayScope} process={process} {...(mission ? { mission } : {})} {...(personality ? { personality } : {})} {...(memory ? { memory } : {})} {...(processAssistant?.details?.botId ? { botId: processAssistant.details.botId } : {})} session={session}
      sessionStatus={sessionStatus} readOnly={readOnly} mutationBlocked={mutationBlocked} draftOnly={draftOnly} actions={actions} renderSessionSettingError={renderSessionSettingError}
      childrenFor={childrenFor} onOpenChildSession={onOpenChildSession} workspaceLink={workspaceLink} {...(nativeSession ? { nativeSession } : {})} />
  </SessionViewFrame>}</SessionAttributions></TimelineLettersVisible.Provider></ProcessModeContext.Provider>;
}
