import { useContext, useState } from 'react';
import type { HostProviderState } from '@orchardworks/agent-remote-protocol';
import { LocaleContext, useTranslate } from '@orchardworks/agent-client-web/react';
import { Badge, Disclosure, Toggle, type BadgeTone } from '@orchardworks/agent-client-web/primitives';
import type { RemoteHost, HostPairingService } from '../../kernel/remote-host.js';
import { Button } from '../../ui/Button.js';
import { SettingsActions, SettingsBody, SettingsNote, SettingsRow, SettingsSection } from '../../ui/SettingsRow.js';
import { formatReportTime } from './host-figures.js';
import { ProviderExecutableLine, ProviderExecutablePicker, providerReason } from './HostProviderExecutable.js';
import { useHostProviders, type HostProvidersView } from './use-host-providers.js';

const tones: Record<HostProviderState['state'], BadgeTone> = { enabled: 'success', disabled: 'neutral', unavailable: 'warning' };

/** Whether the reader can manage this computer's coding agents here: an owner of a computer that offers it. */
export const managesProviders = (host: RemoteHost, service: HostPairingService) => Boolean(host.providerManagement && host.access !== 'shared' && service.providerSettings);

/** The coding agents of a computer the reader owns: each with its state, a switch, the version it runs, its actual path and the choice of program. */
export function HostProviders({ host, service, visible }: { host: RemoteHost; service: HostPairingService; visible: boolean }) {
  if (!managesProviders(host, service)) return null;
  return <ProviderSettings key={host.id} host={host} service={service} visible={visible} />;
}

function ProviderSettings({ host, service, visible }: { host: RemoteHost; service: HostPairingService; visible: boolean }) {
  const t = useTranslate();
  const locale = useContext(LocaleContext);
  const view = useHostProviders(host, service, visible);
  const [choosing, setChoosing] = useState<string>();
  const chosen = view.settings?.providers.find(provider => provider.providerId === choosing);
  const canChoose = Boolean(host.providerExecutables && service.providerCandidates && service.providerExecutable && host.online);
  return <>
    <SettingsSection title={t('hosts.providers.summary')}>
      <SettingsNote>{t('hosts.providers.note')}</SettingsNote>
      {!host.online && view.at !== undefined ? <small className="lab-host-recorded" data-inset="card">{t('settings.computer.recorded', { time: formatReportTime(view.at, locale) })}</small> : null}
      {view.settings?.providers.map(provider => <ProviderRow key={provider.providerId} provider={provider} view={view} canChoose={canChoose} onChoose={() => setChoosing(provider.providerId)} />)}
      {view.error ? <SettingsNote tone="danger">{view.error}</SettingsNote> : null}
      <SettingsActions><Button disabled={view.busy || !host.online} onClick={() => void view.request({ refresh: true })}>{view.busy ? t('hosts.providers.checking') : t('hosts.providers.detect')}</Button></SettingsActions>
    </SettingsSection>
    {chosen && view.settings ? <ProviderExecutablePicker hostId={host.id} provider={chosen} revision={view.settings.revision} service={service}
      onChosen={next => { view.replace(next); setChoosing(undefined); }} onStale={() => void view.request()} onClose={() => setChoosing(undefined)} /> : null}
  </>;
}

function ProviderRow({ provider, view, canChoose, onChoose }: { provider: HostProviderState; view: HostProvidersView; canChoose: boolean; onChoose(): void }) {
  const t = useTranslate();
  const reason = provider.state === 'unavailable' ? providerReason(t, provider) : undefined;
  const stateWords = provider.state === 'enabled' ? t('hosts.providers.available') : provider.state === 'disabled' ? t('hosts.providers.disabled') : t('hosts.providers.notAvailable');
  const version = provider.executable?.version ? t('hosts.providers.exe.version', { version: provider.executable.version }) : undefined;
  return <div className="lab-host-provider" data-provider={provider.providerId} data-state={provider.state}>
    <SettingsRow label={provider.displayName} switchRow {...(version ? { hint: version } : {})}>
      <span className="lab-host-provider-controls">
        <Badge tone={tones[provider.state]} label={stateWords} />
        <Toggle checked={provider.state !== 'disabled'} label={t('hosts.providers.enable', { name: provider.displayName })} disabled={view.busy || !view.live}
          onChange={enabled => void view.request({ providerId: provider.providerId, enabled, revision: view.settings!.revision })} />
      </span>
    </SettingsRow>
    {reason ? <SettingsNote tone="warning">{reason}</SettingsNote> : null}
    {provider.executable ? <SettingsBody>
      <Disclosure summary={t('hosts.providers.exe.actual')}><ProviderExecutableLine provider={provider} /></Disclosure>
      {canChoose ? <div><Button aria-label={t('hosts.providers.exe.chooseLabel', { name: provider.displayName })} disabled={view.busy || !view.live} onClick={onChoose}>{t('hosts.providers.exe.choose')}</Button></div> : null}
    </SettingsBody> : null}
  </div>;
}
