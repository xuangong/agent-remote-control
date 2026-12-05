import { useState } from 'react';
import type { EndProgramResult } from '@orchardworks/agent-remote-protocol';
import { Notice } from '@orchardworks/agent-client-web/primitives';
import { useTranslate } from '@orchardworks/agent-client-web/react';
import type { HostPairingService, RemoteHost } from './remote-host.js';
import { Button } from '../ui/Button.js';
import { maintenanceWords } from './maintenance-words.js';
import './maintenance.css';

type EndService = Pick<HostPairingService, 'endProgram'>;
type Progress = { state: 'idle' } | { state: 'confirming' } | { state: 'ending' } | { state: 'failed'; message: string };

/** The program as the row shows it: its group key, its name, how many processes, and its figures worded for the reader. */
export interface EndableProgram { key: string; name: string; count: number; cpu: string; memory: string; warns?: 'connection' }

/**
 * "End program" for one program of the machine that is not the Controller's: a destructive action that asks first, in place, naming the program with its process count, CPU and memory and
 * saying that unsaved work may be lost; a program that may carry the owner's connection (a VPN or remote-access program) also says so. The result, which counts what ended, is given to `onEnded`;
 * a refusal is shown in words under the button. The owner alone sees it, and an older Controller shows nothing here (the panel says to update).
 */
export function EndProgram({ host, service, program, onEnded }: { host: RemoteHost; service: EndService; program: EndableProgram; onEnded(result: EndProgramResult): void }) {
  const t = useTranslate();
  const [progress, setProgress] = useState<Progress>({ state: 'idle' });
  const end = service.endProgram?.bind(service);
  if (!end || host.endProgram !== true || host.access === 'shared') return null;
  const run = async () => {
    setProgress({ state: 'ending' });
    try { const result = await end(host.id, program.key); setProgress({ state: 'idle' }); onEnded(result); }
    catch (error) { setProgress({ state: 'failed', message: maintenanceWords(error, t, 'hosts.maintenance.endProgramFailed') }); }
  };
  if (progress.state === 'confirming' || progress.state === 'ending') {
    return <div className="lab-maintenance-confirm" role="group" aria-label={t('hosts.maintenance.endProgramGroup', { name: program.name })}>
      <p>{t('hosts.maintenance.endProgramConfirm', { name: program.name, count: program.count, cpu: program.cpu, memory: program.memory })}</p>
      {program.warns === 'connection' ? <Notice tone="warning">{t('hosts.maintenance.endProgramConnection')}</Notice> : null}
      <div className="lab-maintenance-buttons">
        <Button size="small" variant="destructive" disabled={progress.state === 'ending'} onClick={() => void run()}>{t(progress.state === 'ending' ? 'hosts.maintenance.ending' : 'hosts.maintenance.endProgramNow')}</Button>
        <Button size="small" disabled={progress.state === 'ending'} onClick={() => setProgress({ state: 'idle' })}>{t('hosts.maintenance.endKeep')}</Button>
      </div>
    </div>;
  }
  return <>
    <Button size="small" aria-label={t('hosts.maintenance.endProgramFor', { name: program.name })} onClick={() => setProgress({ state: 'confirming' })}>{t('hosts.maintenance.endProgram')}</Button>
    {progress.state === 'failed' ? <p className="lab-maintenance-note" role="alert">{progress.message}</p> : null}
  </>;
}
