import { PROCESS_MODES, type MessageKey, type ProcessMode } from '@orchardworks/agent-client';
import type { RemoteChainClient } from '@orchardworks/agent-client';
import { Button, SegmentedControl, Toggle } from '@orchardworks/agent-client-web/primitives';
import { lazySurface, useTranslate } from '@orchardworks/agent-client-web/react';
import { useDeviceProcessMode, useLettersVisible, writeDeviceProcessMode } from '../../conversation/useProcessMode.js';
import { pushOffWhileAllowed, type PushDeviceControls } from '../../kernel/usePushDevice.js';
import type { SettingsItemId } from './settings-groups.js';
import { SettingsLoading, SettingsNote, SettingsRow, SettingsSection, SwitchRow } from '../../ui/SettingsRow.js';

/** The audit loads with the section that shows it. */
const BotAudit = lazySurface(() => import('./BotAudit.js'), module => module.BotAudit, { pending: <SectionLoading title="settings.audit" /> }).Later;

const StyleSettings = lazySurface(() => import('./StyleSettings.js'), module => module.StyleSettings, { pending: <SectionLoading title="library.style.title" /> }).Later;
const AboutSettings = lazySurface(() => import('./AboutSettings.js'), module => module.AboutSettings, { pending: <SectionLoading title="library.about.title" /> }).Later;
const SkillsSettings = lazySurface(() => import('./SkillsSettings.js'), module => module.SkillsSettings, { pending: <SectionLoading title="library.skills.title" /> }).Later;
const UnattendedSettings = lazySurface(() => import('./UnattendedSettings.js'), module => module.UnattendedSettings, { pending: <SectionLoading title="routines.unattended.title" /> }).Later;

/** This device's session notifications as the attention hook keeps them. */
export interface DeviceNotifications {
  readonly enabled: boolean; readonly available: boolean; set(enabled: boolean): void;
  /** What the browser allows: `default` still asks, `denied` needs the person's settings. */
  readonly permission: 'default' | 'granted' | 'denied' | 'unsupported'; readonly requestFailed: boolean; request(): void;
  /** Push on this device ("Notify me on this device"), which reaches it when no page of Orchard runs; a page without it shows no push row. */
  readonly push?: PushDeviceControls;
}

/** What the lazy sections read their data through: a chain client, or the Relay at `baseUrl` when none is given. */
export type ChainClient = Pick<RemoteChainClient, 'list' | 'act'>;

/** A section's placeholder while its code loads. */
function SectionLoading({ title }: { title: MessageKey }) {
  const t = useTranslate();
  return <SettingsLoading title={t(title)} />;
}

