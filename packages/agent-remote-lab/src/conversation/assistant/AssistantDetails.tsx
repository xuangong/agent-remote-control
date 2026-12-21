import { useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { PROCESS_MODES, type ProcessMode, type SessionFile } from '@orchardworks/agent-client';
import type { BotPicture, TaskView } from '@orchardworks/agent-remote-protocol';
import type { AvatarMood } from '@orchardworks/agent-client-web/theme';
import { Notice, SegmentedControl, Sheet } from '@orchardworks/agent-client-web/primitives';
import { uninstalledDate } from '@orchardworks/agent-client';
import { LocaleContext, useTranslate, type AnswerSession, type PageView, type WorkLogLine } from '@orchardworks/agent-client-web/react';
import type { MenuEntry } from '../../ui/Menu.js';
import type { ProcessModeChoice } from '../useProcessMode.js';
import type { AssistantUninstalled, AssistantWhere } from './details-host.js';
import { Button } from '../../ui/Button.js';
import { HostUninstallationsContext } from '../../kernel/host-uninstallations.js';
import { useScrolled } from '../../kernel/useScrolled.js';
import { AssistantCard, type CardAction } from './AssistantCard.js';
import { DetailsBody, DetailsSection } from './details-kit.js';
import { StaffList } from './StaffList.js';
import { BotPauseRow } from './BotPauseRow.js';
import { SettingsGroupTitle, SettingsRow } from '../../ui/SettingsRow.js';
import { WhereItWorks } from './WhereItWorks.js';
import { SessionsList, type AssistantSessions } from './SessionsList.js';
import { FilesList } from './FilesList.js';
import { SubSessionsList } from './SubSessionsList.js';
import { BoardList } from './BoardList.js';
import { RoutinesList, type RoutinesChoice } from './RoutinesList.js';
import type { BoardChoice } from './board-model.js';
import { AnsweringList } from './AnsweringList.js';
import { WorkLogList } from './WorkLogList.js';
import { ReviewCard, type ReviewChoice } from './ReviewCard.js';
import { MissionEditor, type MissionChoice, type PersonalityChoice } from './MissionEditor.js';
import { MemoryList, type MemoryChoice } from './MemoryList.js';
import { ChiefPicker, type ChiefChoice } from './ChiefPicker.js';
import { PagesList } from './PagesList.js';
import { StatusLog, type StatusLogChoice } from './StatusLog.js';
import { MoveSection, type MoveChoice } from './MoveDialog.js';
import type { PresenceView } from '../../kernel/bot-presence-view.js';
import { PrimaryControl, type PrimaryChoice } from './PrimaryControl.js';
import './assistant.css';

/** Everything the details show of one assistant; each section shows only when its part is known. */
export interface AssistantRef {
  readonly id: string; readonly picture?: BotPicture; readonly name: string; readonly label?: string; readonly role?: string; readonly mood?: AvatarMood;
  /** Its presence, as the roster and the header say it; the card shows its word and reason. */
  readonly presence?: PresenceView;
  /** Its status log: the presence record and the owner's actions on it. */
  readonly statusLog?: StatusLogChoice;
  /** Moving the bot to another computer, for a standing bot the reader owns. */
  readonly move?: MoveChoice;
  /** The card's one visible action, and the others in its ⋯ menu. */
  readonly action?: CardAction; readonly actions?: readonly MenuEntry[]; readonly setPicture?: (picture: BotPicture) => void;
  /** Stores the assistant's own name; absent where the name cannot be stored. */
  readonly rename?: (name: string) => void;
  readonly where?: AssistantWhere;
  readonly uninstalled?: AssistantUninstalled;
  readonly sessions?: AssistantSessions;
  /** The tasks the session on screen owns. */
  readonly tasks?: readonly TaskView[];
  /** This bot's standing staff, the bots it created. */
  readonly bots?: readonly { botId: string; name: string }[];
  /** A standing bot's board: its plan note and items, which the person may edit. */
  readonly board?: BoardChoice;
  /** A standing bot's routines, which the person sets, pauses, tests and deletes. */
  readonly routines?: RoutinesChoice;
  /** Its self-review: the switch, the model, the last run, and what reviews wrote. */
  readonly review?: ReviewChoice;
  /** The sessions this standing bot has open to answer the person's mentions from other conversations. */
  readonly answering?: readonly AnswerSession[];
  /** What this standing bot's answer sessions answered elsewhere, newest first. */
  readonly workLog?: readonly WorkLogLine[];
  /** This assistant's own process mode; the device's default, notifications and letters are in Settings > Assistants. */
  readonly process?: ProcessModeChoice;
  /** The mission, for an assistant whose bot details the reader may change. */
  readonly mission?: MissionChoice;
  /** The personality line, which the person writes beside the mission. */
  readonly personality?: PersonalityChoice;
  /** The memory, for an assistant whose bot details the reader may change. */
  readonly memory?: MemoryChoice;
  /** Its chief, for a standing bot that the reader may move. */
  readonly chief?: ChiefChoice;
  /** The person's primary bot mark, for a standing bot the reader may mark. */
  readonly primary?: PrimaryChoice;
  /** The pages this standing bot keeps, newest write first. */
  readonly pages?: readonly PageView[];
  readonly settings?: ReactNode;
  readonly files?: readonly SessionFile[];
  readonly openFile?: (file: SessionFile, trigger: HTMLElement) => void;
}

export type DetailsTab = 'now' | 'routines' | 'setup';

/**
 * The details of an assistant, one component for both modes: a sticky header (its card: avatar, name, role and its actions) over three
 * tabs, Now (what it is doing: its board, sub-sessions, sessions, pages, files), Routines (its unattended work) and Setup (what it is and
 * how it works: mission, memory, chief, staff, primary mark, process mode, where it works, model and settings). A tab shows only when
 * it has something; with one tab there is no tab control. A panel beside the conversation or over a window, or a sheet on a phone.
 */
export function AssistantDetails({ assistant, surface, onClose, defaultTab = 'now' }: { assistant: AssistantRef; surface: 'panel' | 'sheet'; onClose(): void; /** The tab shown first. */ defaultTab?: DetailsTab }) {
  const t = useTranslate();
  const locale = useContext(LocaleContext);
  const { openComputers } = useContext(HostUninstallationsContext);
  const top = useRef<HTMLDivElement>(null);
  const scrolled = useScrolled(top);
  const options = PROCESS_MODES.map(mode => ({ value: mode, label: t(`process.${mode}` as const) }));
  const section = (title: string, children: ReactNode, hint?: string) => <DetailsSection key={title} title={title} {...(hint ? { hint } : {})}>{children}</DetailsSection>;
  const gone = assistant.uninstalled;
  const now = [
    gone ? <Notice key="uninstalled" tone="warning" className="lab-uninstalled-notice" title={t('details.uninstalled')}
      action={gone.remove || openComputers ? <span className="lab-notice-actions">{gone.remove ? <Button size="small" onClick={gone.remove}>{t('card.remove')}</Button> : null}{openComputers ? <Button size="small" onClick={openComputers}>{t('client.notice.openComputers')}</Button> : null}</span> : undefined}>
      {gone.at === undefined ? t('details.uninstalled.bodyUndated', { host: gone.host }) : t('details.uninstalled.body', { host: gone.host, date: uninstalledDate(gone.at, locale) })}</Notice> : null,
    assistant.statusLog ? section(t('presence.log.title'), <StatusLog log={assistant.statusLog} {...(assistant.presence ? { presence: assistant.presence } : {})} />) : null,
    assistant.board ? section(t('details.work'), <BoardList key={assistant.id} choice={assistant.board} />) : null,
    assistant.tasks?.length ? section(t('details.subSessions'), <SubSessionsList subSessions={assistant.tasks} />) : null,
    assistant.answering?.length ? section(t('details.answering'), <AnsweringList sessions={assistant.answering} />, t('details.answeringHint')) : null,
    assistant.workLog?.length ? section(t('details.workLog'), <WorkLogList entries={assistant.workLog} />, t('details.workLogHint')) : null,
    assistant.sessions ? section(t('details.sessions'), <SessionsList sessions={assistant.sessions} />) : null,
    assistant.pages?.length ? section(t('details.pages'), <PagesList pages={assistant.pages} />, t('details.pagesHint')) : null,
    assistant.files ? section(t('details.files'), <FilesList files={assistant.files} {...(assistant.openFile ? { onOpen: assistant.openFile } : {})} />) : null,
  ].filter(Boolean);
  const routines = assistant.routines ? [
    assistant.routines.pauseBot ? section(t('routines.unattended.title'), <BotPauseRow routines={assistant.routines} />) : null,
    assistant.review ? section(t('library.review.title'), <ReviewCard review={assistant.review} />) : null,
    <section key="routines" className="lab-setting-section" aria-label={t('routines.details')}><SettingsGroupTitle>{t('routines.details')}</SettingsGroupTitle><RoutinesList choice={assistant.routines} /></section>,
  ].filter(Boolean) : [];
  const setup = [
    assistant.process?.chooseForAssistant ? section(t('process.heading'), <SettingsRow label={t('process.assistant')}>
      <SegmentedControl<ProcessMode> label={t('process.assistant')} options={options} value={assistant.process.mode} onChange={assistant.process.chooseForAssistant} /></SettingsRow>) : null,
    assistant.mission ? section(t('details.mission'), <MissionEditor mission={assistant.mission} {...(assistant.personality ? { personality: assistant.personality } : {})} />) : null,
    assistant.memory ? section(t('details.memory'), <MemoryList memory={assistant.memory} />, t('details.memoryHint')) : null,
    assistant.chief ? section(t('details.chief'), <ChiefPicker chief={assistant.chief} />) : null,
    assistant.bots?.length ? section(t('details.bots'), <StaffList bots={assistant.bots} />) : null,
    assistant.primary ? section(t('details.primary'), <PrimaryControl primary={assistant.primary} />) : null,
    assistant.where ? section(t('details.where'), <WhereItWorks where={assistant.where} />) : null,
    assistant.move ? section(t('move.section'), <MoveSection move={assistant.move} />) : null,
    assistant.settings ? section(t('details.model'), <DetailsBody className="lab-assistant-settings">{assistant.settings}</DetailsBody>) : null,
  ].filter(Boolean);
  const tabs = ([['now', now], ['routines', routines], ['setup', setup]] as const).filter(([, parts]) => parts.length);
  const [chosen, setChosen] = useState<DetailsTab>(defaultTab);
  const [forAssistant, setForAssistant] = useState(assistant.id);
  if (forAssistant !== assistant.id) { setForAssistant(assistant.id); setChosen(defaultTab); }
  const tab = tabs.some(([name]) => name === chosen) ? chosen : tabs[0]?.[0];
  const shown = tabs.find(([name]) => name === tab)?.[1] ?? [];
  const body = <div className="lab-assistant-details-body" data-surface={surface}>
    <div ref={top} className="lab-details-top" data-scrolled={scrolled || undefined}>
      <AssistantCard id={assistant.id} {...(assistant.picture ? { picture: assistant.picture } : {})} name={assistant.name} {...(assistant.label ? { label: assistant.label } : {})}
        {...(assistant.role ? { role: assistant.role } : {})} {...(assistant.mood ? { mood: assistant.mood } : {})} {...(assistant.presence ? { presence: assistant.presence } : {})} {...(assistant.action ? { action: assistant.action } : {})}
        {...(assistant.actions ? { actions: assistant.actions } : {})} {...(assistant.setPicture ? { setPicture: assistant.setPicture } : {})} {...(assistant.rename ? { rename: assistant.rename } : {})} />
      {tabs.length > 1 ? <SegmentedControl<DetailsTab> label={t('details.tabs')} className="lab-details-tabs" value={tab ?? 'now'} onChange={setChosen}
        options={tabs.map(([name]) => ({ value: name, label: t(`details.tab.${name}` as const) }))} /> : null}
    </div>
    <div className="lab-details-panel" data-tab={tab}>{shown}</div>
  </div>;
  return surface === 'sheet' ? <Sheet open title={assistant.name} detent="large" onClose={onClose}>{body}</Sheet> : body;
}
