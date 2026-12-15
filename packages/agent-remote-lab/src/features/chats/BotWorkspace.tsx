import { BotWorkbenchContext } from '../windows/BotWorkbenchContext.js';
import { forwardRef, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ComponentType } from 'react';
import type { Team } from '@orchardworks/agent-remote-protocol';
import { BotRooms } from './BotRooms.js';
import type { useWindowWorkspace } from '../windows/useWindowWorkspace.js';
import type { useWorkbenchMode } from '../../kernel/useWorkbenchMode.js';
import type { useOtherSessions } from './useOtherSessions.js';
import { useVisualViewport } from '../../kernel/useVisualViewport.js';
import { usePhoneLayout } from '../../kernel/usePhoneLayout.js';
import type { BotRosterModel, BotRow, SubagentRow } from '../../kernel/bot-roster.js';
import type { BotPlace } from '../../kernel/workbench-mode.js';
import { BotRoster, botPlaceKey } from './BotRoster.js';
import { HiddenInChats } from './HiddenInChats.js';
import { sessionKey } from '../../kernel/session-tree.js';
import { StraySubagents } from './StraySubagents.js';
import { SharedFeedsContext, useSharedFeed, type SharedFeedsSnapshot } from '../../kernel/shared-feeds.js';
import { projectShared, useSharedRoster } from './shared-roster.js';
import { useBotActions, type BotInfo } from './BotActions.js';
import { useGroupActions } from './useGroupActions.js';
import { orderedGroups } from '../../kernel/assistant-groups.js';
import { AsleepNotice } from '../../conversation/AsleepNotice.js';
import { SessionConversationMount, type SessionSurfaceDescriptor } from '../../conversation/SessionConversationSurfaces.js';
import { SidebarHeader } from '../../kernel/SidebarHeader.js';
import { IconButton } from '../../ui/IconButton.js';
import { Button } from '../../ui/Button.js';
import { Icon } from '../../ui/Icon.js';
import { Menu } from '../../ui/Menu.js';
import { useRosterDevice } from '../../kernel/roster-device.js';
import { useToast } from '../../kernel/Toast.js';
import { useScrollHold } from '../../kernel/useScrollHold.js';
import { botViews, type BotPicture, type WindowGroupOperation } from '@orchardworks/agent-remote-protocol';
import { errorWords, type ConversationSync } from '@orchardworks/agent-client';
import { FilePreviewOutlet, FilePreviewProvider, FilePreviewScope, OpeningReplyContext, TimelineSkeleton, useTaskDirectory, useTranslate } from '@orchardworks/agent-client-web/react';
import { AssistantTopBar } from './AssistantTopBar.js';
import { useConnectionTitle, useLinkOpening } from '../../kernel/ConnectionTitle.js';
import { presenceView } from '../../kernel/bot-presence-view.js';
import { AssistantDetailsHostContext, type AssistantDetailsHost } from '../../conversation/assistant/details-host.js';
import { useAssistantNames } from '../../kernel/names-context.js';
import { subagentParent } from '../../kernel/subagent-parent.js';
import { workSessionParent } from '../../kernel/work-session-parent.js';
import { subagentState } from '../../kernel/bot-roster.js';
import { readableTitle } from '../../kernel/readable-title.js';
import { contextMenuEvents, useContextMenu } from '../../ui/ContextMenu.js';
import { OrchardMark } from '@orchardworks/agent-client-web/primitives';
import { shortcutKeys } from '../../kernel/shortcuts.js';
import { applePlatform } from '../../kernel/platform.js';
import { useNavigationStack } from './useNavigationStack.js';
import { keepRecent, type KeptConversation } from './kept-conversations.js';
import './bot-workspace.css';

/** What Bot mode shows of the selected group while it is acquired: whether it loads, why it is unavailable, and a retry. */
export interface BotSelection { loading: boolean; error?: string; retry(): Promise<void> }

