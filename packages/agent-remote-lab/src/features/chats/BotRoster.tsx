import { readableTitle } from '../../kernel/readable-title.js';
import { useContext, useEffect, useId, useRef, useState, useSyncExternalStore, type HTMLAttributes, type ReactNode } from 'react';
import { unopenableSessions } from '../../kernel/ended-work-sessions.js';
import { createPortal } from 'react-dom';
import type { WindowGroup, WindowSessionBinding } from '@orchardworks/agent-remote-protocol';
import { BotPicture } from '../../kernel/BotPicture.js';
import { presenceView } from '../../kernel/bot-presence-view.js';
import type { BotRosterModel, BotRow, SubagentRow } from '../../kernel/bot-roster.js';
import { groupSections, showsGroupHeadings, type GroupSection } from '../../kernel/assistant-groups.js';
import type { BotPlace } from '../../kernel/workbench-mode.js';
import { sessionKey, type SessionEntry } from '../../kernel/session-tree.js';
import { Icon } from '../../ui/Icon.js';
import { IconButton } from '../../ui/IconButton.js';
import { Menu, type MenuEntry } from '../../ui/Menu.js';
import { useRosterDrag, type DragSubject } from './roster-drag.js';
import { ListRow } from '../../ui/ListRow.js';
import { dateLocale, replyTime } from '../../kernel/reply-time.js';
import { EarlierChildren, LocaleContext, useTaskDirectory, useTranslate } from '@orchardworks/agent-client-web/react';
import { splitChildList } from '@orchardworks/agent-client';
import { Button, EmptyState } from '@orchardworks/agent-client-web/primitives';
import { useChainAlerts } from '../../kernel/chain-alerts.js';
import { contextMenuEvents } from '../../ui/ContextMenu.js';
import { listPresentation, type Knowledge } from '../../kernel/known-list.js';

export function botPlaceKey(place: BotPlace): string {
  return place.kind === 'bot' ? JSON.stringify([place.groupId, place.viewId]) : place.kind === 'session' ? sessionKey(place.session) : place.groupId;
}

