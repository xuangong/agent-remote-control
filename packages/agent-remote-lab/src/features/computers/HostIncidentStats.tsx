import { useTranslate } from '@orchardworks/agent-client-web/react';
import type { HostPairingService, RemoteHost } from '../../kernel/remote-host.js';
import { SettingsNote, SettingsSection } from '../../ui/SettingsRow.js';
import { formatDuration, successRateText } from './incident-words.js';
import { readsIncidents, useIncidentStats } from './use-host-incidents.js';

/**
 * One line on Overview about the last day of opens, as the Controller counted them: the success rate, the p95 open time, the hangs and the
 * most common failure codes. With no open recorded it says so: a rate of nothing is not 100 per cent.
 */
export function HostIncidentStats({ host, service, visible }: { host: RemoteHost; service: Pick<HostPairingService, 'incidentStats'>; visible: boolean }) {
  const t = useTranslate();
  const { value: stats, supported } = useIncidentStats(host, service, visible);
  if (!readsIncidents(host) || !supported || !stats) return null;
  const hours = Math.max(1, Math.round(stats.windowMs / 3_600_000));
  const line = stats.opens === 0 || stats.successRate === undefined ? t('settings.computer.incidents.stats.none', { hours })
    : [t(stats.p95Ms === undefined ? 'settings.computer.incidents.stats.lineNoTime' : 'settings.computer.incidents.stats.line', { hours, rate: successRateText(stats.successRate), opens: stats.opens, p95: stats.p95Ms === undefined ? '' : formatDuration(stats.p95Ms) }),
      stats.warmHitRate === undefined ? undefined : t('settings.computer.incidents.stats.warm', { rate: successRateText(stats.warmHitRate) }),
      stats.hangs > 0 ? t('settings.computer.incidents.stats.hangs', { count: stats.hangs }) : undefined,
      stats.topCodes.length ? t('settings.computer.incidents.stats.codes', { codes: stats.topCodes.map(entry => `${entry.code} (${entry.count})`).join(', ') }) : undefined].filter(Boolean).join(' · ');
  return <SettingsSection title={t('settings.computer.incidents.stats.title')}><SettingsNote>{line}</SettingsNote></SettingsSection>;
}