export interface BotWorkspaceProps {
  visible: boolean; compact: boolean; scope: string;
  /** The account's rooms, from the Teams the page keeps (bots design 10). */
  rooms?: readonly Team[];
  /** Settings is over this workspace: it keeps its conversation and its draft, but is out of sight and reach. */
  covered?: boolean;
  workspace: ReturnType<typeof useWindowWorkspace>;
  navigation: ReturnType<typeof useWorkbenchMode>;
  selected: BotSelection;
  /** Who the bots are, for the selected bot's menu. */
  roster: BotRosterModel;
  /**
   * The roster with the account's shared IM state (statuses, replies, unread, drafts, waiting messages). The roster
   * projects it itself, so a frame of the shared feeds renders the roster and nothing else. Defaults to `roster`.
   */
  projectRoster?(shared: SharedFeedsSnapshot): BotRosterModel;
  /** The same projection with everyone in it, the hidden assistants and groups marked: the Hidden section at the end of Chats lists them. Without it the section is absent. */
  projectEveryone?(shared: SharedFeedsSnapshot): BotRosterModel;
  directory: ReturnType<typeof useOtherSessions>;
  describeConversation(place: BotPlace): SessionSurfaceDescriptor | undefined;
  /** Mounts a described conversation; the Workbench's surfaces by default. */
  mount?: ComponentType<ComponentProps<typeof SessionConversationMount>>;
  /** A Host's display name for a Host ID. */
  hostName?(hostId: string): string;
  /** Opens New bot, which starts a session in a group of its own. */
  /** Starts an assistant, in `groupId` when a group's menu asked for it. */
  onNewBot?(groupId?: string): void;
  /** Where a bot runs, for its details. */
  botInfo?(place: { groupId: string; viewId: string }): BotInfo | undefined;
  /** Shows a bot's tile in Window mode, keeping this place for the way back. */
  onPinToWindow?(place: { groupId: string; viewId: string }): void;
  /** Opens search across chats and messages: the rail has it on a desktop, the list's header on a phone. */
  onSearch?(): void;
}

/** Whether a conversation shows: at phone width one screen shows at a time, the list as home, and an unavailable assistant leaves the list on screen. */
export function botConversationShown(facts: { place?: BotPlace; phone: boolean; rosterVisible: boolean; unavailable: boolean }): boolean {
  return !!facts.place && facts.place.kind !== 'section' && !facts.unavailable && (!facts.phone || !facts.rosterVisible);
}

/**
 * Bot mode: three floating panels on the warm ground, the assistants, the conversation and its details (I3 plan, B2).
 * The details are closed by default below the compact width; at phone width one screen shows at a time, the list as home,
 * and the details open as a sheet.
 */