/** One assistant as a row: avatar, name with its tags, one sentence. Chats and the Hidden section add their marks and actions beside it. */
export function BotMember({ row, current, compact, hostName, onSelect, marks, extra, menu, memberProps }: { row: BotRow; current: boolean; compact: boolean; hostName(hostId: string): string; onSelect(place: BotPlace): void;
  /** Words beside the name, such as Resting. */ marks?: ReactNode; /** A control after the row, such as its menu or a drag handle. */ extra?: ReactNode;
  /** Opens the row's context menu: at the pointer for a right-click or a long press, beside the row for Shift-F10 or the context menu key. */
  menu?(anchor: HTMLElement, point?: { x: number; y: number }): void;
  /** Attributes of the row's wrapper: a drag's pointer handler and its state. */ memberProps?: HTMLAttributes<HTMLDivElement> & { 'data-dragging'?: true }}) {
  const t = useTranslate();
  const directory = useTaskDirectory();
  const name = row.name, destination: BotPlace = { kind: 'bot', groupId: row.groupId, viewId: row.viewId };
  const locale = useContext(LocaleContext);
  const chainAlerts = useChainAlerts();
  const time = row.reply ? replyTime(row.reply.replyAt, undefined, dateLocale(locale), t) : undefined;
  // Like a chat list, an unsent draft shows where the latest reply would; the bot on screen has it in its composer.
  const draft = !current && row.draft ? row.draft.replace(/\s+/g, ' ').trim() : undefined;
  // The sentence says what the assistant is doing; a draft takes the place of a quiet one (its latest reply, or ready).
  const quiet = row.assistant.state === 'idle' || row.assistant.state === 'unknown';
  // Needs you is not unread: it asks for the owner, so its dot is distinct and mute never quiets it.
  // A temporary bot of this row (a /side beside its conversation, or a bot it started) waiting on an approval only the person can answer asks for the owner here.
  const sideNeedsYou = !!directory?.owned?.(row.session).some(task => task.waiting?.reason === 'interaction');
  const needsYou = row.assistant.state === 'needs_you' || !!row.staffNeedsYou || sideNeedsYou || (!!row.details.botId && chainAlerts.some(alert => alert.bot === row.details.botId));
  // A quiet bot that keeps a board shows where its work stands (bots design 10): its latest open item and status.
  const work = quiet ? directory?.board?.(row.session).find(item => item.status !== 'done' && item.status !== 'cancelled') : undefined;
  // Presence is drawn on the avatar; a hand raised (needs you) takes the place of the old ringed dot, so a row never carries two marks for one need.
  const presence = presenceView(row.presenceFacts, t, needsYou);
  // The Resting tag is the one paused mark: the sentence does not say it again, it falls back to the last message or the presence word.
  const restingSentence = row.assistant.state === 'resting' ? (row.reply?.preview.replace(/\s+/g, ' ').trim() || presence?.label || '') : undefined;
  const sentence = draft && quiet ? undefined : (work ? `${work.title} · ${t(`details.boardStatus.${work.status}`)}` : restingSentence ?? row.assistant.sentence) || undefined;
  // The role and label are tags beside the name, like a job title; screen readers hear them after the name.
  const staffOf = row.chief ? t('assistants.staffOf', { name: row.chief }) : undefined;
  const description = [presence?.title, row.role, row.details.primary ? t('assistants.primary') : undefined, row.details.label, staffOf, sentence, draft ? `${t('assistants.draft')}: ${draft}` : undefined, row.unread ? t('assistants.unread') : undefined,
    row.details.pinned ? t('assistants.pinned') : undefined, row.muted ? t('assistants.muted') : undefined, time].filter(Boolean).join(' · ');
  // A finger held on the row opens the same menu, as IM apps' chat lists do.
  const menuEvents = menu ? contextMenuEvents(({ target, point }) => {
    const anchor = target.closest<HTMLElement>('.lab-bot-row');
    if (!anchor) return false;
    menu(anchor, point); return true;
  }, { longPress: true }) : undefined;
  const tags = [row.role ? <span key="role" className="lab-bot-role">{row.role}</span> : null,
    row.details.label ? <span key="label" className="lab-bot-label">{row.details.label}</span> : null,
    staffOf ? <span key="staff" className="lab-bot-label" data-chief>{staffOf}</span> : null].filter(Boolean);
  const hasMarks = marks !== undefined && marks !== null && marks !== false;
  // The name is the row's only first-line text beside the time: roles, labels and marks are second-level cues that give way before the
  // sentence does, never before the name.
  return <div className="lab-bot-member" {...memberProps}>
    <ListRow className="lab-bot-row" aria-label={name} aria-description={description || undefined} aria-labelledby={undefined} aria-describedby={undefined} {...menuEvents}
      tooltip={`${hostName(row.binding.hostId)} · ${row.binding.providerId}`} data-state={row.assistant.state}
      data-bot-place={botPlaceKey(destination)} data-asleep={row.details.asleep || undefined} data-unread={row.unread || undefined} data-needs-you={needsYou || undefined} data-muted={row.muted || undefined}
      selected={current} onClick={() => onSelect(destination)}
      leading={<BotPicture id={row.viewId} picture={row.details.picture} size={compact ? 44 : 40} mood={row.assistant.mood} {...(presence ? { presence: presence.picture } : {})} />}
      title={<span className="lab-bot-title">
        <strong className="lab-bot-name">{name}</strong>
        {row.details.primary ? <span className="lab-bot-primary" data-primary="" role="img" aria-label={t('assistants.primary')}><Icon name="star" size={12} /></span> : null}
        <span className="lab-bot-marks">
          {row.muted ? <span className="lab-bot-muted" aria-hidden="true"><Icon name="bell-off" size={13} /></span> : null}
          {row.details.pinned ? <span className="lab-bot-pinned" role="img" aria-label={t('assistants.pinned')}><Icon name="pin" size={13} /></span> : null}
          {time ? <span className="lab-bot-time" aria-hidden="true">{time}</span> : null}
        </span>
      </span>}
      subtitle={<span className="lab-bot-summary" aria-hidden="true">
        {tags.length || hasMarks ? <span className="lab-bot-tags">{tags}{marks}</span> : null}
        {/* The line is always there, empty or not, so a sentence that arrives later takes its place without moving the rows below. */}
        {sentence ? <span className="lab-bot-sentence" data-state={row.assistant.state}>{sentence}</span> : null}
        {draft ? <span className="lab-bot-draft"><span className="lab-bot-draft-label">{t('assistants.draft')}</span>{draft}</span> : null}
        {!sentence && !draft ? <span className="lab-bot-sentence" data-empty="">{t('assistants.noMessages')}</span> : null}
        {/* An unread reply is a dot, never a number; needs you is the hand on the avatar. */}
        {row.unread && !needsYou ? <span className="lab-bot-unread" /> : null}
      </span>} />
    {extra}
    {row.asks.length ? <ul className="lab-bot-asks" data-bot-asks={row.viewId} aria-label={t('assistants.asks', { name })}>
      {/* An Ask opens inside its bot's conversation. */}
      {row.asks.map(ask => <li key={ask.viewId}><button type="button" className="lab-bot-ask" onClick={() => onSelect(destination)}>
        <Icon name="question" size={14} /><span>{ask.title}</span></button></li>)}
    </ul> : null}
  </div>;
}