/** Settings > Assistants: what every assistant on this device shares, then the account's About you, Skills, Unattended work and the bots' audit, each a section of its own. */
export function AssistantSettings({ items, notifications, baseUrl, chainClient }: { items: readonly SettingsItemId[]; notifications: DeviceNotifications; baseUrl?: string; chainClient?: ChainClient }) {
  const t = useTranslate();
  const mode = useDeviceProcessMode() ?? 'concise';
  const [letters, setLetters] = useLettersVisible();
  const client = chainClient ? { client: chainClient } : {};
  return <>
    <SettingsSection title={t('settings.assistants.device')}>
      <SettingsRow label={t('settings.process')} hint={t('settings.process.hint')}>
        <SegmentedControl<ProcessMode> label={t('settings.process')} options={PROCESS_MODES.map(value => ({ value, label: t(`process.${value}` as const) }))} value={mode} onChange={writeDeviceProcessMode} />
      </SettingsRow>
      {items.includes('notifications') ? <SwitchRow label={t('settings.notifications')} hint={t('settings.notifications.hint')} checked={notifications.enabled} onChange={notifications.set} /> : null}
      {items.includes('notifications') && notifications.enabled && notifications.permission === 'default' ? <SettingsRow label={t('settings.notifications.allow')}><Button size="small" variant="primary" onClick={notifications.request}>{t('settings.notifications.allow')}</Button></SettingsRow> : null}
      {items.includes('notifications') && notifications.permission === 'denied' ? <SettingsNote tone="warning">{t('settings.notifications.blocked')}</SettingsNote> : null}
      {items.includes('notifications') && notifications.requestFailed ? <SettingsNote tone="warning">{t('settings.notifications.failed')}</SettingsNote> : null}
      {items.includes('push') && notifications.push ? <PushRow push={notifications.push} paused={notifications.enabled === false}
        blockedSaid={items.includes('notifications') && notifications.permission === 'denied'} allowed={notifications.permission === 'granted'} /> : null}
      <SwitchRow label={t('settings.letters')} hint={t('settings.letters.hint')} checked={letters} onChange={setLetters} />
    </SettingsSection>
    {items.includes('style') && baseUrl !== undefined ? <StyleSettings baseUrl={baseUrl} {...client} /> : null}
    {items.includes('about') && baseUrl !== undefined ? <AboutSettings baseUrl={baseUrl} {...client} /> : null}
    {items.includes('skills') && baseUrl !== undefined ? <SkillsSettings baseUrl={baseUrl} {...client} /> : null}
    {items.includes('unattended') && baseUrl !== undefined ? <UnattendedSettings baseUrl={baseUrl} {...client} /> : null}
    {items.includes('audit') && baseUrl !== undefined ? <BotAudit baseUrl={baseUrl} {...client} /> : null}
  </>;
}

/**
 * "Notify me on this device": one tap where push works (it asks the browser's permission from that tap), then "Show previews" (on by
 * default) for what its notifications say; and where push does not work, why: an
 * iPhone or iPad tab (Apple delivers pushes only to the app on the Home Screen), a browser without push, a Relay that sends none, or a
 * site whose notifications are blocked. A device that allows notifications but has push off is told so, with the one tap to turn it on
 * (`pushOffWhileAllowed`): its reminders then come only while a page of Orchard runs.
 */
function PushRow({ push, paused, blockedSaid, allowed }: { push: PushDeviceControls; paused: boolean; blockedSaid: boolean; allowed: boolean }) {
  const t = useTranslate();
  const usable = push.availability === 'available' || push.status === 'on';
  // A site whose notifications are blocked is said once: by the Notifications row above, where the page has one.
  const blocked = (push.availability === 'blocked' || push.failure === 'denied') && !blockedSaid;
  const why = push.availability === 'install' ? 'push.install' : push.availability === 'unsupported' ? 'push.unsupported' : push.availability === 'server' ? 'push.server'
    : blocked ? 'push.blocked' : undefined;
  return <>
    <SettingsRow label={t('push.title')} hint={t('push.hint')} switchRow>
      <Toggle label={t('push.title')} checked={push.status === 'on'} disabled={!usable || push.status === 'working' || push.status === 'checking'}
        onChange={next => { if (next) push.enable(); else push.disable(); }} />
    </SettingsRow>
    {push.status === 'on' ? <SwitchRow label={t('push.previews')} hint={t('push.previews.hint')} checked={push.previews} onChange={push.setPreviews} /> : null}
    {why && push.status !== 'on' ? <SettingsNote data-push-note={push.availability}>{t(why)}</SettingsNote> : null}
    {pushOffWhileAllowed(push, allowed) ? <SettingsNote tone="warning" data-push-note="off-allowed"
      action={<Button size="small" variant="primary" onClick={push.enable}>{t('common.enable')}</Button>}>{t('push.offAllowed')}</SettingsNote> : null}
    {push.status === 'on' && paused ? <SettingsNote>{t('push.paused')}</SettingsNote> : null}
    {push.failure && push.failure !== 'denied' ? <SettingsNote tone="warning">{t('push.failed')}</SettingsNote> : null}
  </>;
}