export function BotWorkspace({ visible, covered = false, compact, scope, rooms, workspace, navigation, selected, roster, projectRoster, projectEveryone, directory, describeConversation, mount: Mount = SessionConversationMount, hostName = id => id, botInfo, onNewBot, onPinToWindow, onSearch }: BotWorkspaceProps) {
  const t = useTranslate();
  const names = useAssistantNames();
  const phone = usePhoneLayout();
  const root = useVisualViewport(), title = useRef<HTMLButtonElement>(null), keyboardOpen = useRef(false), returning = useRef(false);
  const [error, setError] = useState<string>();
  const currentScope = useRef(scope); currentScope.current = scope;
  const rosterId = useId(), detailsId = useId(), rosterElement = useRef<HTMLElement>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  const place = navigation.place, key = place && botPlaceKey(place);
  const conversation = !!place && place.kind !== 'section';
  const descriptor = conversation ? describeConversation(place) : undefined;
  const unavailable = phone && !!selected.error && !descriptor;
  const showConversation = botConversationShown({ ...(place ? { place } : {}), phone, rosterVisible: navigation.rosterVisible, unavailable });
  // The conversations under the one on screen stay mounted, parked, and the one a phone is leaving stays on screen while it slides out.
  const keptConversations = useRef<readonly KeptConversation<BotPlace, SessionSurfaceDescriptor>[]>([]);
  const keptScope = useRef(scope);
  if (keptScope.current !== scope) { keptScope.current = scope; keptConversations.current = []; }
  // A kept assistant that was deleted, hidden or bound to another session elsewhere is no conversation any more: it is released.
  const present = (item: KeptConversation<BotPlace, SessionSurfaceDescriptor>) => {
    if (item.place.kind !== 'bot') return true;
    const group = workspace.readGroup(item.place.groupId), binding = group?.window.views.find(view => view.id === (item.place as { viewId: string }).viewId)?.binding, target = item.description.props.target;
    return !!binding && !group?.bots?.members[item.place.viewId]?.hidden && binding.providerId === target.providerId && binding.nativeSessionId === target.nativeSessionId;
  };
  const kept = keepRecent(keptConversations.current.filter(present), key, key && place && descriptor ? { key, place, description: descriptor } : undefined);
  useLayoutEffect(() => { keptConversations.current = kept; });
  const stack = useNavigationStack({ root, list: rosterElement, phone, showConversation, shownKey: showConversation ? key : undefined, onBack: () => back() });
  // What the conversation panel shows: the chosen conversation, or the one a phone is sliding away from.
  const leaving = !showConversation && stack.motion === 'pop' ? kept.find(item => item.key === stack.leavingKey) : undefined;
  const panelPlace = leaving ? leaving.place : place, panelKey = leaving ? leaving.key : key;
  const panelConversation = !!panelPlace && panelPlace.kind !== 'section';
  const panelDescriptor = leaving ? leaving.description : descriptor;
  const panelShown = showConversation || !!leaving;
  const availabilityNotice = selected.loading ? <p role="status">{t('navigation.botWorkspace.opening')}</p> : selected.error && place?.kind !== 'session'
    ? <p role="alert">{selected.error} <button type="button" onClick={() => void selected.retry()}>{t('common.retry')}</button></p> : null;
  const creation = workspace.sectionCreationState, saving = creation.state === 'saving';
  const actions = useBotActions({ scope, workspace, onSelect: navigation.select, onError: setError });
  // An assistant that moves to another group while open here stays open at its new place.
  const rosterDevice = useRosterDevice(scope);
  const defaultTitle = rosterDevice.device.defaultTitle ?? t('navigation.groups.default');
  const [editing, setEditing] = useState(false);
  const toast = useToast();
  useEffect(() => { if (!phone) setEditing(false); }, [phone]);
  const keepPlace = useScrollHold(rosterElement);
  const groupActions = useGroupActions({ workspace, defaultTitle, keepPlace, onNewAssistant: onNewBot ? groupId => onNewBot(groupId) : undefined,
    defaultName: { rename: name => rosterDevice.setDefaultTitle(name === t('navigation.groups.default') ? '' : name) }, onMoved: (from, to) => {
    const shown = navigation.place;
    if (shown?.kind === 'bot' && shown.groupId === from.groupId && shown.viewId === from.viewId) navigation.select({ kind: 'bot', ...to });
  } });
  /** The person dismisses a subagent or work session from under its bot: its saved view closes, and the conversation falls back to the bot when it was open. */
  function dismissSubagent(child: SubagentRow) {
    const shown = navigation.place, owner = roster.sections.flatMap(section => section.rows).find(row => [...row.subagents, ...row.workSessions].some(item => item.viewId === child.viewId));
    if (shown?.kind === 'session' && sessionKey(shown.session) === sessionKey(child.binding) && owner) navigation.select({ kind: 'bot', groupId: owner.groupId, viewId: owner.viewId });
    void workspace.operateGroup(child.groupId, { type: 'view.close', viewId: child.viewId }).catch(error => setError(error instanceof Error ? error.message : String(error)));
  }
  /** The cleanup's steps, one group at a time: a refused step stops it with the groups it reached already changed. */
  async function cleanUpSubagents(steps: Array<{ groupId: string; operation: WindowGroupOperation }>) {
    for (const step of steps) await workspace.operateGroup(step.groupId, step.operation);
  }
  // Where a move landed is said in a toast, which never moves the list; without a toast service it is a line above the list.
  useEffect(() => { if (groupActions.notice) toast?.show('group-moved', t('navigation.chats'), groupActions.notice, 'info'); }, [groupActions.notice, !!toast]);
  // A right-click (or Shift-F10) on a chat offers the assistant's own actions: pin, mute, rename and move (kernel/context-menus.ts).
  const contextMenu = useContextMenu();
  const sharedFeeds = useContext(SharedFeedsContext);
  // The chat open beside the list is read as it shows, so its menu offers neither Mark read nor Mark unread.
  const onScreen = (row: BotRow) => showConversation && place?.kind === 'bot' && place.groupId === row.groupId && place.viewId === row.viewId;
  const chatMenu = (row: BotRow, anchor: HTMLElement, point?: { x: number; y: number }) =>
    contextMenu.show(anchor, t('card.more', { name: row.name }), groupActions.assistantMenu(row, { open: onScreen(row) }), point);
  // Mark all read, as IM apps offer it on the chat list: every chat Chats lists, by the shared feeds' unread now.
  const anyUnread = useSharedFeed(snapshot => (projectRoster ? projectShared(projectRoster, snapshot) : roster).sections.some(section => section.rows.some(row => row.unread)));
  const markAllRead = () => groupActions.markRead((projectRoster && sharedFeeds ? projectShared(projectRoster, sharedFeeds.get()) : roster).sections.flatMap(section => section.rows));
  // A right-click (or Shift-F10) on the list anywhere but a chat or a control (its blank space, a group's heading, the Other sessions
  // line) offers Mark all read while a chat is unread, as an IM app's chat folder does.
  const listMenu = contextMenuEvents(({ target, point }) => {
    if (!anyUnread || !(target instanceof HTMLElement) || target.closest('.lab-bot-row, button, a, input, [role="menu"]')) return false;
    contextMenu.show(target, t('navigation.chats'), [{ label: t('navigation.markAllRead'), icon: 'check', onSelect: markAllRead }], point);
    return true;
  });
  const botSection = panelPlace?.kind === 'bot' ? roster.sections.find(section => section.groupId === panelPlace.groupId) : undefined;
  const botRow = panelPlace?.kind === 'bot' ? botSection?.rows.find(row => row.viewId === panelPlace.viewId) : undefined;
  // A bot put to sleep elsewhere while open here: its conversation is released until it is woken.
  const asleep = panelPlace?.kind === 'bot' && !!workspace.readGroup(panelPlace.groupId)?.bots?.members[panelPlace.viewId]?.asleep;
  // The details sit beside the conversation from the compact width up; below it they wait to be opened.
  const [detailsOpen, setDetailsOpen] = useState(!compact);
  useEffect(() => { setDetailsOpen(!compact); }, [compact]);
  const [detailsSlot, setDetailsSlot] = useState<HTMLElement | null>(null);
  const [toolsSlot, setToolsSlot] = useState<HTMLElement | null>(null);
  const [sync, setSync] = useState<ConversationSync>();
  const detailsShown = detailsOpen && !!panelDescriptor && panelShown;
  const info = panelPlace?.kind === 'bot' ? botInfo?.(panelPlace) : undefined;
  const workbench = useContext(BotWorkbenchContext);
  const botId = panelPlace?.kind === 'bot' ? workspace.readGroup(panelPlace.groupId)?.bots?.members[panelPlace.viewId]?.botId : undefined;
  const rows = roster.sections.flatMap(section => section.rows);
  // A sub-session its bot started is a work session of that bot, whether the person saved it under the bot or the Relay's Teams say so.
  const tasks = useTaskDirectory();
  const shownSession = panelPlace?.kind === 'session' && panelPlace.session.parentNativeSessionId === undefined ? panelPlace.session : undefined;
  const workInfo = shownSession ? tasks?.workSessionOf?.(shownSession) : undefined;
  const savedWork = shownSession ? rows.some(row => row.workSessions.some(item => sessionKey(item.session) === sessionKey({ ...shownSession, hostId: shownSession.hostId ?? 'local' }))) : false;
  const workOwner = shownSession && (workInfo || savedWork) ? workSessionParent(rows, shownSession, workInfo?.owner) : undefined;
  // The Relay's own word on the task wins over what the session's activity says.
  const workState = workInfo?.state === 'ended' ? 'ended' as const : workInfo ? subagentState(workInfo.state === 'needs_input' ? 'waiting' : workInfo.state === 'working' || workInfo.state === 'queued' ? 'running' : 'idle') : workOwner?.state;
  const workSession = shownSession && (workInfo || savedWork) ? { kind: 'work' as const, hostId: shownSession.hostId ?? 'local', title: readableTitle(shownSession.title) || workInfo?.title || shownSession.nativeSessionId,
    ...(workOwner ? { parent: { name: workOwner.name, open: () => navigation.select(workOwner.place) } } : {}), ...(workState ? { state: workState } : {}),
    ...(workInfo?.goal ? { goal: workInfo.goal } : {}) } : undefined;
  const shownSubagent = panelPlace?.kind === 'session' && panelPlace.session.parentNativeSessionId !== undefined ? panelPlace.session : undefined;
  const subagentOwner = shownSubagent ? subagentParent(rows, { ...shownSubagent, parentNativeSessionId: shownSubagent.parentNativeSessionId! }) : undefined;
  const subagent = shownSubagent ? { hostId: shownSubagent.hostId ?? 'local', title: names.session(shownSubagent), ...(subagentOwner ? { parent: { name: subagentOwner.name, open: () => navigation.select(subagentOwner.place) } } : {}),
    ...(subagentOwner?.state ? { state: subagentOwner.state } : {}) } : undefined;
  const detailsHost: AssistantDetailsHost = {
    surface: phone ? 'sheet' : 'panel', slot: detailsSlot, tools: toolsSlot, open: detailsShown, setOpen: setDetailsOpen, reportSync: setSync,
    ...(botRow && botSection ? { actions: [...(workbench && botId ? [{ label: t('windows.workbench.open'), icon: 'window', onSelect: () => void workbench.openWorkbench(botId) } as const] : []),
        ...actions.cardActions(botRow, botSection.title, groupActions.assistantMenu(botRow, { rename: false, open: true }))],
      ...(onPinToWindow ? { action: { label: t('card.pin'), icon: 'window' as const, onSelect: () => onPinToWindow({ groupId: botRow.groupId, viewId: botRow.viewId }) } } : {}),
      setPicture: (picture: BotPicture) => actions.setPicture(botRow, picture), rename: (name: string) => actions.rename(botRow, name) } : {}),
    ...(workSession ? { subagent: workSession } : subagent ? { subagent } : {}),
    ...(info ? { where: info } : {}),
    ...(info?.uninstalledAt !== undefined ? { uninstalled: { host: info.host, at: info.uninstalledAt, ...(botRow && botSection ? { remove: () => actions.requestRemove(botRow, botSection.title) } : {}) } } : {}),
    ...(botRow?.reply?.preview ? { latestReply: botRow.reply.preview } : {}),
  };
  // Choosing another bot dismisses a notice about the last one.
  useEffect(() => { if (place?.kind === 'bot') actions.clearNotice(); }, [key]);
  useEffect(() => { setError(undefined); }, [scope]);
  // A bot opened with the keyboard takes focus to its title. The title is a button only once the conversation is described, so the
  // intent waits for it instead of being spent on a title that cannot take focus yet.
  const titleFocusable = !!descriptor;
  useEffect(() => {
    if (!visible) return;
    if (returning.current && navigation.rosterVisible) {
      returning.current = false;
      [...root.current?.querySelectorAll<HTMLButtonElement>('[data-bot-place]') ?? []].find(row => row.dataset.botPlace === key)?.focus({ preventScroll: true });
    } else if (keyboardOpen.current && showConversation && title.current) { keyboardOpen.current = false; title.current.focus({ preventScroll: true }); }
  }, [visible, key, showConversation, navigation.rosterVisible, titleFocusable]);
  // A browser may drop the scroll position of a list it stops displaying, so the list's own is kept and put back when it returns.
  const rosterScroll = useRef(0);
  useLayoutEffect(() => { if (phone && !showConversation && rosterElement.current) rosterElement.current.scrollTop = rosterScroll.current; }, [phone, showConversation]);
  function back() { returning.current = true; stack.ownBack(); navigation.back(); }
  /** Opening a sleeping bot wakes it for every device. */
  function open(next: BotPlace) {
    if (next.kind === 'bot' && workspace.readGroup(next.groupId)?.bots?.members[next.viewId]?.asleep) void actions.wake(next);
    navigation.select(next);
  }
  /** Retries an unconfirmed new group, then opens its bot. */
  async function retryGroup() {
    const requestScope = scope; setError(undefined);
    try {
      const id = await workspace.retrySection();
      if (currentScope.current !== requestScope || !id) return;
      const group = workspace.readGroup(id), bot = group ? botViews(group)[0] : undefined;
      navigation.select(bot ? { kind: 'bot', groupId: id, viewId: bot.id } : { kind: 'section', groupId: id });
    } catch (reason) { if (currentScope.current === requestScope) setError(errorWords(reason, t, 'navigation.botWorkspace.failed')); }
  }
  // An assistant is called by its name, never by its session's title (often its first prompt).
  const name = workSession ? workSession.title : panelPlace?.kind === 'session' ? names.session(panelPlace.session)
    : panelPlace?.kind === 'bot' ? botRow?.name ?? names.view(panelPlace.groupId, panelPlace.viewId) : '';
  return <main ref={root} className="lab-bot-workspace" hidden={!visible || covered} {...(!visible || covered ? { inert: '' } : {})} data-workbench-mode="bot" data-compact={compact || undefined} data-phone={phone || undefined}
    data-details={detailsShown && !phone || undefined} data-chat={phone && showConversation || undefined}
    data-navigation={phone ? stack.motion : undefined}
    onClickCapture={() => { if (phone && !showConversation && rosterElement.current) rosterScroll.current = rosterElement.current.scrollTop; }}
    onPointerDown={event => event.stopPropagation()} onFocus={event => event.stopPropagation()}
    onKeyDown={event => {
      if (event.defaultPrevented || event.nativeEvent.isComposing || event.key !== 'Escape') return;
      if (phone && showConversation) { event.preventDefault(); back(); }
    }}>
    <h1 className="lab-bot-title agent-visually-hidden">{t('navigation.chats')}</h1>
    <aside ref={rosterElement} id={rosterId} className="lab-bot-roster orchard-panel" hidden={phone && showConversation && stack.motion !== 'push' && !stack.peek}>
      <SidebarHeader brand actions={<>
        {phone && onSearch && !editing ? <IconButton icon="search" label={t('navigation.search')} data-surface-intent="palette" onClick={onSearch} /> : null}
        {/* Editing the list on a phone offers Read all beside Done, where Telegram's chat list offers it. */}
        {phone && editing ? <Button variant="plain" size="small" className="lab-roster-read-all" disabled={!anyUnread} onClick={markAllRead}>{t('navigation.readAll')}</Button> : null}
        {phone ? <Button variant="plain" size="small" className="lab-roster-edit" aria-pressed={editing} onClick={() => setEditing(value => !value)}>{editing ? t('navigation.groups.editDone') : t('navigation.groups.edit')}</Button> : null}
        {/* A desktop list's own menu opens from a ⋯ beside Add too, as IM web apps put it at the top of the chat list. */}
        {!phone ? <Menu label={t('navigation.chatsMenu')} items={[{ label: t('navigation.markAllRead'), icon: 'check', disabled: !anyUnread, onSelect: markAllRead }]} /> : null}
        <Menu label={t('navigation.sidebar.add')} icon="plus" items={[
          ...onNewBot ? [{ label: t('assistants.new'), icon: 'chat' as const, onSelect: () => onNewBot() }] : [],
          { label: t('navigation.groups.new'), icon: 'folder' as const, onSelect: groupActions.newGroup }]} /></>} />
      {unavailable ? availabilityNotice : null}
      {saving ? <p className="lab-bot-notice" role="status">{t('navigation.botWorkspace.saving')}</p> : null}
      {error || creation.error ? <p className="lab-bot-notice" role="alert">{error ?? creation.error}</p> : null}
      {creation.state === 'unknown' ? <p className="lab-bot-notice" role="status">{t('navigation.botWorkspace.groupUnconfirmed')} <button type="button" onClick={() => void retryGroup()}>{t('common.retry')}</button></p> : null}
      {actions.notice}
      {groupActions.error ? <p className="lab-bot-notice" role="alert">{groupActions.error}</p> : groupActions.notice && !toast ? <p className="lab-bot-notice" role="status">{groupActions.notice}</p> : null}
      {/* A phone list, as in IM apps, keeps no chat selected once the person is back on it; while a chat is open over it (its push included) its row stays current. A desktop list marks the chat beside it. */}
      <div className="lab-bot-roster-scroll" {...listMenu} onClickCapture={event => { keyboardOpen.current = event.detail === 0; }}>{rooms ? <BotRooms scope={scope} rooms={rooms} /> : null}<SharedBotRoster model={roster} groups={workspace.groups} knowledge={workspace.groupsKnowledge} project={projectRoster} place={phone && !showConversation ? undefined : place} {...(place?.kind === 'section' ? { focusGroup: place.groupId } : {})} {...(onNewBot ? { onNew: () => onNewBot() } : {})} onSelect={open}
        manage={{ menu: groupActions.groupMenu, collapsed: new Set(rosterDevice.device.collapsed), onToggle: rosterDevice.toggle, defaultTitle, editing: phone && editing,
          onMoveBot: (row, target) => void groupActions.move(row, target), onPlaceGroup: (id, index) => void groupActions.place(id, index), teamNote: groupActions.teamNote,
          indexOf: id => orderedGroups(workspace.groups).findIndex(group => group.window.id === id) }} hostName={hostName} compact={phone} menu={chatMenu}
        onDismissSubagent={dismissSubagent}
        hidden={<><HiddenInChats model={roster} project={projectEveryone} groups={workspace.groups} defaultTitle={defaultTitle} open={!!rosterDevice.device.hiddenOpen} onToggle={rosterDevice.toggleHidden}
          actions={groupActions} hostName={hostName} compact={phone} menu={chatMenu} onOpen={open} />
          <StraySubagents groups={workspace.groups} nameOf={(groupId, viewId) => names.view(groupId, viewId)} apply={steps => cleanUpSubagents(steps)} /></>}
        directoryControls={<div className="lab-bot-directory-controls">
          {directory.sources.map(source => <div key={source.id}><small>{hostName(source.hostId)} · {source.providerId}</small>
            {!source.online ? <p>{t('navigation.botWorkspace.hostOffline')}</p> : null}{source.loading ? <p role="status">{t('navigation.botWorkspace.loadingSessions')}</p> : null}
            {source.error ? <p role="alert">{source.error}</p> : null}
            <button type="button" disabled={!source.online || source.loading} onClick={() => void directory.refresh(source.id)}>{t('common.refresh')}</button>
            {source.hasMore && !source.expired ? <button type="button" disabled={!source.online || source.loading} onClick={() => void directory.loadMore(source.id)}>{t('navigation.botWorkspace.loadMore')}</button> : null}
          </div>)}
        </div>} /></div>
      {/* When the Relay cannot be reached the roster is the device's copy, and says so in one quiet line below the list, which moves no row. */}
    </aside>
    {phone ? <div ref={stack.scrim} className="lab-bot-scrim" aria-hidden="true" /> : null}
    {/* Bot mode keeps its own file previews: Window mode's preview outlet is hidden while this page shows, and a preview opened
        there would be an invisible modal that leaves every tap dead. Changing conversation closes the one it opened. */}
    <FilePreviewProvider><FilePreviewScope resourceScope={panelKey}>
    <section ref={stack.conversation} className="lab-bot-conversation orchard-panel" aria-label={t('navigation.botConversation')} hidden={phone && !panelShown}>
      {phone && !stack.systemSwipe ? <div ref={stack.edge} className="lab-bot-edge" aria-hidden="true" /> : null}
      {panelConversation ? <SharedTopBar ref={title} shown={visible && !covered && panelShown} place={panelPlace} row={botRow} project={projectRoster} name={name} sync={sync}
        detailsOpen={detailsShown} detailsId={detailsId} onToggleDetails={panelDescriptor ? () => setDetailsOpen(open => !open) : undefined}
        leading={phone ? <Button ref={backButton} variant="plain" className="lab-bot-back" aria-label={t('assistants.back')} onClick={back}><Icon name="chevron-left" size={20} />{t('assistants.backShort')}</Button> : undefined}
        trailing={<span ref={setToolsSlot} className="lab-assistant-tools" />} /> : null}
      {!unavailable ? availabilityNotice : null}
      {asleep && panelDescriptor ? <AsleepNotice onWake={() => panelPlace?.kind === 'bot' && void actions.wake(panelPlace)} /> : null}
      {/* Each kept conversation has its slot: the one on screen is shown, the others wait parked and detached with their state. */}
      {kept.map(item => item.key === panelKey && panelShown
        ? <div key={item.key} className="lab-bot-slot"><AssistantDetailsHostContext.Provider value={detailsHost}>
          <Mount mode="bot" active={visible} descriptor={{ ...item.description, props: { ...item.description.props, visible, active: visible, folded: asleep } }} />
        </AssistantDetailsHostContext.Provider></div>
        : <div key={item.key} className="lab-bot-slot" hidden>
          <Mount mode="bot" active={false} descriptor={{ ...item.description, props: { ...item.description.props, visible: false, active: false } }} />
        </div>)}
      {panelDescriptor ? null
        : selected.loading || selected.error ? null
        // A conversation was chosen and its group has not loaded: its layout holds the place, and nothing says it is missing.
        : place?.kind === 'bot' || place?.kind === 'session' ? <div className="lab-bot-pending"><OpeningReplyContext.Provider value={botRow?.reply?.preview}><TimelineSkeleton /></OpeningReplyContext.Provider></div>
        // Before the roster loads, nobody is known to be missing: the welcome keeps its place and says nothing yet.
        : workspace.groupsKnowledge && workspace.groupsKnowledge !== 'confirmed' && !workspace.groups.length ? <div className="lab-bot-welcome" data-quiet><OrchardMark size={56} /><h2>&nbsp;</h2><p>&nbsp;</p></div>
        : <div className="lab-bot-welcome">
          <OrchardMark size={56} />
          <h2>{t('assistants.chooseTitle')}</h2>
          <p>{place?.kind === 'section' ? t('assistants.chooseInGroup') : (typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches ? t('assistants.chooseHintTouch') : t('assistants.chooseHint', { keys: shortcutKeys('search', applePlatform()).shown }))}</p>
        </div>}
    </section>
    </FilePreviewScope><FilePreviewOutlet /></FilePreviewProvider>
    <aside ref={setDetailsSlot} id={detailsId} className="lab-assistant-details orchard-panel" aria-label={t('details.title')} hidden={!detailsShown || phone}>
      <header className="lab-assistant-details-head"><h2>{t('details.title')}</h2>
        <IconButton icon="close" label={t('details.close')} onClick={() => setDetailsOpen(false)} /></header>
    </aside>
    {actions.sheets}
    {groupActions.sheets(roster.sections.flatMap(section => section.rows))}
    {contextMenu.menu}
  </main>;
}