/**
 * The children a bot opened, nested under its row in a list of their own: subagents (native, in-turn) and work sessions (its
 * sub-sessions). A lighter row each, with a glyph in place of an avatar, a tag naming the kind and what it is doing. A child is not an
 * assistant: it has no menu, cannot be dragged (it moves with its bot) and can be dismissed. A work session takes input from the person,
 * so it is drawn apart: a filled tag and its own glyph, never like a subagent or a staff assistant.
 */
function ChildBranch({ kind, row, rows, current, compact, onOpen, onDismiss }: { kind: 'subagent' | 'work'; row: BotRow; rows: readonly SubagentRow[]; current?: SessionEntry; compact: boolean; onOpen(place: BotPlace): void; onDismiss?(child: SubagentRow): void }) {
  const t = useTranslate();
  const [folded, setFolded] = useState(false), body = useId();
  // Read through a subscription: a work session found to have no history redraws its row.
  useSyncExternalStore(unopenableSessions.subscribe, unopenableSessions.version);
  const words = kind === 'work' ? 'assistants.workSession' : 'assistants.subagent';
  // Background work after a turn is work still going on: the folded heading says it, and the child stays in the list, until the last of it ends.
  const needsYou = rows.some(child => child.state === 'needs_you'), working = rows.some(child => child.state === 'working'), background = rows.some(child => child.state === 'background');
  const rollup = needsYou ? 'needs_you' : working ? 'working' : background ? 'background' : undefined;
  const isCurrent = (child: SubagentRow) => !!current && sessionKey(current) === sessionKey(child.binding);
  const { shown, earlier } = splitChildList(rows, child => ({ title: readableTitle(child.title) || child.binding.nativeSessionId, ...(child.activityAt === undefined ? {} : { activityAt: child.activityAt }),
    state: child.state === 'needs_you' || child.state === 'working' ? child.state : child.state === 'background' ? 'working' : 'ended' }), Date.now(),
    // The row on screen stays, and so does one nothing has said anything of yet: only a child known to have ended moves behind Earlier.
    child => isCurrent(child) || child.state === 'unknown');
  const place = (child: SubagentRow): BotPlace => ({ kind: 'session', session: { hostId: child.binding.hostId, providerId: child.binding.providerId, nativeSessionId: child.binding.nativeSessionId,
    title: child.binding.title, ...(kind === 'subagent' ? { parentNativeSessionId: child.binding.parentNativeSessionId } : {}) } });
  return <div className="lab-subagent-branch" data-kind={kind} {...(kind === 'work' ? { 'data-work-sessions-of': row.viewId } : { 'data-subagents-of': row.viewId })} data-collapsed={folded || undefined} data-compact={compact || undefined}>
    <Button variant="plain" className="lab-subagent-toggle" aria-expanded={!folded} aria-controls={body} onClick={() => setFolded(value => !value)}
      aria-label={t(folded ? `${words}sShow` : `${words}sHide`, { name: row.name })}>
      <Icon name={folded ? 'chevron-right' : 'chevron-down'} size={12} /><span>{t(`${words}s`, { name: row.name })}</span>
      <span className="lab-subagent-count">{shown.length}</span>
      {folded && rollup ? <span className="lab-subagent-rollup" data-state={rollup} role="img" aria-label={t(`assistants.subagentState.${rollup}`)} /> : null}
    </Button>
    <div id={body} className="lab-subagents-body" hidden={folded}>
      {shown.length ? <ul className="lab-subagents" aria-label={t(`${words}s`, { name: row.name })}>{shown.map(renderRow)}</ul> : null}
      <EarlierChildren className="lab-subagents-earlier" items={earlier} title={child => readableTitle(child.title) || child.binding.nativeSessionId}
        render={items => <ul className="lab-subagents">{items.map(renderRow)}</ul>} />
    </div>
  </div>;
  function renderRow(child: SubagentRow) {
    // An ended work session of which no history is kept cannot be opened: it says so and offers Remove.
    const lost = kind === 'work' && child.state === 'ended' && unopenableSessions.has(child.session);
    const shownState = lost ? 'unopenable' : child.state === 'unknown' ? 'done' : child.state;
    const title = readableTitle(child.title) || child.binding.nativeSessionId, state = t(`assistants.subagentState.${shownState}`);
    return <li key={child.viewId} className="lab-subagent" data-kind={kind} {...(kind === 'work' ? { 'data-work-session-place': sessionKey(child.binding) } : { 'data-subagent-place': sessionKey(child.binding) })} data-state={lost ? 'unopenable' : child.state}
      data-current={isCurrent(child) || undefined}>
      <Button variant="plain" className="lab-subagent-open" aria-current={isCurrent(child) || undefined}
        aria-label={`${title} · ${t(`${words}Of`, { name: row.name })}${child.state === 'unknown' ? '' : ` · ${state}`}`} onClick={() => onOpen(place(child))}>
        <Icon name={kind === 'work' ? 'wrench' : 'sessions'} size={14} />
        <span className="lab-subagent-text">
          <span className="lab-subagent-title">{title}</span>
          <span className="lab-subagent-meta"><span className="lab-subagent-tag">{t(words)}</span>
            {child.state === 'unknown' ? null : <span className="lab-subagent-state" data-state={lost ? 'unopenable' : child.state}>{state}</span>}</span>
        </span>
      </Button>
      {onDismiss && lost ? <Button size="small" className="lab-subagent-remove" aria-label={t('sessions.conversation.removeNamed', { title })} onClick={() => onDismiss(child)}>{t('sessions.conversation.remove')}</Button>
        : onDismiss ? <IconButton className="lab-subagent-dismiss" icon="close" label={t(`${words}Dismiss`, { title })} onClick={() => onDismiss(child)} /> : null}
    </li>;
  }
}

