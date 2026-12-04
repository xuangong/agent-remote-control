import { useContext, useEffect, useState } from 'react';
import type { RelayRequestLeg, SessionIncident, SessionIncidentSummary } from '@orchardworks/agent-remote-protocol';
import { errorWords } from '@orchardworks/agent-client';
import { Dialog } from '@orchardworks/agent-client-web/primitives';
import { LocaleContext, useTranslate } from '@orchardworks/agent-client-web/react';
import type { HostPairingService, RemoteHost } from '../../kernel/remote-host.js';
import { Button } from '../../ui/Button.js';
import { SettingsItem, SettingsList, SettingsNote, SettingsSection } from '../../ui/SettingsRow.js';
import { formatReportTime } from './host-figures.js';
import { IncidentDetail } from './IncidentDetail.js';
import { incidentCodeWords, incidentStageWords } from './incident-words.js';
import { readsIncidents, useIncidentList } from './use-host-incidents.js';

type IncidentService = Pick<HostPairingService, 'incidents' | 'incident' | 'incidentStats' | 'requestLeg'>;

/**
 * "Recent problems" on a computer's Maintenance tab: what the Controller recorded when a session failed to open or hung, newest first, each
 * opening as a readable record. Only the owner of an online computer whose Controller records incidents sees it; an older Controller shows nothing.
 */
export function HostIncidents({ host, service, visible }: { host: RemoteHost; service: IncidentService; visible: boolean }) {
  const t = useTranslate();
  const locale = useContext(LocaleContext);
  const { value: incidents, error, supported } = useIncidentList(host, service, visible);
  const [opened, setOpened] = useState<string>();
  if (!readsIncidents(host) || !supported) return null;
  const nameOf = (incident: SessionIncidentSummary) => host.providers?.find(provider => provider.providerId === incident.providerId)?.displayName ?? incident.providerId ?? host.name;
  return <SettingsSection title={t('settings.computer.incidents.title')}>
    {incidents?.length === 0 ? <SettingsNote>{t('settings.computer.incidents.none')}</SettingsNote> : null}
    {incidents?.length ? <SettingsList label={t('settings.computer.incidents.title')}>
      {incidents.map(incident => <SettingsItem key={incident.id} title={nameOf(incident)} meta={`${t('settings.computer.incidents.on', { host: host.name })} · ${formatReportTime(incident.capturedAt, locale)} · ${incidentCodeWords(incident.code, locale, t)}${incident.stoppedAt ? ` · ${t('settings.computer.incidents.stoppedAt', { stage: incidentStageWords(incident.stoppedAt, t) })}` : ''}`}
        actions={<>
          <Button size="small" onClick={() => setOpened(incident.id)}>{t('settings.computer.incidents.details')}</Button>
        </>} />)}
    </SettingsList> : null}
    {error ? <SettingsNote><span role="status">{error}</span></SettingsNote> : null}
    {opened ? <IncidentDialog host={host} service={service} id={opened} onClose={() => setOpened(undefined)} /> : null}
  </SettingsSection>;
}

interface Loaded { incident?: SessionIncident; leg?: RelayRequestLeg; error?: string }

/** Reads one record and, when it names a request, the Relay's leg of that request: a leg the Relay no longer keeps is simply left out. */
function IncidentDialog({ host, service, id, onClose }: { host: RemoteHost; service: IncidentService; id: string; onClose(): void }) {
  const t = useTranslate();
  const [loaded, setLoaded] = useState<Loaded>({});
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const incident = await service.incident!(host.id, id);
        if (cancelled) return;
        setLoaded({ incident });
        const leg = incident.requestId && service.requestLeg ? await service.requestLeg(host.id, incident.requestId).catch(() => undefined) : undefined;
        if (!cancelled && leg) setLoaded({ incident, leg });
      } catch (error) { if (!cancelled) setLoaded({ error: errorWords(error, t, 'settings.computer.incidents.readFailed') }); }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one read per opened record
  }, [host.id, id]);
  return <Dialog open title={t('settings.computer.incidents.dialogTitleOn', { host: host.name })} onClose={onClose}>
    {loaded.error ? <p role="alert">{loaded.error}</p> : loaded.incident ? <IncidentDetail incident={loaded.incident} leg={loaded.leg} /> : <p role="status">{t('settings.computer.incidents.loading')}</p>}
  </Dialog>;
}
