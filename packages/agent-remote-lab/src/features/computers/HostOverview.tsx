import './host-overview.css';
import { useContext, useRef, useState, type ReactNode } from 'react';
import { Button } from '../../ui/Button.js';
import { Badge, EmptyState, Notice } from '@orchardworks/agent-client-web/primitives';
import { LocaleContext, useTranslate } from '@orchardworks/agent-client-web/react';
import { hostCondition, uninstalledDate } from '@orchardworks/agent-client';
import { ListRow } from '../../ui/ListRow.js';
import { SettingsBody, SettingsLayout, SettingsSection } from '../../ui/SettingsRow.js';
import type { HostPairingService, RemoteHost } from '../../kernel/remote-host.js';
import { hostLabels, hostSystemParts } from '../../kernel/host-display.js';
import { PairingKeys } from './PairingKeys.js';
import { useKeptPlace } from './kept-place.js';
import { PendingSessions, Sessions } from './host-figures.js';
import { useHostStatuses, type HostReading } from './use-host-statuses.js';
import { FleetConfirm, FleetUpdateAction, HostUpdateLine } from './FleetUpdate.js';
import { useFleetUpdate, type FleetUpdate } from './useFleetUpdate.js';

function HostCard({ host, label, reading, fleet, onOpenHost }: { host: RemoteHost; label: string; reading?: HostReading; fleet: FleetUpdate; onOpenHost(id: string): void }) {
  const t = useTranslate();
  const status = reading?.status, shared = host.access === 'shared';
  // The Controller's version is said once, in the update line below.
  const subtitle = hostSystemParts(host).join(' · ');
  const locale = useContext(LocaleContext);
  const condition = hostCondition(host);
  // The Controller is gone, so its version is not said; the system it ran on is.
  const system = hostSystemParts(host).join(' · ');
  if (condition.state === 'uninstalled') {
    const date = condition.uninstalledAt === undefined ? undefined : uninstalledDate(condition.uninstalledAt, locale);
    return <article className="lab-host-card" data-host-id={host.id} data-uninstalled="true">
      <ListRow className="lab-host-open" leading={<span className="lab-host-dot" aria-hidden="true" />} title={label} {...(system ? { subtitle: system } : {})}
        chevron onClick={() => onOpenHost(host.id)} />
      <Notice tone="warning" className="lab-host-uninstalled-note" title={<Badge tone="neutral" label={t('settings.computer.uninstalled')} />} action={shared ? undefined : <Button size="small" onClick={() => onOpenHost(host.id)}>{t('settings.computer.uninstalledManage')}</Button>}>
        {date ? t('settings.computer.uninstalledNote', { date }) : t('settings.computer.uninstalledNoteUndated')}</Notice>
    </article>;
  }
  return <article className="lab-host-card" data-host-id={host.id} data-online={host.online || undefined} data-reconnecting={condition.state === 'reconnecting' || undefined}>
    <ListRow className="lab-host-open" leading={<span className="lab-host-dot" aria-hidden="true" />} title={label} {...(subtitle ? { subtitle } : {})} chevron onClick={() => onOpenHost(host.id)} />
    {host.online && status ? <Sessions sessions={status.sessions} /> : host.online && host.hostStatus && !reading?.error ? <PendingSessions /> : null}
    <HostUpdateLine host={host} fleet={fleet} />
    {!host.online ? <p className="lab-host-note" {...(condition.state === 'reconnecting' ? { role: 'status' } : {})}>{condition.state === 'reconnecting' ? t('settings.computer.reconnecting') : t('settings.computer.offline')}</p>
      : !host.sessionControl ? <p className="lab-host-note" role="status" data-update-required>
        {shared ? t('hosts.updateSharedOwner')
          : !host.controller && host.providers?.some(provider => provider.providerId === 'dsh')
            ? t('hosts.updateDsh')
            : <>{t('hosts.updateControllerBefore')}<code>agent-remote-controller update --check</code>{t('hosts.updateControllerAfter')}</>}
        {!shared && host.controller ? <Button className="lab-host-update" onClick={() => onOpenHost(host.id)}>{t('hosts.updateAction')}</Button> : null}</p>
      : !host.hostStatus ? <p className="lab-host-note">{shared ? t('hosts.sharedNeedsUpdate') : t('hosts.needsUpdateToSee')}
        {!shared ? <Button className="lab-host-update" onClick={() => onOpenHost(host.id)}>{t('hosts.updateAction')}</Button> : null}</p>
      : shared && status ? <p className="lab-host-note">{t('hosts.sharedSessionsOnly')}</p> : null}
    {host.online && reading?.error ? <p className="lab-host-note" role="status">{reading.error}</p> : null}
  </article>;
}

/**
 * Every Host with its open sessions and, for its owner, CPU, memory and disks. A card opens the Host's settings.
 * `lead` is the line above the cards (how many are online); Pair a computer opens the pairing keys.
 */
export function HostOverview({ hosts, service, visible, compact = false, lead, updatePatienceMs, onOpenHost }: {
  hosts: readonly RemoteHost[]; service: HostPairingService; visible: boolean; compact?: boolean; lead?: ReactNode; /** How long an updating computer may take to return on the new version; defaults to `UPDATE_PATIENCE_MS`. */ updatePatienceMs?: number; onOpenHost(id: string): void;
}) {
  const t = useTranslate();
  const readings = useHostStatuses(service, hosts, visible);
  const [pairing, setPairing] = useState(false);
  const [asking, setAsking] = useState(false);
  const fleet = useFleetUpdate(service, hosts, updatePatienceMs);
  const labels = hostLabels(hosts);
  // A confirmation for a plan that no longer has a computer to update closes by itself.
  const confirming = asking && fleet.plan.eligible.length > 0;
  const grid = useRef<HTMLDivElement>(null);
  useKeptPlace(grid, hosts.length);
  return <SettingsLayout>
    <SettingsSection title={t('settings.computers.list')}>
      <SettingsBody>
        <div className="lab-host-overview-head">{lead}<FleetUpdateAction fleet={fleet} asking={confirming} onAsk={() => setAsking(value => !value)} /><Button className="lab-host-pair" aria-expanded={pairing} onClick={() => setPairing(value => !value)}>{t('settings.computers.pair')}</Button></div>
        {confirming ? <FleetConfirm fleet={fleet} onCancel={() => setAsking(false)} onConfirm={() => { setAsking(false); void fleet.start(fleet.plan.eligible.map(entry => entry.host.id)); }} /> : null}
        {hosts.length ? <div ref={grid} className="lab-host-grid" data-compact={compact || undefined}>
          {hosts.map(host => <HostCard key={host.id} host={host} label={labels.get(host.id) ?? host.name} reading={readings[host.id]} fleet={fleet} onOpenHost={onOpenHost} />)}
        </div> : <EmptyState title={t('hosts.empty')} />}
      </SettingsBody>
    </SettingsSection>
    {pairing ? <SettingsSection title={t('settings.computers.pair')}><SettingsBody><PairingKeys service={service} /></SettingsBody></SettingsSection> : null}
  </SettingsLayout>;
}
