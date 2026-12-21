// The assistant's details for a conversation: what its place and its presentation know, with this conversation's process
// mode, settings and files. They open in the host's panel, as a sheet on a phone, or in a tile's own panel.
import { useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { UnattendedView } from '@orchardworks/agent-remote-protocol';
import { createPortal } from 'react-dom';
import { presenceView } from '../kernel/bot-presence-view.js';
import { sessionActivity } from '../kernel/session-activity-status.js';
import { useSharedStates } from '../kernel/shared-feeds.js';
import { HostUninstallationsContext } from '../kernel/host-uninstallations.js';
import type { StatusLogChoice } from './assistant/StatusLog.js';
import type { MoveChoice } from './assistant/MoveDialog.js';
import { noPricedWords, delegatedWork, sessionFiles, timelineEntryKey, type AgentReplicaState, type RemoteSessionState, type RemoteSessionStatus } from '@orchardworks/agent-client';
import { FilePreviewContext, lazySurface, useTaskDirectory, useTranslate, type AgentChildSessionView } from '@orchardworks/agent-client-web/react';
import type { AssistantRef } from './assistant/AssistantDetails.js';
import { LazySubagentDetails } from './assistant/lazy-subagent-details.js';
import { subagentState } from '../kernel/bot-roster.js';
import { ModelSettings } from './assistant/ModelSettings.js';
import { PlanningControl } from './PlanningControl.js';
import type { AssistantDetailsHost } from './assistant/details-host.js';
import type { useProcessMode } from './useProcessMode.js';
import type { MissionChoice, PersonalityChoice } from './assistant/MissionEditor.js';
import type { MemoryChoice } from './assistant/MemoryList.js';
import type { BoardChoice } from './assistant/board-model.js';
import type { RoutinesChoice } from './assistant/RoutinesList.js';
import type { ReviewChoice } from './assistant/ReviewCard.js';
import { useWatchTeamRoster } from '../kernel/useTeamRoster.js';
import type { LabWorkbenchActions, SessionWorkbenchProps } from './session-workbench-props.js';

/** The details' code stays out of the App chunk; a conversation that can show them loads it once it is on screen, before a click. */
const assistantDetails = lazySurface(() => import('./assistant/AssistantDetails.js'), module => module.AssistantDetails,
  { frame: props => props.surface === 'sheet' ? 'overlay' : 'inline' });
const AssistantDetails = assistantDetails.Later;

export function ConversationDetails({ host, visible, state, details, assistant, displayScope, process, mission, personality, memory, botId, session, sessionStatus, readOnly, mutationBlocked, draftOnly, actions,
  renderSessionSettingError, childrenFor, onOpenChildSession, workspaceLink, nativeSession }: {
  host: AssistantDetailsHost | undefined; visible: boolean; state?: AgentReplicaState; details?: SessionWorkbenchProps['details']; assistant: SessionWorkbenchProps['assistant'];
  displayScope?: string; process: ReturnType<typeof useProcessMode>; mission?: MissionChoice; personality?: PersonalityChoice; memory?: MemoryChoice; /** The bot's record, when this conversation is a bot's. */ botId?: string; session: RemoteSessionState; sessionStatus: RemoteSessionStatus;
  readOnly: boolean; mutationBlocked: boolean; draftOnly: boolean; actions: LabWorkbenchActions; renderSessionSettingError?(error: unknown): ReactNode;
  childrenFor?(nativeSessionId: string): readonly AgentChildSessionView[]; onOpenChildSession?(child: AgentChildSessionView): void | Promise<void>; workspaceLink?: ReactNode;
  /** The session on screen, `<providerId>/<nativeSessionId>`. */
  nativeSession?: string;
}) {
  const t = useTranslate();
  useEffect(() => { if (host) void assistantDetails.preload().catch(() => undefined); }, [!!host]);
  const filePreview = useContext(FilePreviewContext);
  const directory = useTaskDirectory();
  const [providerId, ...rest] = nativeSession?.split('/') ?? [];
  const detailsShown = !!host?.open && visible && (host.surface === 'sheet' || !!host.slot);
  const tasks = detailsShown && directory && providerId && rest.length ? directory.owned({ providerId, nativeSessionId: rest.join('/') }) : [];
  const boardOf = detailsShown && botId ? directory?.boardOf?.(botId) : undefined;
  const board: BoardChoice | undefined = boardOf && directory && (boardOf.items.length || boardOf.plan || directory.writeBoard) && botId ? {
    board: boardOf, name: id => directory.botName?.(id) ?? id, choices: directory.assignees?.(botId) ?? [],
    previous: directory.previousBoards?.(botId),
    staffBoard: id => directory.boardOf?.(id), canOpen: id => directory.canOpenBot?.(id) ?? false, open: id => directory.openBot?.(id),
    ...(directory.writeBoard ? { save: edit => directory.writeBoard!(botId, edit) } : {}) } : undefined;
  const routinesOf = detailsShown && botId ? directory?.routinesOf?.(botId) : undefined;
  const [account, reloadAccount] = useAccountUnattended(routinesOf ? directory?.unattendedOf : undefined);
  const botPaused = !!(botId && account?.settings.bots?.[botId]?.paused);
  const worker = account?.workerProvider ?? providerId;
  const modelSetting = worker === providerId ? state?.agent?.runtimeInfo.settings?.find(setting => setting.id === 'model' && setting.category === 'model') : undefined, ownModel = modelSetting?.options.find(option => option.value === modelSetting.value)?.label ?? modelSetting?.value ?? undefined;
  const models = modelSetting?.options.map(option => ({ value: option.value, label: option.label }))
    ?? (worker ? account?.backgroundModels?.[worker]?.models.map(({ value }) => ({ value, label: value })) : undefined);
  const hold = account?.settings.paused ? 'paused' : account?.absent ? 'absence' : botPaused ? 'bot_paused' : account?.tripped.some(item => item.scope === 'account' || item.scope === botId) ? 'budget' : undefined;
  const backgroundChoices = worker ? account?.backgroundModels?.[worker] : undefined;
  const backgroundWarning = botId && backgroundChoices && !account?.settings.bots?.[botId]?.model && backgroundChoices.resolved.source === 'fallback' && backgroundChoices.flag === 'no priced model'
    ? noPricedWords(backgroundChoices.label ?? worker!, ownModel, t) : undefined;
  const dayCap = botId ? account?.settings.bots?.[botId]?.budget?.perDay ?? account?.settings.budget?.perDay : undefined;
  const routines: RoutinesChoice | undefined = routinesOf && directory?.routineAct && botId ? { routines: routinesOf, zone: account?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone, ...(hold ? { hold } : {}), ...(dayCap !== undefined ? { dayCap } : {}), botPaused, ...(providerId ? { providerId } : {}), ...(models?.length ? { models } : {}),
    ...(backgroundWarning ? { backgroundWarning } : {}),
    ...(directory?.setUnattended ? { pauseBot: async (paused: boolean) => { await directory.setUnattended!({ bots: { [botId]: { paused } } }); reloadAccount(); } } : {}),
    ...(directory.hookUrl ? { hookUrl: directory.hookUrl } : {}),
    save: async spec => hookOf(await directory.routineAct!({ action: 'routine_set', botId, ...spec, ...(providerId === 'codex' && !spec.model ? { model: null } : {}) })),
    rotateHook: async name => hookOf(await directory.routineAct!({ action: 'routine_rotate_hook', botId, name })), pause: async (name, paused) => { await directory.routineAct!({ action: 'routine_pause', botId, name, paused }); },
    setWorkCap: async usd => { await directory.routineAct!({ action: 'routine_set', botId, name: 'work', schedule: { kind: 'quiet', minutes: 5 }, ...(usd !== undefined ? { maxUsdPerDay: usd } : {}) }); },
    remove: async name => { await directory.routineAct!({ action: 'routine_delete', botId, name }); }, test: async name => { await directory.routineAct!({ action: 'routine_test', botId, name }); } } : undefined;
  const reviewRoutine = routinesOf?.find(routine => routine.review);
  const review: ReviewChoice | undefined = routines && botId && directory?.routineAct && directory.setUnattended ? { bot: details?.name ?? assistant?.name ?? t('conversation.assistant'), ...(reviewRoutine ? { routine: reviewRoutine } : {}), entries: directory.reviewOf?.(botId) ?? [], ...(models?.length ? { models } : {}),
    ...(worker ? { background: { provider: backgroundChoices?.label ?? worker, ...(account?.settings.bots?.[botId]?.model ? { override: account.settings.bots[botId]!.model! } : {}),
      ...(backgroundChoices ? { choices: backgroundChoices } : {}), ...(ownModel ? { ownModel } : {}) } } : {}),
    setPaused: routines.pause.bind(null, 'review') as ReviewChoice['setPaused'],
    ...(reviewRoutine?.model ? { clearReviewModel: async () => {
      await directory.routineAct!({ action: 'routine_set', botId, name: 'review', schedule: reviewRoutine.schedule, paused: !!reviewRoutine.paused, model: null });
    } } : {}),
    setModel: async model => { await directory.setUnattended!({ bots: { [botId]: { model: model || null } } }); reloadAccount(); },
    undo: async index => directory.undoReview ? directory.undoReview(botId, index) : false } : undefined;
  useWatchTeamRoster(!!board);
  const workLog = detailsShown && botId && directory?.workLog ? directory.workLog(botId) : [];
  const answering = detailsShown && botId && directory?.answering ? directory.answering(botId) : [];
  const bots = detailsShown && botId && directory?.staff ? directory.staff(botId) : [];
  const chiefs = detailsShown && botId ? directory?.chief?.(botId) : undefined;
  const pages = detailsShown && botId ? directory?.pagesOf?.(botId) ?? [] : [];
  const primaryState = detailsShown && botId ? directory?.primary?.(botId) : undefined;
  // The files of a timeline that has not loaded are unknown, not none: the section waits rather than say nothing was changed.
  const files = useMemo(() => detailsShown && state?.timeline.initialized ? sessionFiles(state.timeline.entries) : undefined, [detailsShown, state?.timeline.initialized, state?.timeline.entries]);
  const reportedSession = state?.agent?.runtimeInfo.sessionId;
  const lastTurn = detailsShown ? Date.parse(state?.timeline.entries.at(-1)?.timestamp ?? '') || undefined : undefined;
  // The bot's presence, from the same rule and the same shared states as its row; its status log is read from the Relay while the details are open.
  const states = useSharedStates(), where = details?.where, { openComputers } = useContext(HostUninstallationsContext);
  const sessionRef = where?.hostId && providerId && rest.length ? { hostId: where.hostId, providerId, nativeSessionId: rest.join('/') } : undefined;
  const sharedHost = sessionRef ? states?.host(sessionRef.hostId) : undefined, hostOnline = sharedHost?.online ?? where?.online;
  const presence = detailsShown && sessionRef && where && hostOnline !== undefined ? presenceView({ activity: sessionActivity(sessionRef, undefined, states), asleep: false,
    host: { online: hostOnline, name: where.host, ...(sharedHost?.reconnecting ? { reconnecting: true as const } : {}), ...(where.uninstalledAt === undefined ? {} : { uninstalled: true as const, uninstalledAt: where.uninstalledAt }) },
    ...(states?.residency(sessionRef) ? { residency: states.residency(sessionRef)! } : {}), ...(where.providerAvailable === undefined ? {} : { provider: { name: where.provider, available: where.providerAvailable } }),
    delegated: delegatedWork(tasks, reportedSession ? childrenFor?.(reportedSession) ?? [] : []) }, t) : undefined;
  const presenceLog = useRef(directory?.presenceLog); presenceLog.current = directory?.presenceLog;
  const hostWords = where?.host, providerWords = where?.provider, hasLog = !!directory?.presenceLog;
  const mover = useRef(directory?.moveBot); mover.current = directory?.moveBot;
  const hasMover = !!directory?.moveBot;
  // The Relay's own reading of the bot, without this page's conversation or wake, which its record follows.
  const reportedResidency = sessionRef ? states?.residency(sessionRef) : undefined;
  const reported = detailsShown && sessionRef && states ? JSON.stringify([sessionActivity(sessionRef, undefined, states, { shown: false }), reportedResidency?.resident, reportedResidency?.openFailure]) : undefined;
  const statusLog = useMemo<StatusLogChoice | undefined>(() => hasLog && botId ? { read: () => presenceLog.current!.read(botId), act: action => presenceLog.current!.act(botId, action),
    names: { ...(hostWords ? { host: hostWords } : {}), ...(providerWords ? { provider: providerWords } : {}) },
    hostName: hostId => mover.current?.hosts().find(item => item.id === hostId)?.name ?? hostId,
    ...(openComputers ? { openIncident: () => openComputers() } : {}), ...(reported ? { reported } : {}) } : undefined, [hasLog, botId, hostWords, providerWords, openComputers, reported]);
  // Moving the bot to another computer: what it is doing now decides whether it may start; the Relay checks the rest.
  const presenceState = presence?.presence.state, assistantName = details?.name ?? assistant?.name;
  const move = useMemo<MoveChoice | undefined>(() => hasMover && botId && detailsShown ? { name: assistantName ?? botId,
    activity: presenceState === 'working' ? 'working' : presenceState === 'needs_you' ? 'needs_you' : 'idle', hosts: mover.current!.hosts(),
    status: () => mover.current!.status(botId), start: target => mover.current!.start(botId, target), check: target => mover.current!.check(botId, target) } : undefined, [hasMover, botId, detailsShown, assistantName, presenceState]);
  const assistantRef: AssistantRef | undefined = detailsShown ? {
    id: details?.id ?? displayScope ?? 'assistant', name: details?.name ?? assistant?.name ?? t('conversation.assistant'), ...details,
    ...(presence ? { presence } : {}), ...(statusLog ? { statusLog } : {}), ...(move ? { move } : {}),
    ...(host?.action ? { action: host.action } : {}), ...(host?.actions ? { actions: host.actions } : {}),
    ...(host?.where ? { where: host.where } : {}), ...(host?.uninstalled ? { uninstalled: host.uninstalled } : {}), ...(host?.setPicture ? { setPicture: host.setPicture } : {}),
    ...(host?.rename ? { rename: host.rename } : {}),
    ...(routines ? { routines } : {}), ...(review ? { review } : {}), process, ...(mission ? { mission: { ...mission, ...(botId && directory?.missionsOf ? { versions: directory.missionsOf(botId) } : {}) } } : {}), ...(personality ? { personality } : {}), ...(memory ? { memory } : {}),
    ...(chiefs && botId && directory?.setChief ? { chief: { ...chiefs, move: (chief: string | null) => directory.setChief!(botId, chief) } } : {}), ...(primaryState && botId && directory?.setPrimary ? { primary: { ...primaryState, set: (primary: boolean) => directory.setPrimary!(botId, primary) } } : {}), ...(pages.length ? { pages } : {}), ...(tasks.length ? { tasks } : {}), ...(board ? { board } : {}), ...(answering.length ? { answering } : {}), ...(workLog.length ? { workLog } : {}), ...(bots.length ? { bots } : {}),
    sessions: { ...details?.sessions, ...(lastTurn ? { time: lastTurn } : {}), ...(state?.agent?.cwd ? { directory: state.agent.cwd } : {}), ...(reportedSession ? { sessionId: reportedSession } : {}),
      subagents: reportedSession ? childrenFor?.(reportedSession) ?? [] : [], ...(onOpenChildSession ? { openSubagent: onOpenChildSession } : {}),
      tools: <>{details?.sessions?.tools}{workspaceLink}</> },
    ...(state?.agent && !draftOnly ? { settings: <ModelSettings key={state.agent.id} state={state} sessionState={session} readOnly={readOnly || mutationBlocked || host?.subagent?.state === 'ended'}
      {...(actions.setSessionSetting ? { onSelect: (id: string, value: string) => actions.setSessionSetting!(id, value) } : {})} {...(renderSessionSettingError ? { renderError: renderSessionSettingError } : {})}
      planning={<PlanningControl sessionState={session} key={state.agent.id} state={state} sessionStatus={sessionStatus} onSetPlanning={actions.setPlanning} />} /> } : {}),
    files, ...(filePreview && state ? { openFile: (file, trigger) => {
      const entry = state.timeline.entries.find(item => timelineEntryKey(item) === file.entryKey);
      filePreview.open({ locator: file.path, returnFocus: trigger, context: { scopeKey: JSON.stringify([state.agent?.id, file.entryKey]), bindings: entry?.resources ?? [],
        resources: state.resources, ...(actions.resolveResource ? { resolveResource: actions.resolveResource } : {}), ...(actions.requestResource ? { requestResource: actions.requestResource } : {}), ...(actions.readResourceRange ? { readRange: actions.readResourceRange } : {}) } });
    } } : {}),
  } : undefined;
  // A native subagent is not an assistant: its details are its own small view, from the same files and live state.
  const liveState = state?.agent ? subagentState(state.agent.status) : undefined;
  const subagentPanel = detailsShown && host?.subagent ? <LazySubagentDetails hostId={host.subagent.hostId} kind={host.subagent.kind ?? 'subagent'} title={host.subagent.title} parent={host.subagent.parent} goal={host.subagent.goal} state={host.subagent.state && host.subagent.state !== 'unknown' ? host.subagent.state : liveState} files={files}
    providerId={state?.agent?.providerId ?? providerId} providerName={where?.provider} settings={assistantRef?.settings}
    openFile={assistantRef?.openFile} surface={host.surface} onClose={() => host.setOpen(false)} /> : null;
  const panel = host?.subagent ? subagentPanel : assistantRef && host ? <AssistantDetails assistant={assistantRef} surface={host.surface} onClose={() => host.setOpen(false)} /> : null;
  return panel && host?.surface === 'panel' && host.slot ? createPortal(panel, host.slot) : panel;
}

/** The account's unattended work while a bot's routines are on screen: read when they open and once a minute after, while the page is visible. */
function useAccountUnattended(load: (() => Promise<UnattendedView | undefined>) | undefined): readonly [UnattendedView | undefined, () => void] {
  const [view, setView] = useState<UnattendedView>(), [reads, setReads] = useState(0);
  useEffect(() => {
    if (!load) return;
    let live = true;
    const read = () => { void load().then(next => { if (live) setView(next); }, () => undefined); };
    read();
    const timer = setInterval(() => { if (document.visibilityState === 'visible') read(); }, 60_000);
    return () => { live = false; clearInterval(timer); };
  }, [load, reads]);
  return [view, () => setReads(count => count + 1)];
}

/** The token of a webhook address the Relay returned with a routine change, if it did. */
const hookOf = (result: unknown): { token: string; signing?: string } | undefined => {
  const hook = (result as { hook?: { token?: unknown; signing?: unknown } } | undefined)?.hook;
  return typeof hook?.token === 'string' ? { token: hook.token, ...(typeof hook.signing === 'string' ? { signing: hook.signing } : {}) } : undefined;
};