/** The roster on screen: it follows the shared feeds itself, so their frames render it and not the workspace around it. */
function SharedBotRoster({ model, project, ...props }: ComponentProps<typeof BotRoster> & { project?(shared: SharedFeedsSnapshot): BotRosterModel }) {
  return <BotRoster model={useSharedRoster(model, project)} {...props} />;
}

/** The conversation's top bar says the same sentence as the assistant's row, from the same shared feeds. */
const SharedTopBar = forwardRef<HTMLButtonElement, Omit<ComponentProps<typeof AssistantTopBar>, 'id' | 'picture' | 'status' | 'name'> & {
  place: BotPlace; row?: BotRow; project?(shared: SharedFeedsSnapshot): BotRosterModel; name: string;
  /** The bar is on screen, so its title carries the connection state rather than the page's top. */
  shown: boolean;
}>(function SharedTopBar({ place, row, project, name, shown, ...props }, ref) {
  const connection = useConnectionTitle(shown);
  const opening = useLinkOpening();
  const shared = useSharedFeed(snapshot => project && row ? snapshot : undefined);
  const current = useMemo(() => row && project && shared ? projectShared(project, shared).sections.find(section => section.groupId === row.groupId)?.rows.find(item => item.viewId === row.viewId) ?? row : row, [row, project, shared]);
  const t = useTranslate();
  const presence = current ? presenceView(current.presenceFacts, t, current.assistant.state === 'needs_you' || !!current.staffNeedsYou) : undefined;
  const id = place.kind === 'bot' ? place.viewId : place.kind === 'session' ? `${place.session.providerId}:${place.session.nativeSessionId}` : place.groupId;
  return <AssistantTopBar ref={ref} id={id} picture={current?.details.picture} name={current ? current.name : name} status={current?.assistant} {...(presence ? { presence } : {})} {...(connection ? { connection } : {})} {...(opening ? { opening } : {})} {...props} />;
});
