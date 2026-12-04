import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { DiagnosticsBundle, HostActionEntry } from '@orchardworks/agent-remote-protocol';
import { LocaleContext, useTranslate } from '@orchardworks/agent-client-web/react';
import type { MessageKey } from '@orchardworks/agent-client';
import type { HostPairingService, RemoteHost } from '../../kernel/remote-host.js';
import { Button } from '../../ui/Button.js';
import { SettingsBody, SettingsItem, SettingsList, SettingsNote, SettingsSection } from '../../ui/SettingsRow.js';
import { formatReportTime } from './host-figures.js';
import { actionNoteWords, maintenanceWords } from '../../kernel/maintenance-words.js';
import '../../kernel/maintenance.css';

type ActionService = Pick<HostPairingService, 'restartController' | 'machineStatus' | 'diagnosticsBundle' | 'actionHistory'>;

/** How the restart polls for the Controller coming back, and when it gives up. */
export interface RestartTiming { pollMs: number; awayMs: number }
const DEFAULT_TIMING: RestartTiming = { pollMs: 3_000, awayMs: 120_000 };

type Restart = { state: 'idle' } | { state: 'confirming' } | { state: 'sending' } | { state: 'restarting'; startedAt: number } | { state: 'back' } | { state: 'away' } | { state: 'failed'; message: string };

/** Saves bytes as a file the way the browser downloads one. */
export function saveDownload(name: string, bytes: Uint8Array, type = 'application/zip'): void {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type }));
  const link = document.createElement('a');
  link.href = url; link.download = name; link.rel = 'noopener';
  document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
const decode = (base64: string) => Uint8Array.from(atob(base64), character => character.charCodeAt(0));
const kilobytes = (bytes: number) => bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;

/**
 * "Remote actions" on a computer's Maintenance tab: restart the Controller (confirmed in place, then "Restarting…" until the Controller reports a later start, then "Back online")
 * and download a diagnostics bundle, with the small history of what was done on this computer. An older Controller says to update; a refusal is shown in words.
 */
