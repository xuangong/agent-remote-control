import { useContext, useState } from 'react';
import { lowMemory, type MachineProcess, type MachineStatus } from '@orchardworks/agent-remote-protocol';
import { LocaleContext, useTranslate } from '@orchardworks/agent-client-web/react';
import type { HostPairingService, RemoteHost } from '../../kernel/remote-host.js';
import { Button } from '../../ui/Button.js';
import { SettingsBody, SettingsItem, SettingsList, SettingsNote, SettingsRow, SettingsSection } from '../../ui/SettingsRow.js';
import { EndProcess } from '../../kernel/EndProcess.js';
import { formatBytes, processBytes } from './host-figures.js';
import { spanWords } from '../../kernel/maintenance-words.js';
import { useMachineStatus } from './use-machine-status.js';
import '../../kernel/maintenance.css';

type PanelService = Pick<HostPairingService, 'machineStatus' | 'endProcess'>;

/**
 * "Machine now" on a computer's Overview: load, memory with a warning under 10% free, swap, disks, uptime and the Controller, then the Controller and each native process it
 * started with an End process action, and a line for everything else that never names it. A refresh button reads again. An older Controller says to update.
 */
export function MachineStatusPanel({ host, service, visible }: { host: RemoteHost; service: PanelService; visible: boolean }) {
  const t = useTranslate();
  const reading = useMachineStatus(host, service, visible);
  const [ended, setEnded] = useState<number>();
  if (host.access === 'shared' || !service.machineStatus) return null;
  const title = t('hosts.maintenance.title');
  if (!host.online) return null;
  if (host.maintenance !== true) return <SettingsSection title={title}><SettingsNote>{t('hosts.maintenance.needsUpdate')}</SettingsNote></SettingsSection>;
  const { status } = reading;
  return <SettingsSection title={title}>
    <SettingsBody>
      <div className="lab-maintenance-bar">
        <Button size="small" disabled={reading.loading} onClick={reading.refresh}>{t(reading.loading ? 'hosts.maintenance.refreshing' : 'hosts.maintenance.refresh')}</Button>
      </div>
    </SettingsBody>
    {reading.error ? <SettingsNote><span role="status">{reading.error}</span></SettingsNote> : null}
    {ended !== undefined ? <SettingsNote><span role="status">{t('hosts.maintenance.ended', { pid: ended })}</span></SettingsNote> : null}
    {status ? <StatusFigures host={host} service={service} status={status} onEnded={pid => { setEnded(pid); reading.reload(); }} /> : null}
  </SettingsSection>;
}

function StatusFigures({ host, service, status, onEnded }: { host: RemoteHost; service: PanelService; status: MachineStatus; onEnded(pid: number): void }) {
  const t = useTranslate();
  const locale = useContext(LocaleContext);
  const low = lowMemory(status), freePercent = status.memory.total ? Math.round(status.memory.free / status.memory.total * 100) : 0;
  const number = (value: number) => value.toFixed(value >= 10 ? 1 : 2);
  const disk = (kind: 'home' | 'state') => status.disks.find(item => item.kind === kind);
  return <>
    {low ? <SettingsNote tone="warning">{t('hosts.maintenance.lowMemory', { percent: freePercent })}</SettingsNote> : null}
    <div className="lab-maintenance-figures" role="group" aria-label={t('hosts.maintenance.title')}>
      {status.load ? <SettingsRow label={t('hosts.maintenance.load')}><span className="lab-maintenance-value" translate="no">{t('hosts.maintenance.loadValue', { one: number(status.load[0]), five: number(status.load[1]), fifteen: number(status.load[2]), count: status.cpus })}</span></SettingsRow> : null}
      <SettingsRow label={t('hosts.maintenance.memory')}><span className="lab-maintenance-value" data-warning={low || undefined}>{t('hosts.maintenance.memoryValue', { used: formatBytes(status.memory.used), free: formatBytes(status.memory.free), percent: freePercent })}</span></SettingsRow>
      {status.swap ? <SettingsRow label={t('hosts.maintenance.swap')}><span className="lab-maintenance-value">{t('hosts.maintenance.swapValue', { used: formatBytes(status.swap.used), total: formatBytes(status.swap.total) })}</span></SettingsRow> : null}
      {(['home', 'state'] as const).map(kind => disk(kind) ? <SettingsRow key={kind} label={t(kind === 'home' ? 'hosts.maintenance.diskHome' : 'hosts.maintenance.diskState')}>
        <span className="lab-maintenance-value">{t('hosts.maintenance.diskValue', { free: formatBytes(disk(kind)!.free), total: formatBytes(disk(kind)!.total) })}</span></SettingsRow> : null)}
      <SettingsRow label={t('hosts.maintenance.uptime')}><span className="lab-maintenance-value">{spanWords(status.uptime * 1000, locale)}</span></SettingsRow>
      <SettingsRow label={t('hosts.maintenance.controller')}><span className="lab-maintenance-value" translate="no">{status.controller.version
        ? t('hosts.maintenance.controllerValue', { version: status.controller.version, memory: processBytes(status.controller.rss) }) : t('hosts.maintenance.controllerUnversioned', { memory: processBytes(status.controller.rss) })}</span></SettingsRow>
    </div>
    <SettingsList label={t('hosts.maintenance.processes')}>
      {status.processes.map(process => <ProcessItem key={process.pid} host={host} service={service} process={process} now={status.sampledAt} locale={locale} onEnded={onEnded} />)}
    </SettingsList>
    <SettingsNote>{t('hosts.maintenance.others', { count: status.others.count, memory: processBytes(status.others.rss) })}</SettingsNote>
  </>;
}

function ProcessItem({ host, service, process, locale, onEnded }: { host: RemoteHost; service: PanelService; process: MachineProcess; now: number; locale: string; onEnded(pid: number): void }) {
  const t = useTranslate();
  const name = process.kind === 'controller' ? t('hosts.maintenance.processController') : process.title || host.providers?.find(provider => provider.providerId === process.providerId)?.displayName || process.providerId || String(process.pid);
  const figures = t('hosts.maintenance.processFigures', { memory: processBytes(process.rss), cpu: Math.round(process.cpu * 100), age: process.ageMs === undefined ? '–' : spanWords(process.ageMs, locale) });
  return <SettingsItem title={<span translate="no">{name}</span>} meta={<><span translate="no">{process.pid}{process.providerId ? ` · ${process.providerId}` : ''}</span> · {figures}</>}
    actions={process.endable ? <EndProcess host={host} service={service} target={{ pid: process.pid }} name={name} onEnded={onEnded} /> : null} />;
}
