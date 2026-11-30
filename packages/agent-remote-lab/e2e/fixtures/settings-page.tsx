// The Settings page as the Workbench shows it: the real groups list and group pages over in-memory services, with no Relay.
// `?group=general|assistants|computers|privacy|advanced|account` opens a group (none: the phone's Me screen); `?host=mac` opens that computer's page.
// The page grows with its content so a full-page screenshot shows every section.
import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import { HttpPreviewClient } from '@orchardworks/agent-client';
import { LocaleProvider } from '@orchardworks/agent-client-web/react';
import { bindLanguage } from '@orchardworks/agent-client-web/browser';
import type { SettingsGroupId } from '../../src/kernel/destinations.js';
import type { HostPairingService, RemoteHost } from '../../src/kernel/remote-host.js';
import { usePhoneLayout } from '../../src/kernel/usePhoneLayout.js';
import { SettingsPage, type SettingsContext } from '../../src/features/settings/SettingsPage.js';
import { settingsChainClient } from './settings-chain-view.js';
import '../../src/ui/tokens.css';
import '../../src/app.css';
import '../../src/session-view-styles';
import '../../src/features/settings/settings.css';
import './orchard-primitives.css';

const params = new URLSearchParams(location.search);
const controller = { version: '0.1.0', revision: 'a'.repeat(40), platform: 'darwin', arch: 'arm64', nodeMajor: 22, remoteUpdate: true };
const host = (id: string, name: string, extra: Partial<RemoteHost> = {}): RemoteHost => ({ id, name, online: true, access: 'owner', hostStatus: true, sessionControl: true, controller, managed: true, ...extra });
const hosts: RemoteHost[] = [
  host('mac', 'Studio Mac', { providers: [{ providerId: 'claude', displayName: 'Claude Code' }, { providerId: 'codex', displayName: 'Codex' }] }),
  host('laptop', 'Offline laptop', { online: false }), host('lent', 'Shared server', { access: 'shared' }),
];
const release = { protocolVersion: '1.8.0', version: '0.2.0', revision: 'b'.repeat(40), sha256: 'c'.repeat(64), asset: 'orchardworks-agent-remote-controller-0.2.0.tgz', nodeMajor: 22, platforms: ['darwin-arm64'] };
const service: HostPairingService = { hosts: async () => ({ hosts }), pair: async () => { throw new Error('unused'); },
  hostStatus: async () => ({ sampledAt: 1, sessions: { running: 2, waiting: 1, idle: 3, failed: 0 }, cpu: { cores: 8, usage: 0.32 },
    memory: { total: 24 * 2 ** 30, used: 14 * 2 ** 30 }, disks: [{ kind: 'home' as const, path: '/Users/a', total: 460 * 2 ** 30, used: 120 * 2 ** 30 }] }),
  controllerRelease: async () => ({ release }),
  controllerUpdate: async () => ({ phase: 'idle', updatedAt: 0 }),
  revoke: async () => {}, rotate: async () => ({ ok: true as const, status: 'rotated' as const }), stop: async () => ({ results: [] }) };
const tunnel = { status: async () => ({ status: 'stopped' as const, processAlive: false, updatedAt: 0 }), start: async () => ({ status: 'starting' as const, processAlive: true, updatedAt: 0 }), stop: async () => ({ status: 'stopped' as const, processAlive: false, updatedAt: 0 }) };
const context: SettingsContext = {
  facts: { account: true, notificationsAvailable: true }, account: { name: 'Alice', email: 'alice@example.com', ready: true, openSecurity() {}, signOut() {} }, baseUrl: '/u/alice/', chainClient: settingsChainClient(),
  notifications: { enabled: true, available: true, permission: 'default', requestFailed: false, request() {}, set() {} },
  openTrace() {}, openInspector() {},
  computers: { hosts, loaded: true, service, previewClient: new HttpPreviewClient('/u/alice/'), tunnelService: tunnel as never, openPreviewSource() {}, onRevoked() {} },
};
if (params.get('host')) history.replaceState({ agentRemoteComputer: params.get('host') }, '');
const style = document.createElement('style');
style.textContent = 'html, body, #root { height: auto; } .lab-page { position: static !important; overflow: visible !important; height: auto !important; } .lab-page > .orchard-panel.orchard-panel { overflow: visible !important; }';
document.head.append(style);

function Fixture() {
  const phone = usePhoneLayout();
  const initial = params.has('group') ? params.get('group') as SettingsGroupId : undefined;
  const [group, setGroup] = useState<SettingsGroupId | undefined>(initial);
  return <div className="lab-page" data-page="settings"><SettingsPage context={context} group={group} phone={phone} onGroup={setGroup} /></div>;
}
createRoot(document.getElementById('root')!).render(<LocaleProvider language={bindLanguage(document, localStorage, window)}><Fixture /></LocaleProvider>);
