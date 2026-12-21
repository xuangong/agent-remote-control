import { useRef, type ReactNode } from 'react';
import type { SessionFile } from '@orchardworks/agent-client';
import { Sheet } from '@orchardworks/agent-client-web/primitives';
import { useTranslate } from '@orchardworks/agent-client-web/react';
import { Button } from '../../ui/Button.js';
import { useScrolled } from '../../kernel/useScrolled.js';
import type { SubagentState } from '../../kernel/bot-roster.js';
import { DetailRow, DetailsBody, DetailsRows, DetailsSection } from './details-kit.js';
import { RunsOnValue } from '../RunsOn.js';
import { FilesList } from './FilesList.js';
import './assistant.css';

/** The bot a subagent belongs to, as the details name it, and how to get to that bot's conversation. */
export interface SubagentParentRef { readonly name: string; open(): void }

/**
 * The details of a native subagent or of a bot's work session (a sub-session): what it is (a Subagent or Work session tag on its own
 * title), the bot it belongs to with a way back to that bot's conversation, what it is doing, its goal when its bot set one, and the
 * files it changed or shared. Neither is a bot, so none of a bot's parts (role, mission, routines, pause) appear. A panel beside
 * the conversation, or a sheet on a phone.
 */
export function SubagentDetails({ kind = 'subagent', title, parent, state, goal, files, openFile, surface, onClose, hostId, providerId, providerName, settings }: {
  providerId?: string | undefined; providerName?: string | undefined; settings?: ReactNode;
  /** The computer it runs on. */ hostId?: string | undefined;
  kind?: 'subagent' | 'work'; title: string; parent?: SubagentParentRef | undefined; state?: SubagentState | undefined; goal?: string | undefined; files?: readonly SessionFile[] | undefined;
  openFile?: ((file: SessionFile, trigger: HTMLElement) => void) | undefined; surface: 'panel' | 'sheet'; onClose(): void;
}) {
  const t = useTranslate();
  const top = useRef<HTMLDivElement>(null);
  const scrolled = useScrolled(top);
  const word = state && state !== 'unknown' ? t(`assistants.subagentState.${state}`) : undefined;
  const body = <div className="lab-assistant-details-body lab-subagent-details" data-surface={surface}>
    <div ref={top} className="lab-details-top" data-scrolled={scrolled || undefined}>
      <div className="lab-assistant-card" data-details-card>
        <div className="lab-details-identity"><div className="lab-details-identity-text">
          <p className="lab-assistant-card-name" title={title}>{title}</p>
          <p className="lab-assistant-card-role"><span className="lab-subagent-tag" data-kind={kind}>{t(kind === 'work' ? 'assistants.workSession' : 'assistants.subagent')}</span></p>
        </div></div>
      </div>
    </div>
    <div className="lab-details-panel">
      {parent ? <DetailsSection title={t('details.subagent.parent')}><DetailsRows><DetailRow title={parent.name} attrs={{ 'data-subagent-parent': 'true' }} /></DetailsRows>
        <DetailsBody><Button size="small" onClick={parent.open}>{t('details.subagent.openParent')}</Button></DetailsBody></DetailsSection> : null}
      {hostId ? <DetailsSection title={t('hosts.runsOn')}><DetailsBody><span data-runs-on="true"><RunsOnValue hostId={hostId} /></span></DetailsBody></DetailsSection> : null}
      {kind === 'work' && providerId ? <DetailsSection title={t('details.workSession.agent')}>
        <DetailsRows><DetailRow title={providerName && providerName !== providerId ? `${providerName} (${providerId})` : providerId} /></DetailsRows>
      </DetailsSection> : null}
      {kind === 'work' && settings ? <DetailsSection title={t('details.model')}>
        <DetailsBody className="lab-assistant-settings">{settings}</DetailsBody>
        {providerId === 'codex' ? <p className="lab-setting-note">{t('details.workSession.modelTiming')}</p> : null}
      </DetailsSection> : null}
      {word ? <DetailsSection title={t('details.subagent.state')}><DetailsRows><DetailRow title={word} attrs={{ 'data-subagent-state': state! }} /></DetailsRows></DetailsSection> : null}
      {goal ? <DetailsSection title={t('details.workSession.goal')}><DetailsRows><DetailRow title={goal} attrs={{ 'data-work-session-goal': 'true' }} /></DetailsRows></DetailsSection> : null}
      {files ? <DetailsSection title={t('details.files')}><FilesList files={files} {...(openFile ? { onOpen: openFile } : {})} /></DetailsSection> : null}
    </div>
  </div>;
  return surface === 'sheet' ? <Sheet open title={title} detent="large" onClose={onClose}>{body}</Sheet> : body;
}
