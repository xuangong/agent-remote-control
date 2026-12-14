// Settings > Assistants with this device's push (I5c): the real Assistants settings over the real push hook, which reaches the browser's
// service worker registration, push manager and permission, and the Relay's /u/alice/v1/push-subscriptions, which a spec routes.
// The account's sections (About you, Skills, Unattended work, the audit) read an in-memory chain client.
// ?notifications=off turns this device's Notifications switch off. The app's notice that push is off while notifications are allowed
// shows under it, as the workbench shows it. The words follow the browser's language.
import { createRoot } from 'react-dom/client';
import { LocaleProvider, browserLocale } from '@orchardworks/agent-client-web/react';
import { bindLanguage } from '@orchardworks/agent-client-web/browser';
import { AssistantSettings, type DeviceNotifications } from '../../src/features/settings/AssistantSettings.js';
import { settingsGroups } from '../../src/features/settings/settings-groups.js';
import { usePushDevice } from '../../src/kernel/usePushDevice.js';
import { PushOffNotice } from '../../src/app-shell/PushOffNotice.js';
import { settingsChainClient } from './settings-chain-view.js';
import '../../src/session-view-styles';
import '../../src/features/settings/settings.css';
import './orchard-primitives.css';

const params = new URLSearchParams(location.search);
const enabled = params.get('notifications') !== 'off';
const touch = matchMedia('(pointer: coarse)').matches;
const chainClient = settingsChainClient();
/** The site's permission as the page started: a spec's modelled browser may already allow notifications. */
const permission = typeof Notification === 'undefined' ? 'unsupported' : Notification.permission;

function Fixture() {
  const push = usePushDevice(new URL('/u/alice/', location.origin).href, true, { locale: browserLocale(), paused: !enabled });
  const notifications: DeviceNotifications = { enabled, available: !touch, permission, requestFailed: false, request() {}, set() {}, push };
  const items = settingsGroups({ account: true, notificationsAvailable: !touch }).find(group => group.id === 'assistants')!.items;
  return <main className="lab-settings lab-settings-body" style={{ padding: 16, maxWidth: 720, boxSizing: 'border-box' }}><AssistantSettings items={items} notifications={notifications} baseUrl="/u/alice/" chainClient={chainClient} />
    <PushOffNotice push={push} enabled={enabled} permission={permission} /></main>;
}
createRoot(document.getElementById('root')!).render(<LocaleProvider language={bindLanguage(document, localStorage, window)}><Fixture /></LocaleProvider>);
