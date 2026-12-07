import { useContext, useMemo, useRef, useState } from 'react';
import { heavyLoad, lowMemory, type EndProgramResult, type MachineStatus } from '@orchardworks/agent-remote-protocol';
import { LocaleContext, useTranslate } from '@orchardworks/agent-client-web/react';
import type { MessageKey } from '@orchardworks/agent-client';
import type { HostPairingService, RemoteHost } from '../../kernel/remote-host.js';
import { Button } from '../../ui/Button.js';
import { SettingsBody, SettingsNote, SettingsSection } from '../../ui/SettingsRow.js';
import { EndProcess } from '../../kernel/EndProcess.js';
import { EndProgram } from '../../kernel/EndProgram.js';
import { formatBytes, processBytes, usageText } from './host-figures.js';
import { spanWords } from '../../kernel/maintenance-words.js';
import { MachineChart } from './MachineChart.js';
import { residentWords } from './resident-words.js';
import { remainderOf, remainderSeries, seriesOf, shownRows, stableOrder, viewRows, type SortMetric, type ViewRow } from './machine-view.js';
import { useMachineStatus } from './use-machine-status.js';
import '../../kernel/maintenance.css';

type PanelService = Pick<HostPairingService, 'machineStatus' | 'endProcess' | 'endProgram'>;

/**
 * "What uses this machine" on a computer's Overview, live while watched: the machine's CPU and memory as a large number and a curve of the last two minutes, then one list whose rows add up to
 * both meters: the Controller, each session it runs (with End process), the programs on the machine by name, and a last row for the remainder. Each row has its own CPU curve; the column
 * headers sort by CPU or memory, and the order holds still between samples unless a row is clearly ahead. A program outside the Controller that the Controller would take has End program (confirmed in place, owner only), and its result says how many
 * processes ended; the others have only a hint to handle them on that computer. An older Controller says to update.
 */
export function MachineStatusPanel({ host, service, visible }: { host: RemoteHost; service: PanelService; visible: boolean }) {
  const t = useTranslate();
  const reading = useMachineStatus(host, service, visible);
  const [ended, setEnded] = useState<number>();
  const [programEnded, setProgramEnded] = useState<EndProgramResult>();
  if (host.access === 'shared' || !service.machineStatus) return null;
  const title = t('hosts.processes');
  if (!host.online) return null;
  // An older Controller keeps the status cards' own process list; the Maintenance tab says to update it.
  if (host.maintenance !== true) return null;
  const { status } = reading;
  return <SettingsSection title={title}>
    {reading.error ? <SettingsNote><span role="status">{reading.error}</span></SettingsNote> : null}
    {ended !== undefined ? <SettingsNote><span role="status">{t('hosts.maintenance.ended', { pid: ended })}</span></SettingsNote> : null}
    {programEnded ? <SettingsNote><span role="status">{t('hosts.maintenance.endProgramResult', { name: programEnded.name, count: programEnded.processes, ended: programEnded.stopped + programEnded.forced, forced: programEnded.forced,
      gone: programEnded.gone, refused: programEnded.refused, survived: programEnded.survived })}</span></SettingsNote> : null}
    {status ? <Figures host={host} service={service} status={status} onEnded={pid => { setProgramEnded(undefined); setEnded(pid); reading.reload(); }} onProgramEnded={result => { setEnded(undefined); setProgramEnded(result); reading.reload(); }} /> : null}
  </SettingsSection>;
}

const percent = (share: number) => share >= 0.095 ? `${Math.round(share * 100)}%` : `${(share * 100).toFixed(1)}%`;

