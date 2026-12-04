import { useRef } from 'react';
import type { SessionFile } from '@orchardworks/agent-client';
import { Sheet } from '@orchardworks/agent-client-web/primitives';
import { useTranslate } from '@orchardworks/agent-client-web/react';
import { Button } from '../../ui/Button.js';
import { useScrolled } from '../../kernel/useScrolled.js';
import type { SubagentState } from '../../kernel/bot-roster.js';
import { DetailRow, DetailsBody, DetailsRows, DetailsSection } from './details-kit.js';
import { FilesList } from './FilesList.js';
import './assistant.css';

/** The bot a subagent belongs to, as the details name it, and how to get to that bot's conversation. */
export interface SubagentParentRef { readonly name: string; open(): void }

/**
 * The details of a native subagent: what it is (a Subagent tag on its own title), the bot it belongs to with a way back to that
 * bot's conversation, what it is doing, and the files it changed or shared. A subagent is not a bot, so none of a bot's parts
 * (role, mission, setup, routines, pause) appear. A panel beside the conversation, or a sheet on a phone.
 */
export function SubagentDetails({ title, parent, state, files, openFile, surface, onClose }: {
  title: string; parent?: SubagentParentRef | undefined; state?: SubagentState | undefined; files?: readonly SessionFile[] | undefined;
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
          <p className="lab-assistant-card-role"><span className="lab-subagent-tag">{t('assistants.subagent')}</span></p>
        </div></div>
      </div>
    </div>
    <div className="lab-details-panel">
      {parent ? <DetailsSection title={t('details.subagent.parent')}><DetailsRows><DetailRow title={parent.name} attrs={{ 'data-subagent-parent': 'true' }} /></DetailsRows>
        <DetailsBody><Button size="small" onClick={parent.open}>{t('details.subagent.openParent')}</Button></DetailsBody></DetailsSection> : null}
      {word ? <DetailsSection title={t('details.subagent.state')}><DetailsRows><DetailRow title={word} attrs={{ 'data-subagent-state': state! }} /></DetailsRows></DetailsSection> : null}
      {files ? <DetailsSection title={t('details.files')}><FilesList files={files} {...(openFile ? { onOpen: openFile } : {})} /></DetailsSection> : null}
    </div>
  </div>;
  return surface === 'sheet' ? <Sheet open title={title} detent="large" onClose={onClose}>{body}</Sheet> : body;
}
