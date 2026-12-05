import './host-page.css';
import { useContext, useRef } from 'react';
import { hostCondition, uninstalledDate } from '@orchardworks/agent-client';
import { Button, Notice, SegmentedControl } from '@orchardworks/agent-client-web/primitives';
import { LocaleContext, useTranslate } from '@orchardworks/agent-client-web/react';
import { PairingKeys } from '../computers/PairingKeys.js';
import { ControllerUpdates } from '../computers/ControllerUpdates.js';
import { HostCodexDaemon } from '../computers/HostCodexDaemon.js';
import { HostRevoke } from '../computers/HostPairing.js';
import { HostName } from '../computers/HostName.js';
import { HostNote } from '../computers/HostNote.js';
import { HostEnvironmentCard } from '../computers/HostEnvironmentCard.js';
import { HostActions } from '../computers/HostActions.js';
import { HostIncidents } from '../computers/HostIncidents.js';
import { MachineStatusPanel } from '../computers/MachineStatusPanel.js';
import { HostIncidentStats } from '../computers/HostIncidentStats.js';
import { formatReportTime } from '../computers/host-figures.js';
import { HostPreviewGroups } from '../computers/HostPreviewGroups.js';
import { HostProviders, managesProviders } from '../computers/HostProviders.js';
import { HostSecurityActions } from '../computers/HostSecurityActions.js';
import { HostStatusCards } from '../computers/HostStatusCards.js';
import { HostVscodeTunnel } from '../computers/HostVscodeTunnel.js';
import { useHostReport, type HostReportView } from '../computers/use-host-report.js';
import type { ComputerTab } from '../../kernel/destinations.js';
import type { RemoteHost } from '../../kernel/remote-host.js';
import { hostSystemParts } from '../../kernel/host-display.js';
import { useScrolled } from '../../kernel/useScrolled.js';
import { VscodeTunnelScope } from '../../kernel/vscode-tunnel.js';
import { Icon } from '../../ui/Icon.js';
import type { ComputerServices } from './computer-services.js';
import { computerTabs, type ComputerItemId } from './settings-groups.js';
import { SettingsBody, SettingsNote, SettingsRow, SettingsSection } from '../../ui/SettingsRow.js';
import { SmartReading, type SmartReadingService } from './SmartReading.js';
import { WarmSessions, type WarmSessionsService } from './WarmSessions.js';

interface TabProps { host: RemoteHost; services: ComputerServices; visible: boolean; report: HostReportView; items: readonly ComputerItemId[]; onGone(): void }

/**
 * One computer: a header that stays in view (its name, whether it is online, its Controller) over four tabs. Overview is how it is doing and
 * what it runs on; Coding agents, which of them it offers and which program each runs; Connections, its VS Code tunnel, its previews and its
 * credential; Maintenance, its Controller, its recent session problems and disconnecting it. A recipient has no Maintenance. An uninstalled computer has no tabs, only
 * how to reinstall or remove it. Every fact and setting about a computer is here and nowhere else; other places say one line and link here.
 */
export function HostPage({ host, label = host.name, services, visible, tab, onTab, onBack }: { host: RemoteHost; /** The name in the list: the name with the end of the id where another computer has the same name. */ label?: string; services: ComputerServices; visible: boolean; tab: ComputerTab; onTab(tab: ComputerTab): void; onBack(): void }) {
  const t = useTranslate();
  const locale = useContext(LocaleContext);
  const head = useRef<HTMLElement>(null);
  const scrolled = useScrolled(head);
  const report = useHostReport(host, services.service, visible && hostCondition(host).state !== 'uninstalled');
  const owned = host.access !== 'shared';
  const tabs = computerTabs({ owned });
  const shown = tabs.find(entry => entry.tab === tab) ?? tabs[0]!;
  const condition = hostCondition(host);
  const uninstalled = condition.state === 'uninstalled';
  const date = condition.state === 'uninstalled' && condition.uninstalledAt !== undefined ? uninstalledDate(condition.uninstalledAt, locale) : undefined;
  const subtitle = [...hostSystemParts(host), host.controller ? t('settings.computer.version', { version: host.controller.version }) : undefined].filter(Boolean).join(' · ');
  const gone = () => { services.onRevoked(); onBack(); };
  return <div className="lab-host-page lab-settings-layout" data-host-id={host.id} data-tab={uninstalled ? undefined : shown.tab}>
      <header ref={head} className="lab-host-page-head" data-scrolled={scrolled || undefined}>
        <div className="lab-host-page-line">
          <Button size="small" className="lab-host-back" onClick={onBack}><Icon name="chevron-left" size={16} />{t('settings.computers.back')}</Button>
          <div className="lab-host-page-title"><h2>{label}</h2><p><span className="lab-host-dot-lead" data-host-state={condition.state} aria-hidden="true" />{condition.state === 'online' ? t('settings.computer.online') : uninstalled ? (date ? t('settings.computer.uninstalledOn', { date }) : t('settings.computer.uninstalled')) : condition.state === 'reconnecting' ? t('settings.computer.reconnecting') : t('settings.computer.offline')}{subtitle ? ` · ${subtitle}` : ''}</p></div>
        </div>
        {uninstalled ? null : <SegmentedControl<ComputerTab> className="lab-host-tabs" label={t('settings.computer.tabs')} value={shown.tab} onChange={onTab}
          options={tabs.map(entry => ({ value: entry.tab, label: t(`settings.computer.tab.${entry.tab}`) }))} />}
      </header>
      {uninstalled ? <Uninstalled host={host} services={services} date={date} onGone={gone} />
        : <>
          {report.recorded ? <section className="lab-setting-section"><Notice tone="warning" className="lab-host-offline">{report.reportedAt === undefined ? t('settings.computer.offlineNone') : t('settings.computer.offlineReport', { time: formatReportTime(report.reportedAt, locale) })}</Notice></section> : null}
          <TabContent tab={shown.tab} host={host} services={services} visible={visible} report={report} items={shown.items} onGone={gone} />
        </>}
  </div>;
}