function Figures({ host, service, status, onEnded, onProgramEnded }: { host: RemoteHost; service: PanelService; status: MachineStatus; onEnded(pid: number): void; onProgramEnded(result: EndProgramResult): void }) {
  const t = useTranslate();
  const locale = useContext(LocaleContext);
  const [metric, setMetric] = useState<SortMetric>('cpu');
  const kept = useRef<{ metric: SortMetric; keys: string[] }>();
  const rows = useMemo(() => viewRows(status), [status]);
  const order = useMemo(() => {
    const keys = stableOrder(kept.current?.metric === metric ? kept.current.keys : undefined, rows, metric);
    kept.current = { metric, keys };
    return keys;
  }, [rows, metric]);
  const shown = shownRows(order, rows);
  const remainder = remainderOf(status, shown);
  const { history } = status;
  const at = history?.at ?? [], interval = history?.intervalMs ?? 2000;
  const otherPrograms = status.programs.filter(program => program.relation === 'other');
  const low = lowMemory(status), freePercent = status.memory.total ? Math.round(status.memory.free / status.memory.total * 100) : 0;
  const number = (value: number) => value.toFixed(value >= 10 ? 1 : 2);
  const facts = [status.load ? `${t('hosts.maintenance.load')} ${number(status.load[0])} · ${number(status.load[1])} · ${number(status.load[2])}` : '',
    status.swap ? `${t('hosts.maintenance.swap')} ${t('hosts.maintenance.swapValue', { used: formatBytes(status.swap.used), total: formatBytes(status.swap.total) })}` : '',
    `${t('hosts.maintenance.uptime')} ${spanWords(status.uptime * 1000, locale)}`].filter(Boolean).join(' · ');
  const named = (row: ViewRow) => row.kind === 'controller' ? t('hosts.maintenance.processController')
    : row.kind === 'session' ? row.title || host.providers?.find(provider => provider.providerId === row.providerId)?.displayName || row.providerId || String(row.pid) : row.name ?? '';
  const detail = (row: ViewRow) => row.kind === 'session' ? `${row.pid} · ${row.providerId ?? ''}${row.ageMs === undefined ? '' : ` · ${spanWords(row.ageMs, locale)}`}`
    : row.kind === 'controller' ? String(row.pid) : t(row.kind === 'helper' ? 'hosts.maintenance.helperCount' : 'hosts.maintenance.programCount', { count: row.count ?? 1 });
  const warm = status.warm;
  const warmWords = !warm ? '' : !warm.enabled ? t('hosts.maintenance.warmOff')
    : [t('hosts.maintenance.warm', { warm: warm.warm, limit: warm.limit }), warm.starting > 0 ? t('hosts.maintenance.warmStarting', { count: warm.starting }) : '',
      warm.capped > 0 ? t('hosts.maintenance.warmCapped', { count: warm.capped }) : ''].filter(Boolean).join(' · ');
  const resident = status.resident ? residentWords(status.resident, t) : undefined;
  const sorter = (key: SortMetric) => <Button variant="plain" size="small" className="lab-machine-sort" aria-pressed={metric === key} onClick={() => setMetric(key)}>{t(`hosts.maintenance.sort.${key}` as MessageKey)}</Button>;
  return <>
    {heavyLoad(status) ? <SettingsNote><span role="status" data-heavy-load>{t('settings.computer.heavyLoad')}</span></SettingsNote> : null}
    {low ? <SettingsNote tone="warning">{t('hosts.maintenance.lowMemory', { percent: freePercent })}</SettingsNote> : null}
    <SettingsBody>
      <div className="lab-machine-charts" role="group" aria-label={t('hosts.maintenance.title')}>
        <figure className="lab-machine-chart">
          <figcaption><span>{status.cpu.basis === 'average' ? t('hosts.maintenance.cpuAverage') : 'CPU'}</span><strong className="lab-machine-big" data-metric="cpu">{percent(status.cpu.usage)}</strong><small>{t('hosts.cores', { count: status.cpus })}</small></figcaption>
          <MachineChart at={at} values={history?.cpu ?? []} max={1} intervalMs={interval} label={t('hosts.maintenance.cpuCurve')} />
        </figure>
        <figure className="lab-machine-chart">
          <figcaption><span>{t('hosts.memory')}</span><strong className="lab-machine-big" data-metric="memory" data-warning={low || undefined}>{Math.round(status.memory.used / Math.max(1, status.memory.total) * 100)}%</strong><small>{usageText(status.memory.used, status.memory.total)}</small></figcaption>
          <MachineChart at={at} values={history?.memory ?? []} max={status.memory.total} intervalMs={interval} label={t('hosts.maintenance.memoryCurve')} />
        </figure>
      </div>
      <p className="lab-maintenance-note lab-machine-facts">{facts}</p>
      {status.warm ? <p className="lab-maintenance-note lab-machine-warm" data-warm-count>{warmWords}</p> : null}
      {resident ? <p className="lab-maintenance-note lab-machine-warm" data-resident-count>{resident.line}</p> : null}
      {resident?.releases ? <p className="lab-maintenance-note lab-machine-warm" data-resident-releases>{resident.releases}</p> : null}
    </SettingsBody>
    <div className="lab-machine-table" role="group" aria-label={t('hosts.processes')}>
      <div className="lab-machine-head"><span>{t('hosts.maintenance.sort.name')}</span><span aria-hidden="true" />{sorter('cpu')}{sorter('memory')}</div>
      <ul className="lab-machine-rows">
        {shown.map(row => <li key={row.key} className="lab-machine-row" data-kind={row.kind} data-key={row.key}>
          <span className="lab-machine-name"><strong translate="no" title={named(row)}>{named(row)}</strong><small translate="no">{detail(row)}</small></span>
          <span className="lab-machine-spark"><MachineChart size="small" at={at} values={seriesOf(history, row.key)} max={1} intervalMs={interval} /></span>
          <span className="lab-machine-figure" data-cell="cpu">{percent(row.cpu)}</span><span className="lab-machine-figure" data-cell="memory">{processBytes(row.rss)}</span>
          {row.kind === 'session' && row.endable && row.pid !== undefined ? <span className="lab-machine-action"><EndProcess host={host} service={service} target={{ pid: row.pid }} name={named(row)} onEnded={onEnded} /></span> : null}
          {row.kind === 'program' && row.endable && row.name ? <span className="lab-machine-action"><EndProgram host={host} service={service}
            program={{ key: row.key, name: row.name, count: row.count ?? 1, cpu: percent(row.cpu), memory: processBytes(row.rss), ...(row.warns ? { warns: row.warns } : {}) }} onEnded={onProgramEnded} /></span> : null}
        </li>)}
        <li className="lab-machine-row" data-kind="remainder" data-key="others">
          <span className="lab-machine-name"><strong>{t(remainder.count > 0 ? 'hosts.maintenance.remainder' : 'hosts.maintenance.remainderSystem', { count: remainder.count })}</strong></span>
          <span className="lab-machine-spark"><MachineChart size="small" at={at} values={remainderSeries(history, status, shown)} max={1} intervalMs={interval} /></span>
          <span className="lab-machine-figure" data-cell="cpu">{percent(remainder.cpu)}</span><span className="lab-machine-figure" data-cell="memory">{processBytes(remainder.rss)}</span>
        </li>
      </ul>
    </div>
    {status.more > 0 ? <SettingsNote>{t('hosts.maintenance.moreSessions', { count: status.more })}</SettingsNote> : null}
    <SettingsNote>{t('hosts.maintenance.memoryHint')}</SettingsNote>
    {otherPrograms.length > 0 && host.endProgram !== true ? <SettingsNote>{t('hosts.maintenance.endProgramUpdate')}</SettingsNote> : null}
    {host.endProgram === true && otherPrograms.some(program => program.endable !== true) ? <SettingsNote>{t(`hosts.maintenance.otherHint.${status.platform}` as MessageKey)}</SettingsNote> : null}
  </>;
}
