import { useContext } from 'react';
import type { HostStatus } from '@orchardworks/agent-remote-protocol';
import type { Translate } from '@orchardworks/agent-client';
import { Card, Disclosure } from '@orchardworks/agent-client-web/primitives';
import { LocaleContext, useTranslate } from '@orchardworks/agent-client-web/react';
import type { RemoteHost } from '../../kernel/remote-host.js';
import { SettingsGroupTitle } from '../../ui/SettingsRow.js';
import { formatReportTime } from './host-figures.js';

/** How long a machine has been up: days and hours, hours and minutes, or minutes. */
export function formatUptime(seconds: number, t: Translate): string {
  const minutes = Math.floor(seconds / 60), hours = Math.floor(minutes / 60), days = Math.floor(hours / 24);
  if (days > 0) return t('settings.computer.uptimeDays', { days, hours: hours % 24 });
  if (hours > 0) return t('settings.computer.uptimeHours', { hours, minutes: minutes % 60 });
  return t('settings.computer.uptimeMinutes', { minutes });
}

/**
 * What the computer runs on, as label and value: its system, processor, Node.js and shell from the environment the Relay keeps, how long
 * it has been up and when its Controller started from its status. What detection found beyond that is one disclosure away.
 */
export function HostEnvironmentCard({ host, status, recorded }: { host: RemoteHost; status: HostStatus | undefined; recorded: boolean }) {
  const t = useTranslate();
  const locale = useContext(LocaleContext);
  const unknown = t('common.unknown');
  const environment = host.environment;
  const detection = (value: 'found' | 'not-found' | 'unknown') => value === 'found' ? t('hosts.env.installed') : value === 'not-found' ? t('hosts.env.notFound') : unknown;
  const rows: Array<[string, string]> = [
    ...(environment ? [
      [t('settings.computer.env.os'), [environment.os.name, environment.os.version ?? environment.os.release].join(' · ')],
      [t('settings.computer.env.arch'), environment.os.arch],
      ...(environment.cpuModel ? [[t('settings.computer.env.cpu'), environment.cpuModel]] : []),
      ...(environment.node ? [[t('settings.computer.env.node'), environment.node]] : []),
      [t('settings.computer.env.shell'), environment.shell.name ?? unknown],
    ] as Array<[string, string]> : []),
    // The up time of a machine that is off is not a fact worth recording.
    ...(status?.uptime !== undefined && !recorded ? [[t('settings.computer.env.uptime'), formatUptime(status.uptime, t)] as [string, string]] : []),
    ...(status?.controllerStartedAt !== undefined ? [[t('settings.computer.env.started'), formatReportTime(status.controllerStartedAt, locale)] as [string, string]] : []),
  ];
  return <section className="lab-setting-section lab-host-environment-card" aria-label={t('settings.computer.environment')}>
    <SettingsGroupTitle>{t('settings.computer.environment')}</SettingsGroupTitle>
    <Card className="lab-setting-card">
      <div className="lab-setting-body" data-inset="card">
        {rows.length ? <dl className="lab-host-facts">{rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl> : <small>{t('hosts.env.unreported')}</small>}
        {recorded && environment ? <small className="lab-host-recorded">{t('settings.computer.recorded', { time: formatReportTime(environment.detectedAt, locale) })}</small> : null}
        {environment ? <Disclosure summary={t('hosts.env.detection')}>
          <dl className="lab-host-facts">
            <div><dt>{t('hosts.env.systemRelease')}</dt><dd>{environment.os.release}</dd></div>
            <div><dt>{t('hosts.env.wslContainer')}</dt><dd>{[environment.wsl, environment.container].map(value => value === null ? unknown : value ? t('common.yes') : t('common.no')).join(' / ')}</dd></div>
            <div><dt>{t('hosts.env.browsers')}</dt><dd>{environment.browsers.map(item => `${item.name}: ${detection(item.status)}`).join(', ') || unknown}</dd></div>
            <div><dt>{t('hosts.env.shells')}</dt><dd>{environment.shells.map(item => `${item.name}: ${detection(item.status)}`).join(', ') || unknown}</dd></div>
            <div><dt>VS Code</dt><dd>{detection(environment.vscode.status)}</dd></div>
          </dl>
          <small>{t('hosts.env.detectedAt', { time: formatReportTime(environment.detectedAt, locale) })}</small>
        </Disclosure> : null}
        {host.access ? <small>{host.access === 'shared' ? t('settings.computer.shared') : t('hosts.env.owned')}</small> : null}
      </div>
    </Card>
  </section>;
}
