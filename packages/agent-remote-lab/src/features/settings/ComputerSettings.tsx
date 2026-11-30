import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { hostCondition, uninstalledDate, type HttpPreviewClient } from '@orchardworks/agent-client';
import { Button, Notice } from '@orchardworks/agent-client-web/primitives';
import { LocaleContext, useTranslate } from '@orchardworks/agent-client-web/react';
import { PairingKeys } from '../computers/PairingKeys.js';
import { ControllerUpdates } from '../computers/ControllerUpdates.js';
import { HostCodexDaemon } from '../computers/HostCodexDaemon.js';
import { HostEnvironmentDetails, HostRevoke } from '../computers/HostPairing.js';
import { type HostPairingService, type RemoteHost } from '../../kernel/remote-host.js';
import { HostOverview } from '../computers/HostOverview.js';
import { scrollParent } from '../computers/kept-place.js';
import { HostPreviewGroups } from '../computers/HostPreviewGroups.js';
import { HostProviders } from '../computers/HostProviders.js';
import { HostSecurityActions } from '../computers/HostSecurityActions.js';
import { HostVscodeTunnel } from '../computers/HostVscodeTunnel.js';
import { VscodeTunnelScope, type VscodeTunnelService } from '../../kernel/vscode-tunnel.js';
import { Icon } from '../../ui/Icon.js';
import { usePhoneLayout } from '../../kernel/usePhoneLayout.js';
import { computerItems } from './settings-groups.js';
import { SettingsBody, SettingsNote, SettingsRow, SettingsSection } from './SettingsRow.js';
import { SmartReading, type SmartReadingService } from './SmartReading.js';
import { hostSummary, hostsState } from './host-summary.js';

/** What the Computers group reads from the page: the Hosts, the services that act on them and the preview wiring. */
export interface ComputerServices {
  readonly hosts: readonly RemoteHost[];
  readonly loaded: boolean;
  readonly service: HostPairingService & Partial<SmartReadingService>;
  readonly previewClient: HttpPreviewClient;
  readonly tunnelService: VscodeTunnelService;
  /** The Host whose preview list is already in the page's preview scope, if any. */
  readonly activePreviewHostId?: string;
  openPreviewSource(sessionId: string, itemId: string, hostId: string): void;
  onRevoked(): void;
}

/** Marks the history entry of a Host's page, so the phone's Back returns to the list of computers. */
const COMPUTER_ENTRY = 'agentRemoteComputer';

/** Settings > Computers: every computer with its state; a computer opens its own page (a history entry, so Back returns). */
export function ComputerSettings({ services, visible }: { services: ComputerServices; visible: boolean }) {
  const t = useTranslate();
  const phone = usePhoneLayout();
  const [openId, setOpenId] = useState<string | undefined>(() => typeof history !== 'undefined' ? history.state?.[COMPUTER_ENTRY] : undefined);
  useEffect(() => {
    const popped = () => setOpenId(history.state?.[COMPUTER_ENTRY]);
    addEventListener('popstate', popped);
    return () => removeEventListener('popstate', popped);
  }, []);
  // The list stays mounted, hidden, while a computer's page is open: its figures, its pairing panel and its place come back as they were.
  const root = useRef<HTMLDivElement>(null);
  const listScroll = useRef(0);
  const open = (id: string) => {
    listScroll.current = scrollParent(root.current)?.scrollTop ?? 0;
    history.pushState({ ...history.state, [COMPUTER_ENTRY]: id }, ''); setOpenId(id);
  };
  const host = services.hosts.find(item => item.id === openId);
  // A computer's page opens at its top; the list returns to where the reader left it.
  useLayoutEffect(() => {
    const scroller = scrollParent(root.current);
    if (scroller) scroller.scrollTop = host ? 0 : listScroll.current;
  }, [host?.id]);
  const state = hostsState(services.hosts);
  return <div ref={root} className="lab-computers lab-settings-layout">
    <div hidden={Boolean(host)} className="lab-settings-layout">
      <HostOverview hosts={services.hosts} service={services.service} visible={visible && !host} compact={phone} onOpenHost={open}
        lead={<p className="lab-host-lead"><span className="lab-host-dot-lead" data-host-state={state} aria-hidden="true" />{hostSummary(services.hosts, services.loaded, t)}</p>} />
    </div>
    {host ? <HostPage host={host} services={services} visible={visible} onBack={() => history.back()} /> : null}
  </div>;
}

