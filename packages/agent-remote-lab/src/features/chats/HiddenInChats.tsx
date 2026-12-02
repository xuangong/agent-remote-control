import { useId } from 'react';
import type { WindowGroup } from '@orchardworks/agent-remote-protocol';
import { Button } from '@orchardworks/agent-client-web/primitives';
import { useTranslate } from '@orchardworks/agent-client-web/react';
import type { BotRosterModel, BotRow } from '../../kernel/bot-roster.js';
import type { SharedFeedsSnapshot } from '../../kernel/shared-feeds.js';
import { groupSections } from '../../kernel/assistant-groups.js';
import { hiddenInChats } from '../../kernel/hidden-in-chats.js';
import type { BotPlace } from '../../kernel/workbench-mode.js';
import { Icon } from '../../ui/Icon.js';
import { ListRow } from '../../ui/ListRow.js';
import { Menu, type MenuEntry } from '../../ui/Menu.js';
import { BotMember } from './BotRoster.js';
import { useSharedRoster } from './shared-roster.js';
import type { useGroupActions } from './useGroupActions.js';

/**
 * The last section of Chats: the groups and the assistants Chats leaves out, with a way back (Show in Chats). It follows the
 * account's shared feeds on its own, so a frame of them renders this section and not the list above it, and it is absent
 * while nothing is hidden. Open or closed is kept on this device by the caller; a closed section holds no rows, so the list
 * above it is the only one a row of Chats can be found in.
 */
export function HiddenInChats({ model, project, groups, defaultTitle, open, onToggle, actions, hostName, compact, menu, onOpen }: {
  /** The roster as Chats lists it, and its projection with everyone in it (`everyone: true`), which marks what Chats leaves out. */
  model: BotRosterModel; project?(shared: SharedFeedsSnapshot): BotRosterModel; groups: readonly WindowGroup[]; defaultTitle: string;
  open: boolean; onToggle(): void;
  actions: Pick<ReturnType<typeof useGroupActions>, 'showGroup' | 'showAssistant' | 'assistantMenu'>;
  hostName(hostId: string): string; compact: boolean;
  menu?(row: BotRow, anchor: HTMLElement, point?: { x: number; y: number }): void;
  onOpen(place: BotPlace): void;
}) {
  const t = useTranslate();
  const body = useId();
  const roster = useSharedRoster(model, project);
  const sections = groupSections(roster, groups, { order: 'roster', defaultTitle, keepEmpty: true });
  const hidden = hiddenInChats(sections);
  if (!hidden.count) return null;
  const titleOf = new Map(sections.flatMap(section => section.groupId ? [[section.groupId, section.title] as const] : []));
  /** An assistant hidden from Chats shows there again and opens: the same change opening its tile in Chats makes. */
  const openAssistant = async (row: BotRow) => { if (await actions.showAssistant(row)) onOpen({ kind: 'bot', groupId: row.groupId, viewId: row.viewId }); };
  const openGroup = async (groupId: string) => { if (await actions.showGroup(groupId)) onOpen({ kind: 'section', groupId }); };
  const showEntry = (show: () => void): MenuEntry => ({ label: t('navigation.showInChats'), icon: 'chat', onSelect: show });
  return <section className="lab-bot-hidden" aria-labelledby={`${body}-title`} data-open={open || undefined}>
    <div className="lab-hidden-head">
      <h2 id={`${body}-title`} className="lab-hidden-title">
        <Button variant="plain" className="lab-hidden-toggle" aria-expanded={open} aria-controls={`${body}-body`} onClick={onToggle}>
          <Icon name={open ? 'chevron-down' : 'chevron-right'} size={14} /><span>{t('navigation.hidden.title', { count: hidden.count })}</span></Button>
      </h2>
    </div>
    <div id={`${body}-body`} className="lab-hidden-body" hidden={!open}>
      {open ? <>{hidden.groups.map(section => <div key={section.groupId} className="lab-hidden-item" data-hidden-group={section.groupId}>
        <ListRow className="lab-bot-row" title={<strong className="lab-bot-name">{section.title}</strong>} subtitle={t('navigation.groups.count', { count: section.rows.length })}
          leading={<span className="lab-hidden-glyph" aria-hidden="true"><Icon name="folder" size={20} /></span>} onClick={() => void openGroup(section.groupId!)} />
        <Menu label={t('assistants.groupActions', { group: section.title })} items={[showEntry(() => void actions.showGroup(section.groupId!))]} />
      </div>)}
      {hidden.assistants.map(row => {
        const group = titleOf.get(row.groupId);
        return <BotMember key={`${row.groupId}/${row.viewId}`} row={row} current={false} compact={compact} hostName={hostName} onSelect={() => void openAssistant(row)}
          {...(menu ? { menu: (anchor: HTMLElement, point?: { x: number; y: number }) => menu(row, anchor, point) } : {})}
          marks={<>{row.details.asleep ? <span className="lab-bot-role">{t('navigation.resting')}</span> : null}{group ? <span className="lab-bot-label">{group}</span> : null}</>}
          extra={<span className="lab-hidden-actions"><Menu label={t('card.more', { name: row.name })} items={[showEntry(() => void actions.showAssistant(row)), { kind: 'separator' }, ...actions.assistantMenu(row)]} /></span>} />;
      })}</> : null}
    </div>
  </section>;
}
