import { useState } from 'react';
import type { EndProcessRequest } from '@orchardworks/agent-remote-protocol';
import { useTranslate } from '@orchardworks/agent-client-web/react';
import type { HostPairingService, RemoteHost } from '../../kernel/remote-host.js';
import { Button } from '../../ui/Button.js';
import { maintenanceWords } from './maintenance-words.js';
import './maintenance.css';

type EndService = Pick<HostPairingService, 'endProcess'>;
type Progress = { state: 'idle' } | { state: 'confirming' } | { state: 'ending' } | { state: 'ended'; pid: number } | { state: 'failed'; message: string };

/**
 * "End process" for one native process the Controller started: a button that asks first, in place, then ends it by pid or by session address. Only the Controller's own tracked
 * processes can be named; it refuses any other and the refusal is shown in words. Afterwards the session is released and opening it again resumes it.
 */
export function EndProcess({ host, service, target, name, label, onEnded }: { host: RemoteHost; service: EndService; target: EndProcessRequest; name?: string; label?: string; onEnded?(pid: number): void }) {
  const t = useTranslate();
  const [progress, setProgress] = useState<Progress>({ state: 'idle' });
  const end = service.endProcess?.bind(service);
  if (!end || host.maintenance !== true || host.access === 'shared') return null;
  const run = async () => {
    setProgress({ state: 'ending' });
    try { const result = await end(host.id, target); setProgress({ state: 'ended', pid: result.pid }); onEnded?.(result.pid); }
    catch (error) { setProgress({ state: 'failed', message: maintenanceWords(error, t, 'hosts.maintenance.endFailed') }); }
  };
  if (progress.state === 'ended') return <p className="lab-maintenance-note" role="status">{t('hosts.maintenance.ended', { pid: progress.pid })}</p>;
  if (progress.state === 'confirming' || progress.state === 'ending') {
    return <div className="lab-maintenance-confirm" role="group" aria-label={t('hosts.maintenance.endConfirmGroup')}>
      <p>{name ? t('hosts.maintenance.endConfirm', { name }) : t('hosts.maintenance.endConfirmSession')}</p>
      <div className="lab-maintenance-buttons">
        <Button size="small" variant="destructive" disabled={progress.state === 'ending'} onClick={() => void run()}>{t(progress.state === 'ending' ? 'hosts.maintenance.ending' : 'hosts.maintenance.endNow')}</Button>
        <Button size="small" disabled={progress.state === 'ending'} onClick={() => setProgress({ state: 'idle' })}>{t('hosts.maintenance.endKeep')}</Button>
      </div>
    </div>;
  }
  return <>
    <Button size="small" onClick={() => setProgress({ state: 'confirming' })}>{label ?? t('hosts.maintenance.endProcess')}</Button>
    {progress.state === 'failed' ? <p className="lab-maintenance-note" role="alert">{progress.message}</p> : null}
  </>;
}