function Uninstalled({ host, services, date, onGone }: { host: RemoteHost; services: ComputerServices; date: string | undefined; onGone(): void }) {
  const t = useTranslate();
  const { service } = services, owned = host.access !== 'shared';
  return <>
    <SettingsSection><SettingsBody><Notice tone="warning">{date ? t('settings.computer.uninstalledNote', { date }) : t('settings.computer.uninstalledNoteUndated')}</Notice></SettingsBody></SettingsSection>
    {owned ? <SettingsSection title={t('settings.computer.reinstall')}><SettingsNote>{t('settings.computer.reinstallNote')}</SettingsNote><SettingsBody><PairingKeys service={service} /></SettingsBody></SettingsSection> : null}
    {owned && host.managed ? <SettingsSection title={t('settings.computer.removeTitle')}><SettingsNote>{t('settings.computer.removeNote')}</SettingsNote>
      <SettingsBody><HostRevoke uninstalled host={host} service={service} onRevoked={onGone} /></SettingsBody></SettingsSection> : null}
  </>;
}

function TabContent({ tab, ...props }: TabProps & { tab: ComputerTab }) {
  switch (tab) {
    case 'overview': return <><HostName host={props.host} setName={(id, name) => props.services.service.setHostName ? props.services.service.setHostName(id, name) : Promise.reject(new Error('Renaming is not available.'))} onSaved={() => props.services.refreshHosts?.()} /><HostNote host={props.host} service={props.services.service} onSaved={() => props.services.refreshHosts?.()} /><HostStatusCards host={props.host} report={props.report} /><MachineStatusPanel host={props.host} service={props.services.service} visible={props.visible} />{props.items.includes('openStats') ? <HostIncidentStats host={props.host} service={props.services.service} visible={props.visible} /> : null}<HostEnvironmentCard host={props.host} status={props.report.status} recorded={props.report.recorded} /></>;
    case 'agents': return <AgentsTab {...props} />;
    case 'connections': return <ConnectionsTab {...props} />;
    case 'maintenance': return <MaintenanceTab {...props} />;
  }
}

function AgentsTab({ host, services, visible, items }: TabProps) {
  const t = useTranslate();
  const { service } = services;
  return <>
    {managesProviders(host, service) ? <HostProviders host={host} service={service} visible={visible} />
      : <SettingsSection title={t('settings.computer.agents')}>
        {host.providers?.length ? host.providers.map(provider => <SettingsRow key={provider.providerId} label={provider.displayName} />) : <SettingsNote>{t('settings.computer.agentsNone')}</SettingsNote>}
      </SettingsSection>}
    {items.includes('smartReading') && service.smartReading && service.setSmartReading ? <SmartReading host={host} service={service as SmartReadingService} /> : null}
    {items.includes('warmSessions') && service.warmLimit && service.setWarmLimit ? <WarmSessions host={host} service={service as WarmSessionsService} /> : null}
  </>;
}

function ConnectionsTab({ host, services, visible, items }: TabProps) {
  const t = useTranslate();
  return <>
    <SettingsSection><SettingsBody>
      <VscodeTunnelScope service={services.tunnelService} host={host} polling={visible}><HostVscodeTunnel key={host.id} /></VscodeTunnelScope></SettingsBody></SettingsSection>
    <SettingsSection title={t('settings.computer.previews')}><SettingsBody>
      <HostPreviewGroups client={services.previewClient} hosts={[host]} {...(services.activePreviewHostId ? { activeHostId: services.activePreviewHostId } : {})} polling={visible} onOpen={() => undefined} onOpenSource={services.openPreviewSource} /></SettingsBody></SettingsSection>
    {items.includes('hostSecurity') ? <SettingsSection title={t('settings.computer.security')}><SettingsBody><HostSecurityActions host={host} service={services.service} /></SettingsBody></SettingsSection> : null}
  </>;
}

function MaintenanceTab({ host, services, visible, items, onGone }: TabProps) {
  const t = useTranslate();
  const { service } = services;
  return <>
    <SettingsSection title={t('settings.computer.updates')}><SettingsBody><ControllerUpdates service={service} hosts={[host]} /></SettingsBody></SettingsSection>
    <HostActions host={host} service={service} visible={visible} />
    {host.managed ? <SettingsSection><SettingsBody><HostCodexDaemon host={host} service={service} visible={visible} /></SettingsBody></SettingsSection> : null}
    {items.includes('incidents') ? <HostIncidents host={host} service={service} visible={visible} /> : null}
    {items.includes('revoke') ? <SettingsSection title={t('settings.computer.revokeTitle')}><SettingsNote>{t('settings.computer.revokeNote')}</SettingsNote>
      <SettingsBody><HostRevoke host={host} service={service} onRevoked={onGone} /></SettingsBody></SettingsSection> : null}
  </>;
}