/** One computer: its state and system, its agents, previews and VS Code tunnel, and for its owner its updates, smart reading and keys. */
function HostPage({ host, services, visible, onBack }: { host: RemoteHost; services: ComputerServices; visible: boolean; onBack(): void }) {
  const t = useTranslate();
  const items = computerItems({ owned: host.access !== 'shared' });
  const has = (item: (typeof items)[number]) => items.includes(item);
  const { service } = services;
  const locale = useContext(LocaleContext);
  const condition = hostCondition(host);
  const uninstalled = condition.state === 'uninstalled';
  const date = condition.state === 'uninstalled' && condition.uninstalledAt !== undefined ? uninstalledDate(condition.uninstalledAt, locale) : undefined;
  const subtitle = [host.environment?.os.name ?? host.controller?.platform, host.environment?.os.arch ?? host.controller?.arch, host.controller ? t('settings.computer.version', { version: host.controller.version }) : undefined].filter(Boolean).join(' · ');
  return <div className="lab-host-page lab-settings-layout" data-host-id={host.id}>
    <header className="lab-host-page-head">
      <Button size="small" className="lab-host-back" onClick={onBack}><Icon name="chevron-left" size={16} />{t('settings.computers.back')}</Button>
      <div className="lab-host-page-title"><h2>{host.name}</h2><p><span className="lab-host-dot-lead" data-host-state={condition.state} aria-hidden="true" />{condition.state === 'online' ? t('settings.computer.online') : uninstalled ? (date ? t('settings.computer.uninstalledOn', { date }) : t('settings.computer.uninstalled')) : t('settings.computer.offline')}{subtitle ? ` · ${subtitle}` : ''}</p></div>
    </header>
    {uninstalled ? <>
      <SettingsSection><SettingsBody><Notice tone="warning">{date ? t('settings.computer.uninstalledNote', { date }) : t('settings.computer.uninstalledNoteUndated')}</Notice></SettingsBody></SettingsSection>
      {host.access !== 'shared' ? <SettingsSection title={t('settings.computer.reinstall')}><SettingsNote>{t('settings.computer.reinstallNote')}</SettingsNote><SettingsBody><PairingKeys service={service} /></SettingsBody></SettingsSection> : null}
      {host.access !== 'shared' && host.managed ? <SettingsSection title={t('settings.computer.removeTitle')}><SettingsNote>{t('settings.computer.removeNote')}</SettingsNote>
        <SettingsBody><HostRevoke uninstalled host={host} service={service} onRevoked={() => { services.onRevoked(); onBack(); }} /></SettingsBody></SettingsSection> : null}
    </> : <>
    <SettingsSection title={t('settings.computer.system')}><SettingsBody><HostEnvironmentDetails host={host} /></SettingsBody></SettingsSection>
    {has('agents') ? <SettingsSection title={t('settings.computer.agents')}>
      {host.providers?.length ? host.providers.map(provider => <SettingsRow key={provider.providerId} label={provider.displayName} />) : <SettingsNote>{t('settings.computer.agentsNone')}</SettingsNote>}
      <SettingsBody><HostProviders host={host} service={service} visible={visible} />{has('hostSecurity') && host.managed ? <HostCodexDaemon host={host} service={service} visible={visible} /> : null}</SettingsBody>
    </SettingsSection> : null}
    {has('smartReading') && service.smartReading && service.setSmartReading ? <SmartReading host={host} service={service as SmartReadingService} /> : null}
    {has('controllerUpdates') ? <SettingsSection title={t('settings.computer.updates')}><SettingsBody><ControllerUpdates service={service} hosts={[host]} /></SettingsBody></SettingsSection> : null}
    {has('vscodeTunnel') ? <SettingsSection><SettingsBody>
      <VscodeTunnelScope service={services.tunnelService} host={host} polling={visible}><HostVscodeTunnel key={host.id} /></VscodeTunnelScope></SettingsBody></SettingsSection> : null}
    {has('previews') ? <SettingsSection title={t('settings.computer.previews')}><SettingsBody>
      <HostPreviewGroups client={services.previewClient} hosts={[host]} {...(services.activePreviewHostId ? { activeHostId: services.activePreviewHostId } : {})} polling={visible} onOpen={() => undefined} onOpenSource={services.openPreviewSource} /></SettingsBody></SettingsSection> : null}
    {has('hostSecurity') ? <SettingsSection title={t('settings.computer.security')}><SettingsBody>
      <HostSecurityActions host={host} service={service} />
      <HostRevoke host={host} service={service} onRevoked={() => { services.onRevoked(); onBack(); }} /></SettingsBody></SettingsSection> : null}
    </>}
  </div>;
}
