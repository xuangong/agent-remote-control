import { useId } from 'react';
import { Button, Dialog, Field, Notice, TextInput } from '@orchardworks/agent-client-web/primitives';
import { useTranslate } from '@orchardworks/agent-client-web/react';
import './session-use.css';

export type SessionUsePhase = 'confirm' | 'working' | 'held' | 'failed';

/** Asks before a session link changes anything: the session, what would be made of it, and the terminal that may still hold it. */
export function SessionUseDialog({ title, providerId, name, phase, failure, onName, onConfirm, onTakeOver, onCancel }: {
  title: string;
  providerId: string;
  name: string;
  phase: SessionUsePhase;
  failure?: string;
  onName(value: string): void;
  onConfirm(): void;
  onTakeOver(): void;
  onCancel(): void;
}) {
  const t = useTranslate();
  const form = useId();
  const working = phase === 'working';
  return <Dialog open title={phase === 'held' ? t('sessions.use.heldTitle') : t('sessions.use.botTitle', { title })} onClose={() => { if (!working) onCancel(); }} footer={<>
      <Button variant="plain" disabled={working} onClick={onCancel}>{t('sessions.use.cancel')}</Button>
      <Button type="submit" form={form} variant="primary" disabled={working}>{phase === 'held' ? t('sessions.use.takeOver') : t('sessions.use.confirmBot')}</Button>
    </>}>
    <form id={form} className="lab-session-use-body" aria-label={t('sessions.use.label')} onSubmit={event => { event.preventDefault(); if (phase === 'held') onTakeOver(); else if (!working) onConfirm(); }}>
      {phase === 'held'
        ? <Notice tone="warning">{t('sessions.use.held', { provider: providerId })}</Notice>
        : <>
          <p className="lab-session-use-text">{t('sessions.use.botBody')}</p>
          <Field label={t('sessions.use.nameLabel')}><TextInput value={name} maxLength={60} disabled={working} onChange={event => onName(event.target.value)} autoComplete="off" /></Field>
        </>}
      {working ? <p className="lab-session-use-text" role="status">{t('sessions.use.working')}</p> : null}
      {failure ? <Notice tone="danger">{failure}</Notice> : null}
    </form>
  </Dialog>;
}
