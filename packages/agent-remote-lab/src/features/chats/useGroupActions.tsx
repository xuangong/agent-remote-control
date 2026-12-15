import { useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { appendedRank } from '../../kernel/bot-roster.js';
import { botViews, type WindowGroup, type WindowGroupOperation } from '@orchardworks/agent-remote-protocol';
import { errorWords, type MessageKey } from '@orchardworks/agent-client';
import { useTranslate } from '@orchardworks/agent-client-web/react';
import type { useWindowWorkspace } from '../windows/useWindowWorkspace.js';
import type { BotRow } from '../../kernel/bot-roster.js';
import { applyMoveSteps, isPersonalGroup, orderedGroups, placeGroup, planDelete, planMove, rankInPlace, reorderGroup, teamMove, type AssistantPlace, type GroupNotifications, type GroupRankChange, type GroupSection } from '../../kernel/assistant-groups.js';
import { appearanceChoices, showAssistantOperation } from '../../kernel/group-appearance.js';
import { useAssistantNames } from '../../kernel/names-context.js';
import type { MenuEntry } from '../../ui/Menu.js';
import { chatMenu, type ChatMenuItem } from '../../kernel/context-menus.js';
import { SharedFeedsContext } from '../../kernel/shared-feeds.js';
import { LazyAddAssistantsSheet, LazyDeleteGroupSheet, LazyGroupNameSheet, LazyGroupNotificationsSheet, LazyMoveToGroupSheet } from './lazy-bot-sheets.js';

type Workspace = Pick<ReturnType<typeof useWindowWorkspace>, 'groups' | 'readGroup' | 'operateGroup' | 'rename' | 'createGroup' | 'moveAssistant' | 'deleteGroup'>;
type Open =
  | { kind: 'new' }
  | { kind: 'rename'; groupId: string; title: string }
  | { kind: 'notifications'; groupId: string; title: string }
  | { kind: 'add'; groupId: string; title: string }
  | { kind: 'delete'; groupId: string; title: string }
  | { kind: 'renameDefault' }
  | { kind: 'move'; row: BotRow }
  | { kind: 'renameAssistant'; row: BotRow };

/**
 * The group operations of the Chats sidebar and of an assistant's card (I5): Mark read, New group, Rename, Mute, Notifications, Move
 * up and down, Add assistants; and for an assistant Mark read or unread, Pin, Mute, Move to group and Remove from group. Every change is a group
 * operation or a move the rules in `assistant-groups` plan, shared by every device. `onMoved` follows an assistant that moved.
 */
export function useGroupActions({ workspace, defaultTitle, onMoved, defaultName, onNewAssistant, keepPlace }: { workspace: Workspace; defaultTitle: string; onMoved?(from: AssistantPlace, to: AssistantPlace): void;
  /** Keeps the list where the reader left it while a change settles (`useScrollHold`). */
  keepPlace?<T>(task: () => Promise<T>): Promise<T>;
  /** Starts an assistant in a group: the group's menu offers it. */
  onNewAssistant?(groupId: string): void;
  /** The default group's name on this device, and how this device renames it; without it the default group has no menu. */
  defaultName?: { rename(name: string): void } }) {
  const t = useTranslate();
  const names = useAssistantNames();
  const feeds = useContext(SharedFeedsContext);
  /** Marks chats read (their latest reply seen, the mark as unread cleared) or one unread, for every device at once. */
  const markRead = (rows: readonly BotRow[]) => feeds?.markChats(rows.filter(row => row.unread).map(row => row.readPlace));
  const [open, setOpen] = useState<Open>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);

  async function run(task: () => Promise<unknown>, failure: MessageKey): Promise<boolean> {
    setBusy(true); setError(undefined); setNotice(undefined);
    try { await (keepPlace ? keepPlace(task) : task()); return true; }
    catch (reason) { if (mounted.current) setError(errorWords(reason, t, failure)); return false; }
    finally { if (mounted.current) setBusy(false); }
  }
  /** The operation on a group that needs a section first, which a group formed in Window mode gains in the same change. */
  const asSection = (groupId: string, operation: WindowGroupOperation): WindowGroupOperation => workspace.readGroup(groupId)?.bots ? operation
    : { type: 'batch', operations: [{ type: 'bots.add', rank: rankInPlace(workspace.groups, groupId) }, ...(operation.type === 'batch' ? operation.operations : [operation])] };
  const settings = (groupId: string, next: { muted: boolean; notifications: GroupNotifications }) => run(() => workspace.operateGroup(groupId,
    asSection(groupId, { type: 'section.settings', ...(next.muted ? { muted: true as const } : {}), ...(next.notifications === 'needs_you' ? { notifications: 'needs_you' as const } : {}) })), 'navigation.groups.failed');
  const groupSettings = (groupId: string) => {
    const bots = workspace.readGroup(groupId)?.bots;
    return { muted: !!bots?.muted, notifications: bots?.notifications === 'needs_you' ? 'needs_you' as const : 'all' as const };
  };
  /** The groups people made, as Chats lists them, where a group moves up or down. */
  const listed = (sections: readonly GroupSection[]) => sections.flatMap(section => { const group = section.groupId ? workspace.readGroup(section.groupId) : undefined; return group ? [group] : []; });

  /** A reorder's rank changes, one group at a time. */
  const reorder = (changes: readonly GroupRankChange[]) => run(async () => { for (const change of changes) await workspace.operateGroup(change.groupId, change.operation); }, 'navigation.groups.failed');
  /** Where the group shows: Window mode and Chats, each of which it can leave while the other keeps it. */
  function appearanceEntries(groupId: string): MenuEntry[] {
    const group = workspace.readGroup(groupId);
    if (!group) return [];
    return appearanceChoices(group, rankInPlace(workspace.groups, groupId)).map((choice): MenuEntry => {
      const onSelect = () => void run(() => workspace.operateGroup(groupId, choice.operation), 'navigation.groups.failed');
      if (choice.place === 'window') return { label: t(choice.shown ? 'navigation.hideInWindow' : 'navigation.showInWindow'), icon: choice.shown ? 'eye-off' : 'sidebar', disabled: choice.disabled, onSelect };
      return { label: t(choice.shown ? 'navigation.hideInBot' : 'navigation.showInChats'), icon: choice.shown ? 'eye-off' : 'chat', disabled: choice.disabled, onSelect };
    });
  }
  /** A group hidden in Chats shows there again. */
  const showGroup = (groupId: string) => {
    const group = workspace.readGroup(groupId);
    const operation = group && appearanceChoices(group, rankInPlace(workspace.groups, groupId)).find(choice => choice.place === 'chats' && !choice.shown)?.operation;
    return operation ? run(() => workspace.operateGroup(groupId, operation), 'navigation.groups.failed') : Promise.resolve(true);
  };
  /** An assistant hidden in Chats, or in a group hidden there, shows again: the change that opening its tile in Chats makes. */
  const showAssistant = (row: Pick<BotRow, 'groupId' | 'viewId'>) => {
    const group = workspace.readGroup(row.groupId);
    const operation = group && showAssistantOperation(group, row.viewId, rankInPlace(workspace.groups, row.groupId));
    return operation ? run(() => workspace.operateGroup(row.groupId, operation), 'navigation.botActions.failed') : Promise.resolve(true);
  };
  function groupMenu(section: GroupSection, sections: readonly GroupSection[]): MenuEntry[] {
    const groupId = section.groupId;
    // A group with an unread chat marks them all read, as an IM app's folder does.
    const read: MenuEntry[] = feeds && section.rows.some(row => row.unread) ? [{ label: t('navigation.groups.markRead'), icon: 'check', onSelect: () => markRead(section.rows) }] : [];
    if (!groupId) return [...read, ...defaultName ? [{ label: t('navigation.groups.rename'), icon: 'pencil' as const, onSelect: () => setOpen({ kind: 'renameDefault' }) }] : []];
    const current = groupSettings(groupId), ordered = listed(sections);
    const up = reorderGroup(workspace.groups, ordered, groupId, -1), down = reorderGroup(workspace.groups, ordered, groupId, 1);
    return [
      ...read,
      ...onNewAssistant ? [{ label: t('navigation.groups.newAssistant'), icon: 'plus' as const, onSelect: () => onNewAssistant(groupId) }] : [],
      { label: t('navigation.groups.add'), icon: 'plus', onSelect: () => setOpen({ kind: 'add', groupId, title: section.title }) },
      { label: t('navigation.groups.rename'), icon: 'pencil', onSelect: () => setOpen({ kind: 'rename', groupId, title: section.title }) },
      current.muted ? { label: t('navigation.groups.unmute'), icon: 'bell', onSelect: () => void settings(groupId, { ...current, muted: false }) }
        : { label: t('navigation.groups.mute'), icon: 'bell-off', onSelect: () => void settings(groupId, { ...current, muted: true }) },
      { label: t('navigation.groups.notifications'), icon: 'bell', onSelect: () => setOpen({ kind: 'notifications', groupId, title: section.title }) },
      { label: t('navigation.groups.moveUp'), icon: 'arrow-up', disabled: !up, onSelect: () => { if (up) void reorder(up); } },
      { label: t('navigation.groups.moveDown'), icon: 'arrow-down', disabled: !down, onSelect: () => { if (down) void reorder(down); } },
      { kind: 'separator' },
      ...appearanceEntries(groupId),
      { kind: 'separator' },
      // A group with assistants asks first; they move to the default group, so deleting never takes an assistant away.
      { label: t('navigation.groups.delete'), icon: 'trash', destructive: true,
        onSelect: () => { if (workspace.readGroup(groupId)?.window.views.length) setOpen({ kind: 'delete', groupId, title: section.title }); else void run(() => workspace.deleteGroup(groupId), 'navigation.groups.failed'); } },
    ];
  }

  /** Replaces a bot's details on every device; a group formed in Window mode becomes a section in the same change. */
  function details(row: Pick<BotRow, 'groupId' | 'viewId'>, change: (details: NonNullable<BotRow['details']>) => BotRow['details']) {
    const current = workspace.readGroup(row.groupId)?.bots?.members[row.viewId] ?? {};
    return run(() => workspace.operateGroup(row.groupId, asSection(row.groupId, { type: 'bot.update', viewId: row.viewId, details: change(current) })), 'navigation.botActions.failed');
  }
  const without = (value: BotRow['details'], key: 'pinned' | 'muted') => { const { [key]: _removed, ...rest } = value; return rest; };
  /** The group an assistant is in, as people see it: absent for the default group. */
  const groupOf = (row: Pick<BotRow, 'groupId'>) => { const group = workspace.readGroup(row.groupId); return group && !isPersonalGroup(group) ? group : undefined; };

  /** What moves with an assistant on a team: the whole team, named by its top chief. */
  const teamOf = (row: Pick<BotRow, 'groupId' | 'viewId'>, groups: readonly WindowGroup[] = workspace.groups) => teamMove(groups, { groupId: row.groupId, viewId: row.viewId }, names);
  /** `also` are groups the catalog does not list yet, such as the one a move creates. */
  async function move(row: BotRow, target: string | undefined, also: readonly WindowGroup[] = []) {
    const groups = [...workspace.groups, ...also], team = teamOf(row, groups);
    const plan = planMove(groups, { groupId: row.groupId, viewId: row.viewId }, target, { names, newId: () => crypto.randomUUID() });
    if ('refused' in plan) { setError(t(`navigation.groups.refused.${plan.refused}`)); return false; }
    if (!plan.steps.length) return true;
    const title = target ? groups.find(group => group.window.id === target)?.window.title ?? defaultTitle : defaultTitle;
    if (!await run(() => workspace.moveAssistant(plan.steps), 'navigation.groups.moveFailed')) return false;
    if (mounted.current) setNotice(team ? t('navigation.groups.movedTeam', { chief: team.chief, count: team.size, group: title }) : t('navigation.groups.moved', { name: row.name, group: title }));
    onMoved?.({ groupId: row.groupId, viewId: row.viewId }, plan.place);
    return true;
  }
  /** Creates a group and moves the assistant into it, in one step. */
  async function moveToNew(row: BotRow, title: string) {
    let created: WindowGroup | undefined;
    if (!await run(async () => {
      const id = await workspace.createGroup(title);
      created = { window: { schemaVersion: 3, id, revision: 0, title, selectedPrimaryViewId: null, selectedViewId: null, views: [] }, bots: { rank: appendedRank(workspace.groups), members: {} } };
    }, 'navigation.groups.failed')) return false;
    return move(row, created!.window.id, [created!]);
  }
  /** Moves a group's assistants to the default group, a team together, and deletes the group. */
  async function removeGroup(groupId: string) {
    const plan = planDelete(workspace.groups, groupId, { names, newId: () => crypto.randomUUID() });
    if ('refused' in plan) { setError(t(`navigation.groups.refused.${plan.refused}`)); return false; }
    const before = workspace.groups, after = applyMoveSteps(before, plan.steps), source = before.find(group => group.window.id === groupId);
    if (!await run(async () => { await workspace.moveAssistant(plan.steps); await workspace.deleteGroup(groupId); }, 'navigation.groups.failed')) return false;
    // An assistant that was open follows its move to the default group.
    for (const view of source ? botViews(source) : []) {
      const home = after.find(group => group.window.id !== groupId && group.window.views.some(item => item.id === view.id && item.binding?.nativeSessionId === view.binding.nativeSessionId));
      if (home) onMoved?.({ groupId, viewId: view.id }, { groupId: home.window.id, viewId: view.id });
    }
    return true;
  }
  /** Puts a group at an index among the groups people made (a drag), or does nothing where it already is. */
  const place = (groupId: string, index: number) => { const changes = placeGroup(workspace.groups, orderedGroups(workspace.groups), groupId, index); return changes?.length ? reorder(changes) : Promise.resolve(!!changes); };

  /**
   * An assistant's own entries, as the chat menu rule orders them (kernel/context-menus.ts): Pin to top, Mute, Rename…, Move to
   * group… and, in a group people made, Remove from it. A Side and a Team or Support member (they have a role) stay where they
   * are. The details card renames by its name, so its menu leaves Rename… out (`rename: false`).
   */
  function assistantMenu(row: BotRow, { rename = true, open: onScreen = false }: { rename?: boolean; /** The chat is open on screen. */ open?: boolean } = {}): MenuEntry[] {
    const group = groupOf(row);
    const entry = (item: ChatMenuItem): MenuEntry => {
      switch (item) {
        case 'markRead': return { label: t('card.markRead'), icon: 'check', onSelect: () => markRead([row]) };
        case 'markUnread': return { label: t('card.markUnread'), icon: 'chat', onSelect: () => feeds?.markChats([row.readPlace], { unread: true }) };
        case 'pin': return { label: t('card.pinTop'), icon: 'pin', onSelect: () => void details(row, current => ({ ...current, pinned: true })) };
        case 'unpin': return { label: t('card.unpin'), icon: 'pin', onSelect: () => void details(row, current => without(current, 'pinned')) };
        case 'mute': return { label: t('card.mute'), icon: 'bell-off', onSelect: () => void details(row, current => ({ ...current, muted: true })) };
        case 'unmute': return { label: t('card.unmute'), icon: 'bell', onSelect: () => void details(row, current => without(current, 'muted')) };
        case 'rename': return { label: t('card.renameMenu'), icon: 'pencil', onSelect: () => setOpen({ kind: 'renameAssistant', row }) };
        case 'move': return { label: t('card.moveTo'), icon: 'folder', onSelect: () => setOpen({ kind: 'move', row }) };
        case 'leaveGroup': return { label: t('card.removeFromGroup', { group: group?.window.title ?? defaultTitle }), icon: 'folder', onSelect: () => void move(row, undefined) };
      }
    };
    return chatMenu({ pinned: !!row.details.pinned, muted: !!row.details.muted, movable: !row.role, grouped: !!group,
      ...(feeds ? { read: onScreen ? 'open' as const : row.unread ? 'unread' as const : 'read' as const } : {}) })
      .filter(item => rename || item !== 'rename').map(entry);
  }

  const close = () => { if (!busy) { setOpen(undefined); setError(undefined); } };
  /** The sheets, given every assistant (for Add assistants). */
  function sheets(everyone: readonly BotRow[]): ReactNode {
    if (!open) return null;
    if (open.kind === 'new') return <LazyGroupNameSheet title={t('navigation.groups.new')} busy={busy} error={error} onClose={close}
      onSave={name => void run(() => workspace.createGroup(name), 'navigation.groups.failed').then(done => { if (done && mounted.current) setOpen(undefined); })} />;
    if (open.kind === 'rename') return <LazyGroupNameSheet title={t('navigation.groups.renameTitle', { group: open.title })} initial={open.title} busy={busy} error={error} onClose={close}
      onSave={name => void run(async () => { await (await workspace.rename(open.groupId, name)).saved; }, 'navigation.groups.failed').then(done => { if (done && mounted.current) setOpen(undefined); })} />;
    if (open.kind === 'notifications') return <LazyGroupNotificationsSheet group={open.title} {...groupSettings(open.groupId)} busy={busy} error={error} onClose={close}
      onChange={next => void settings(open.groupId, next)} />;
    if (open.kind === 'add') return <LazyAddAssistantsSheet group={open.title} busy={busy} error={error} onClose={close}
      candidates={everyone.filter(row => row.groupId !== open.groupId && !row.role)}
      groupTitle={row => groupOf(row)?.window.title ?? defaultTitle} onAdd={row => void move(row, open.groupId)} />;
    if (open.kind === 'delete') return <LazyDeleteGroupSheet group={open.title} defaultTitle={defaultTitle} busy={busy} error={error} onClose={close}
      onDelete={() => void removeGroup(open.groupId).then(done => { if (done && mounted.current) setOpen(undefined); })} />;
    if (open.kind === 'renameDefault') return <LazyGroupNameSheet title={t('navigation.groups.renameTitle', { group: defaultTitle })} initial={defaultTitle} busy={busy} error={error} onClose={close}
      onSave={name => { defaultName?.rename(name); setOpen(undefined); }} />;
    if (open.kind === 'renameAssistant') return <LazyGroupNameSheet title={t('card.renameTitle', { name: open.row.name })} field={t('card.name')} placeholder={open.row.name}
      initial={open.row.name} busy={busy} error={error} onClose={close}
      onSave={name => void details(open.row, current => ({ ...current, name })).then(done => { if (done && mounted.current) setOpen(undefined); })} />;
    const row = open.row, here = groupOf(row)?.window.id;
    const team = teamOf(row);
    return <LazyMoveToGroupSheet name={row.name} {...(here ? { current: here } : {})} {...(team ? { note: t('navigation.groups.teamNote', { chief: team.chief, count: team.size }) } : {})} busy={busy} error={error} onClose={close}
      onCreate={title => void moveToNew(row, title).then(done => { if (done && mounted.current) setOpen(undefined); })}
      choices={[...orderedGroups(workspace.groups).map(group => ({ id: group.window.id, title: group.window.title })), { title: defaultTitle }]}
      onMove={target => void move(row, target).then(done => { if (done && mounted.current) setOpen(undefined); })} />;
  }
  return { groupMenu, assistantMenu, markRead, sheets, showGroup, showAssistant, newGroup: () => setOpen({ kind: 'new' }), move, place, teamNote: (row: BotRow) => { const team = teamOf(row); return team ? t('navigation.groups.teamMove', { chief: team.chief, count: team.size }) : undefined; }, busy, error, notice, clear: () => { setError(undefined); setNotice(undefined); } };
}
