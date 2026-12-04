import { useContext } from 'react';
import { Card } from '@orchardworks/agent-client-web/primitives';
import { LocaleContext, useTranslate } from '@orchardworks/agent-client-web/react';
import type { RemoteHost } from '../../kernel/remote-host.js';
import { SettingsGroupTitle } from '../../ui/SettingsRow.js';
import { formatReportTime, lastSegment, Meter, PendingMeter, Processes, Sessions, usageText } from './host-figures.js';
import type { HostReportView } from './use-host-report.js';
import { maintainsHost } from './use-machine-status.js';

/**
 * How a computer is doing: its sessions, then a card each for CPU, memory and every disk with the time of the sample, then what uses the machine.
 * A recipient sees the sessions only. An offline computer shows its last report, each card saying when it was recorded.
 */
export function HostStatusCards({ host, report }: { host: RemoteHost; report: HostReportView }) {
  const t = useTranslate();
  const locale = useContext(LocaleContext);
  const { status, recorded } = report, shared = host.access === 'shared';
  const when = (at: number) => <small className="lab-host-sampled">{t(recorded ? 'settings.computer.recorded' : 'settings.computer.sampled', { time: formatReportTime(at, locale) })}</small>;
  // A computer that answers the maintenance actions shows CPU, memory and what uses them in its own live panel: no figure is shown twice.
  const live = maintainsHost(host);
  const waiting = !status && host.online && host.hostStatus && !report.error;
  return <>
    <section className="lab-setting-section lab-host-status" aria-label={t('settings.computer.resources')}>
      <SettingsGroupTitle>{t('settings.computer.resources')}</SettingsGroupTitle>
      <div className="lab-host-cards">
        {status ? <Card className="lab-host-block"><Sessions sessions={status.sessions} />{when(status.sampledAt)}</Card> : null}
        {waiting ? <>{(live ? [[t('hosts.home')]] : [['CPU'], [t('hosts.memory')], [t('hosts.home')]]).map(([label]) => <Card key={label} className="lab-host-resource"><PendingMeter label={label!} /><small className="lab-host-sampled">&nbsp;</small></Card>)}</> : null}
        {status && !shared ? <>
          {status.cpu && !live ? <Card className="lab-host-resource"><Meter label="CPU" value={status.cpu.usage} total={1} text={`${Math.round(status.cpu.usage * 100)}% · ${t('hosts.cores', { count: status.cpu.cores })}`} />{when(status.sampledAt)}</Card> : null}
          {status.memory && !live ? <Card className="lab-host-resource"><Meter label={t('hosts.memory')} value={status.memory.used} total={status.memory.total} text={usageText(status.memory.used, status.memory.total)} />{when(status.sampledAt)}</Card> : null}
          {status.disks?.map(disk => {
            const name = disk.kind === 'home' ? t('hosts.home') : lastSegment(disk.path);
            return <Card key={disk.path} className="lab-host-resource"><Meter label={name} name={t('hosts.disk', { name })} title={disk.path} value={disk.used} total={disk.total} text={usageText(disk.used, disk.total)} />{when(status.sampledAt)}</Card>;
          })}
          {status.processes?.length && !live ? <Card className="lab-host-block"><Processes processes={status.processes} />{when(status.sampledAt)}</Card> : null}
        </> : null}
      </div>
      {shared && status ? <p className="lab-host-note">{t('hosts.sharedSessionsOnly')}</p> : null}
      {!host.hostStatus && host.online ? <p className="lab-host-note">{shared ? t('hosts.sharedNeedsUpdate') : t('hosts.needsUpdateToSee')}</p> : null}
      {report.error ? <p className="lab-host-note" role="status">{report.error}</p> : null}
    </section>
  </>;
}