export function HostActions({ host, service, visible, timing = DEFAULT_TIMING, save = saveDownload }: { host: RemoteHost; service: ActionService; visible: boolean; timing?: RestartTiming; save?: typeof saveDownload }) {
  const t = useTranslate();
  const [restart, setRestart] = useState<Restart>({ state: 'idle' });
  const [bundle, setBundle] = useState<{ state: 'idle' } | { state: 'preparing' } | { state: 'saved'; name: string; size: string; shortened: string[] } | { state: 'failed'; message: string }>({ state: 'idle' });
  const [version, setVersion] = useState(0);
  const operation = useRef<string>();
  const owned = host.access !== 'shared';
  const enabled = host.maintenance === true && owned && service.restartController !== undefined;
  const changed = useCallback(() => setVersion(value => value + 1), []);

  useEffect(() => {
    if (restart.state !== 'restarting') return;
    let cancelled = false, reading = false;
    const started = Date.now();
    const check = async () => {
      if (reading || cancelled) return;
      reading = true;
      try {
        const status = await service.machineStatus!(host.id);
        if (!cancelled && status.controller.startedAt > restart.startedAt) { setRestart({ state: 'back' }); changed(); return; }
      } catch { /* The Controller is away; that is what a restart is. */ }
      finally { reading = false; }
      if (!cancelled && Date.now() - started >= timing.awayMs) setRestart({ state: 'away' });
    };
    const timer = setInterval(() => void check(), timing.pollMs);
    return () => { cancelled = true; clearInterval(timer); };
  }, [restart, host.id, service, timing.pollMs, timing.awayMs, changed]);

  if (host.access === 'shared' || !service.restartController) return null;
  const begin = async () => {
    operation.current ??= `restart-${crypto.randomUUID()}`;
    setRestart({ state: 'sending' });
    try { const accepted = await service.restartController!(host.id, operation.current); operation.current = undefined; setRestart({ state: 'restarting', startedAt: accepted.startedAt }); changed(); }
    catch (error) { operation.current = undefined; setRestart({ state: 'failed', message: maintenanceWords(error, t, 'hosts.maintenance.restartAway') }); changed(); }
  };
  const download = async () => {
    setBundle({ state: 'preparing' });
    try {
      const made: DiagnosticsBundle = await service.diagnosticsBundle!(host.id);
      save(made.filename, decode(made.zipBase64));
      setBundle({ state: 'saved', name: made.filename, size: kilobytes(made.bytes), shortened: made.shortened }); changed();
    } catch (error) { setBundle({ state: 'failed', message: maintenanceWords(error, t, 'hosts.maintenance.refusal.bundle_too_large') }); changed(); }
  };
  const busy = restart.state === 'sending' || restart.state === 'restarting';
  return <>
    <SettingsSection title={t('hosts.maintenance.actions')}>
      {host.maintenance !== true ? <SettingsNote>{t('hosts.maintenance.needsUpdate')}</SettingsNote> : null}
      <SettingsBody>
        <div className="lab-maintenance-action" data-action="restart">
          <p className="lab-maintenance-note">{t('hosts.maintenance.restartNote')}</p>
          {restart.state === 'confirming' || restart.state === 'sending' ? <div className="lab-maintenance-confirm" role="group" aria-label={t('hosts.maintenance.restartConfirmGroup')}>
            <p>{t('hosts.maintenance.restartConfirm', { name: host.name })}</p>
            <div className="lab-maintenance-buttons">
              <Button size="small" variant="destructive" disabled={restart.state === 'sending'} onClick={() => void begin()}>{t('hosts.maintenance.restartNow')}</Button>
              <Button size="small" disabled={restart.state === 'sending'} onClick={() => setRestart({ state: 'idle' })}>{t('hosts.maintenance.cancel')}</Button>
            </div>
          </div> : <Button size="small" disabled={!enabled || !host.online || busy} onClick={() => setRestart({ state: 'confirming' })}>{t(restart.state === 'restarting' ? 'hosts.maintenance.restarting' : 'hosts.maintenance.restart')}</Button>}
          {restart.state === 'restarting' ? <p className="lab-maintenance-note" role="status">{t('hosts.maintenance.restarting')}</p> : null}
          {restart.state === 'back' ? <p className="lab-maintenance-note" role="status">{t('hosts.maintenance.restartBack')}</p> : null}
          {restart.state === 'away' ? <p className="lab-maintenance-note" role="alert">{t('hosts.maintenance.restartAway')}</p> : null}
          {restart.state === 'failed' ? <p className="lab-maintenance-note" role="alert">{restart.message}</p> : null}
        </div>
        <div className="lab-maintenance-action" data-action="diagnostics">
          <p className="lab-maintenance-note">{t('hosts.maintenance.diagnosticsNote')}</p>
          <Button size="small" disabled={!enabled || !host.online || bundle.state === 'preparing'} onClick={() => void download()}>{t(bundle.state === 'preparing' ? 'hosts.maintenance.diagnosticsPreparing' : 'hosts.maintenance.diagnostics')}</Button>
          {bundle.state === 'saved' ? <p className="lab-maintenance-note" role="status">{t('hosts.maintenance.diagnosticsSaved', { name: bundle.name, size: bundle.size })}{bundle.shortened.length ? ` ${t('hosts.maintenance.diagnosticsShortened', { files: bundle.shortened.join(', ') })}` : ''}</p> : null}
          {bundle.state === 'failed' ? <p className="lab-maintenance-note" role="alert">{bundle.message}</p> : null}
        </div>
      </SettingsBody>
    </SettingsSection>
    <ActionHistory host={host} service={service} visible={visible && enabled} version={version} />
  </>;
}

/** What was done on this computer by these actions, newest first. */
function ActionHistory({ host, service, visible, version }: { host: RemoteHost; service: Pick<HostPairingService, 'actionHistory'>; visible: boolean; version: number }) {
  const t = useTranslate();
  const locale = useContext(LocaleContext);
  const [entries, setEntries] = useState<HostActionEntry[]>();
  const read = service.actionHistory;
  useEffect(() => {
    if (!visible || !read) return;
    let cancelled = false;
    read.call(service, host.id).then(value => { if (!cancelled) setEntries(value.entries); }, () => undefined);
    return () => { cancelled = true; };
  }, [visible, read, service, host.id, version]);
  if (!visible || !entries) return null;
  return <SettingsSection title={t('hosts.maintenance.history')}>
    {entries.length === 0 ? <SettingsNote>{t('hosts.maintenance.historyNone')}</SettingsNote> : <SettingsList label={t('hosts.maintenance.history')}>
      {entries.map(entry => <SettingsItem key={entry.id} title={t(`hosts.maintenance.action.${entry.action}` as MessageKey)}
        meta={<span className="lab-maintenance-history-meta" data-outcome={entry.outcome}>{formatReportTime(entry.at, locale)} · {t(`hosts.maintenance.outcome.${entry.outcome}` as MessageKey)}</span>}><p className="lab-maintenance-note">{actionNoteWords(entry.note, t)}</p></SettingsItem>)}
    </SettingsList>}
  </SettingsSection>;
}
