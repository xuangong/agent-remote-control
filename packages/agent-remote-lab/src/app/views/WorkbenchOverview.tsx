import type { ReactNode } from 'react';
import { Button, Disclosure, SegmentedControl } from '@orchardworks/agent-client-web/primitives';
import { useTranslate } from '@orchardworks/agent-client-web/react';
import type { AvatarMood } from '@orchardworks/agent-client-web/theme';
import type { WorkbenchModel, WorkbenchTile } from '../../features/windows/bot-workbench.js';
import { answerTileId } from '../../features/windows/bot-workbench.js';
import type { BotPicture as BotPictureDetails } from '@orchardworks/agent-remote-protocol';
import { BotPicture } from '../../kernel/BotPicture.js';
import { ListRow } from '../../ui/ListRow.js';
import { SettingsSection } from '../../ui/SettingsRow.js';
import { tileStateWords } from './derivedWorkbenchTiles.js';
import '../../features/windows/bot-workbench.css';

interface BotChip { readonly botId: string; readonly name: string }
export type WorkbenchSection = 'sessions' | 'ledger';
const MOODS: Readonly<Record<string, AvatarMood>> = { needs_input: 'needs_you', working: 'working', queued: 'working' };

/**
 * A bot workbench on a phone: a list screen like Chats. A large title with Open in chat, one segmented control (Sessions or Ledger),
 * and under Sessions a row per piece of work, grouped by need with each group's count; the Answers and Ended groups are folded
 * disclosures. A row pushes its conversation full screen and the system Back returns here; nothing here is a tile swiped through.
 */
export function WorkbenchOverview({ name, model, chief, staff, pictureOf, section, ledger, onSection, onOpenTile, onOpenAnswer, onOpenWorkbench, onOpenChat }: {
  name: string; model: WorkbenchModel; chief?: BotChip; staff: readonly BotChip[]; /** A standing bot's stored picture, as Chats draws it. */ pictureOf?(botId: string): BotPictureDetails | undefined; section: WorkbenchSection; ledger: ReactNode;
  onSection(next: WorkbenchSection): void; onOpenTile(id: string): void; onOpenAnswer(id: string): void; onOpenWorkbench(botId: string): void; onOpenChat(): void;
}) {
  const t = useTranslate();
  const live = (state: 'needs_input' | 'working' | 'idle') => model.derived.filter(tile => !tile.ended && (state === 'working' ? tile.state === 'working' || tile.state === 'queued' : tile.state === state));
  // The bot's own conversation is named by the bot, with its session's title beneath; any other row is named by its session.
  const row = (tile: WorkbenchTile) => <li key={tile.id}><ListRow data-tile={tile.id} data-state={tile.state} chevron title={tile.id === model.main?.id ? name : tile.title}
    leading={<BotPicture id={tile.taskId ?? tile.id} picture={tile.id === model.main?.id && model.botId ? pictureOf?.(model.botId) : undefined} size={32} mood={MOODS[tile.state ?? ''] ?? 'idle'} />}
    subtitle={[tile.id === model.main?.id ? tile.title : '', tile.mark ? t('windows.workbench.mine') : '', tile.currentStep ?? tile.lastWork ?? (tile.state ? tileStateWords(tile, t) : '')].filter(Boolean).join(' · ') || undefined}
    onClick={() => onOpenTile(tile.id)} /></li>;
  const group = (title: string, tiles: readonly WorkbenchTile[], counted = true) => tiles.length
    ? <SettingsSection key={title} title={counted ? t('windows.workbench.groupCount', { title, count: tiles.length }) : title}><ul className="lab-workbench-rows">{tiles.map(row)}</ul></SettingsSection> : null;
  const answers = model.answers.filter(item => item.locator);
  const botRows = [...chief ? [chief] : [], ...staff];
  return <div className="lab-workbench-overview" data-bot-workbench-overview={model.botId} aria-label={t('windows.workbench.overview', { name })}>
    <header className="lab-workbench-overview-head"><h2>{name}</h2><Button size="small" onClick={onOpenChat}>{t('windows.workbench.openChat')}</Button></header>
    <SegmentedControl label={t('windows.workbench.sections')} value={section} onChange={onSection}
      options={[{ value: 'sessions', label: t('windows.workbench.sessions') }, { value: 'ledger', label: t('windows.workbench.ledger') }]} />
    {section === 'ledger' ? ledger : <>
      {model.main ? group(t('windows.workbench.main'), [model.main], false) : null}
      {group(t('state.needsYou'), live('needs_input'))}
      {group(t('state.working'), live('working'))}
      {group(t('details.subSessionsIdle'), live('idle'))}
      {group(t('windows.workbench.added'), model.stored)}
      {answers.length ? <Disclosure summary={t('windows.workbench.groupCount', { title: t('windows.workbench.answers'), count: answers.length })} className="lab-workbench-fold">
        <ul className="lab-workbench-rows">{answers.map(item => <li key={item.teamId}><ListRow chevron title={item.conversation} subtitle={t('windows.workbench.answerMeta', { count: item.count })}
          onClick={() => onOpenAnswer(answerTileId(item.teamId))} /></li>)}</ul></Disclosure> : null}
      {model.ended.length ? <Disclosure summary={t('windows.workbench.groupCount', { title: t('details.subSessionsEnded'), count: model.ended.length })} className="lab-workbench-fold">
        <ul className="lab-workbench-rows">{model.ended.map(row)}</ul></Disclosure> : null}
      {botRows.length ? <SettingsSection title={t('windows.workbench.staff')}><ul className="lab-workbench-rows">{botRows.map(bot => <li key={bot.botId}>
        <ListRow chevron title={bot === chief ? t('windows.workbench.chief', { name: bot.name }) : bot.name} leading={<BotPicture id={bot.botId} picture={pictureOf?.(bot.botId)} size={32} />} onClick={() => onOpenWorkbench(bot.botId)} /></li>)}</ul></SettingsSection> : null}
    </>}
  </div>;
}