/** What a sidebar that manages groups adds: each group's menu, its collapsed state on this device, Edit mode and dragging. */
export interface RosterManagement {
  /** The group's menu (rename, delete, add, notifications, order); the default group has its own short one. */
  menu(section: GroupSection, sections: readonly GroupSection[]): MenuEntry[];
  collapsed: ReadonlySet<string>; onToggle(key: string): void;
  /** The default group's name on this device. */
  defaultTitle: string;
  /** A phone's Edit mode: drag handles show, and a tap opens nothing. */
  editing: boolean;
  onMoveBot(row: BotRow, target: string | undefined): void;
  /** Puts a group at an index among the groups people made. */
  onPlaceGroup(groupId: string, index: number): void;
  /** Where a group is among the groups people made now, for a drag that drops it where it is. */
  indexOf(groupId: string): number;
  /** "moves Atlas's team (3)" for an assistant on a team. */
  teamNote(row: BotRow): string | undefined;
}

/**
 * Chats: the assistants Bot mode shows, by group in the groups' order with the default group last, each group by activity
 * (pinned first, then by latest reply); no headings while the default group is all there is. Then Other sessions. With `manage`
 * each heading folds its group and has its menu, and groups and assistants can be dragged.
 */
export function BotRoster({ model, groups, knowledge = 'confirmed', place, focusGroup, onSelect, onNew, directoryControls, hidden, hostName = id => id, compact = false, menu, manage, onDismissSubagent }: {
  model: BotRosterModel; groups: readonly WindowGroup[];
  /** What is known of the list: only a confirmed empty roster says so; one nothing has answered yet keeps a quiet shell and no words. */
  knowledge?: Knowledge; place?: BotPlace; onSelect(place: BotPlace): void; directoryControls: ReactNode;
  /** The group an address names without an assistant: the list scrolls to its heading and tints it, once. */
  focusGroup?: string;
  /** The Hidden section, the last of the list. */
  hidden?: ReactNode;
  /** Starts an assistant: the action of the empty roster. */
  onNew?(): void;
  /** Opens an assistant's context menu (pin, mute, rename, move). */
  menu?(row: BotRow, anchor: HTMLElement, point?: { x: number; y: number }): void;
  /** A phone's roster: larger pictures and taller rows, as in a native chat list. */
  compact?: boolean;
  /** A Host's display name for a Host ID; rows show names, never raw IDs. */
  hostName?(hostId: string): string;
  manage?: RosterManagement;
  /** Removes a subagent from under its bot: it was opened by the person and is theirs to dismiss. */
  onDismissSubagent?(child: SubagentRow): void;
}) {
  const t = useTranslate();
  const sections = groupSections(model, groups, { order: 'activity', defaultTitle: manage?.defaultTitle ?? t('navigation.groups.default'), keepEmpty: !!manage });
  const headings = showsGroupHeadings(sections, { managing: !!manage });
  const presentation = listPresentation(sections.length, knowledge);
  const list = useRef<HTMLElement>(null), body = useId();
  const editing = !!manage?.editing;
  const drag = useRosterDrag({ list, enabled: !!manage, currentIndex: id => manage?.indexOf(id) ?? 0,
    onBot: (subject, target) => { const row = sections.flatMap(section => section.rows).find(item => botPlaceKey({ kind: 'bot', groupId: item.groupId, viewId: item.viewId }) === subject.key); if (row) manage?.onMoveBot(row, target); },
    onGroup: (groupId, index) => manage?.onPlaceGroup(groupId, index) });
  const dragging = drag.state?.subject;
  const open = editing ? () => undefined : onSelect;
  const member = (row: BotRow) => { const key = botPlaceKey({ kind: 'bot', groupId: row.groupId, viewId: row.viewId });
    const subject: DragSubject = { kind: 'bot', key, name: row.name, groupId: row.groupId, ...(manage?.teamNote(row) ? { note: manage.teamNote(row)! } : {}) };
    const bot = <BotMember key={`${row.groupId}/${row.viewId}`} row={row} compact={compact} hostName={hostName} onSelect={open}
      {...(row.details.asleep ? { marks: <span className="lab-bot-role">{t('navigation.resting')}</span> } : {})}
      current={place?.kind === 'bot' && place.groupId === row.groupId && place.viewId === row.viewId} {...(menu ? { menu: (anchor, point) => menu(row, anchor, point) } : {})}
      {...(manage ? { memberProps: { onPointerDown: event => drag.begin(subject, event, false), ...(dragging?.kind === 'bot' && dragging.key === key ? { 'data-dragging': true as const } : {}), ...(editing ? { 'data-editing': '' } : {}) } } : {})}
      {...(editing ? { extra: <IconButton className="lab-drag-handle" icon="grip" label={t('navigation.groups.handleBot', { name: row.name })} data-drag-handle=""
        onPointerDown={event => { event.stopPropagation(); drag.begin(subject, event, true); }} onContextMenu={event => event.preventDefault()} /> } : {})} />;
    if (!row.subagents.length && !row.workSessions.length) return bot;
    const shown = { compact, onOpen: open, ...(place?.kind === 'session' ? { current: place.session } : {}), ...(onDismissSubagent ? { onDismiss: onDismissSubagent } : {}) };
    return <div key={`${row.groupId}/${row.viewId}`} className="lab-bot-branch">{bot}
      {row.subagents.length ? <ChildBranch kind="subagent" row={row} rows={row.subagents} {...shown} /> : null}
      {row.workSessions.length ? <ChildBranch kind="work" row={row} rows={row.workSessions} {...shown} /> : null}</div>; };
  const dropAttribute = (section: GroupSection, index: number): 'into' | 'before' | 'after' | undefined => {
    const drop = drag.state?.drop;
    if (!drop) return undefined;
    if (drop.kind === 'into') return drop.groupId === section.groupId ? 'into' : undefined;
    if (drop.before) return drop.before === section.groupId ? 'before' : undefined;
    // Past the last group people made: the line sits under it, above the default group.
    return section.groupId && !sections.slice(index + 1).some(next => next.groupId && next.groupId !== dragging?.groupId) && section.groupId !== dragging?.groupId ? 'after' : undefined;
  };
  const rowsOf = (section: GroupSection) => section.rows.map(member);
  const focused = useRef<string>();
  useEffect(() => {
    if (!focusGroup) { focused.current = undefined; return; }
    if (focused.current === focusGroup) return;
    const heading = [...list.current?.querySelectorAll<HTMLElement>('[data-chat-group]') ?? []].find(item => item.dataset.groupId === focusGroup);
    if (!heading) return;
    focused.current = focusGroup;
    heading.scrollIntoView?.({ block: 'nearest' });
  }, [focusGroup, sections.length]);
  return <nav ref={list} aria-label={t('navigation.chats')} className="lab-bot-roster-list" data-managing={manage ? '' : undefined} data-dragging={dragging ? dragging.kind : undefined}>
    {presentation === 'empty' ? <EmptyState className="lab-bot-empty" icon={<Icon name="chat" size={28} />} title={t('navigation.chatsEmpty')}
      action={onNew ? <Button variant="primary" onClick={onNew}>{t('assistants.startFirst')}</Button> : undefined} />
      : presentation === 'quiet' ? <div className="lab-bot-quiet" data-compact={compact || undefined} aria-hidden="true">{manage ? <div className="lab-bot-quiet-head" /> : null}{[0, 1, 2].map(index => <div key={index} className="lab-bot-quiet-row"><span className="lab-bot-quiet-picture" /><span className="lab-bot-quiet-lines" /></div>)}</div>
      : headings ? sections.map((section, index) => { const key = section.groupId ?? 'default';
        const folded = !!manage?.collapsed.has(key), items = manage ? manage.menu(section, sections) : [];
        const subject: DragSubject | undefined = section.groupId ? { kind: 'group', groupId: section.groupId, title: section.title } : undefined;
        return <section key={key} className="lab-bot-chats lab-chat-group" aria-labelledby={`chat-group-${key}`} data-chat-group={key} data-group-id={section.groupId} data-muted={section.muted || undefined} data-focus={!!section.groupId && focusGroup === section.groupId || undefined}
          data-collapsed={folded || undefined} data-drop={dropAttribute(section, index)} data-dragging={dragging?.kind === 'group' && dragging.groupId === section.groupId ? '' : undefined}>
          <div className="lab-chat-group-head">
            <h2 id={`chat-group-${key}`} className="lab-chat-group-title">
              {manage ? <Button variant="plain" className="lab-chat-group-toggle" aria-expanded={!folded} aria-controls={`${body}-${key}`} onClick={() => manage.onToggle(key)}
                {...(subject ? { onPointerDown: event => drag.begin(subject, event, false) } : {})}><Icon name={folded ? 'chevron-right' : 'chevron-down'} size={14} /><span>{section.title}</span></Button> : <span>{section.title}</span>}
              {section.muted ? <span className="lab-bot-muted" role="img" aria-label={t('navigation.groups.muted')}><Icon name="bell-off" size={13} /></span> : null}</h2>
            {folded && section.unread ? <span className="lab-bot-section-unread" role="img" aria-label={t('assistants.unread')} /> : null}
            {folded ? <span className="lab-chat-group-count" role="img" aria-label={t('navigation.groups.count', { count: section.rows.length })}>{section.rows.length}</span> : null}
            {editing && subject ? <IconButton className="lab-drag-handle" icon="grip" label={t('navigation.groups.handleGroup', { group: section.title })} data-drag-handle=""
              onPointerDown={event => { event.stopPropagation(); drag.begin(subject, event, true); }} onContextMenu={event => event.preventDefault()} /> : null}
            {items.length ? <Menu label={t('assistants.groupActions', { group: section.title })} items={items} /> : null}
          </div>
          <div id={`${body}-${key}`} className="lab-chat-group-body" hidden={folded}>
            {rowsOf(section)}
            {manage && !section.rows.length ? <p className="lab-chat-group-empty">{compact ? t('navigation.groups.emptyPhone') : t('navigation.groups.emptyHere')}</p> : null}
          </div>
        </section>; })
      : <div className="lab-bot-chats">{rowsOf(sections[0]!)}</div>}
    <details className="lab-bot-section lab-bot-other">
      <summary><h2>{t('assistants.other')}</h2></summary>
      {model.other.map(session => { const destination: BotPlace = { kind: 'session', session }; const host = hostName(session.hostId ?? 'local');
        return <ListRow key={sessionKey(session)} className="lab-bot-row" aria-label={`${readableTitle(session.title) || session.nativeSessionId} · ${host} · ${session.providerId}`}
          aria-labelledby={undefined} aria-describedby={undefined} title={<span className="lab-bot-name">{readableTitle(session.title) || session.nativeSessionId}</span>}
          subtitle={`${host} · ${session.providerId}`}
          data-bot-place={botPlaceKey(destination)} selected={place?.kind === 'session' && sessionKey(place.session) === sessionKey(session)} onClick={() => onSelect(destination)} />; })}
      {directoryControls}
    </details>
    {hidden}
    {drag.state ? createPortal(<>
      <div className="lab-roster-ghost" role="presentation" style={{ left: drag.state.x, top: drag.state.y }} data-kind={drag.state.subject.kind}>
        <strong>{drag.state.subject.kind === 'bot' ? drag.state.subject.name : drag.state.subject.title}</strong>
        {drag.state.subject.kind === 'bot' && drag.state.subject.note ? <small>{drag.state.subject.note}</small> : null}
      </div>
      <p className="agent-visually-hidden" role="status">{drag.state.subject.kind === 'bot' ? t('navigation.groups.dragging', { name: drag.state.subject.name }) : t('navigation.groups.draggingGroup', { group: drag.state.subject.title })}</p>
    </>, document.body) : null}
  </nav>;
}
