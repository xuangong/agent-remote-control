// The Settings page as the Workbench shows it: the real groups list and group pages over in-memory services, with no Relay.
// `?group=general|assistants|computers|privacy|advanced|account` opens a group (none: the phone's Me screen); `?host=mac` opens that computer's page,
// at `?tab=agents|connections|maintenance` (none: Overview). `?host=laptop` is the offline one, with a last report recorded on this device.
// The page grows with its content so a full-page screenshot shows every section.
import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import { HttpPreviewClient } from '@orchardworks/agent-client';
import { LocaleProvider } from '@orchardworks/agent-client-web/react';
import { bindLanguage } from '@orchardworks/agent-client-web/browser';
import type { SettingsGroupId } from '../../src/kernel/destinations.js';
import type { HostPairingService, RemoteHost } from '../../src/kernel/remote-host.js';
import { usePhoneLayout } from '../../src/kernel/usePhoneLayout.js';
import { saveHostProviders, saveHostStatus } from '../../src/features/computers/host-report.js';
import { SettingsPage, type SettingsContext } from '../../src/features/settings/SettingsPage.js';
import { settingsChainClient } from './settings-chain-view.js';
import * as incidentFixture from './session-incident-data.js';
import { installMaintenance } from './host-maintenance-service.js';
import '../../src/ui/tokens.css';
import '../../src/app.css';
import '../../src/session-view-styles';
import '../../src/features/settings/settings.css';
import './orchard-primitives.css';

const params = new URLSearchParams(location.search);
const controller = { version: '0.1.0', revision: 'a'.repeat(40), platform: 'darwin', arch: 'arm64', nodeMajor: 22, remoteUpdate: true };
const host = (id: string, name: string, extra: Partial<RemoteHost> = {}): RemoteHost => ({ id, name, online: true, access: 'owner', hostStatus: true, sessionControl: true, controller, managed: true, ...extra });
const GiB = 2 ** 30;
const environment = { detectedAt: Date.UTC(2026, 10, 30, 9, 0, 0), os: { platform: 'darwin', name: 'macOS', arch: 'arm64', release: '25.0.0', version: 'Darwin Kernel 25.0.0' }, cpuModel: 'Apple M4 Pro', node: 'v22.12.0',
  wsl: false, container: false, shell: { name: 'zsh', source: 'account' as const }, shells: [], browsers: [], vscode: { status: 'found' as const } };
const hosts: RemoteHost[] = [
  host('mac', 'Studio Mac', { environment, providerManagement: true, ...(params.has('incidents') ? { incidents: true as const } : {}), providers: [{ providerId: 'claude', displayName: 'Claude Code' }, { providerId: 'codex', displayName: 'Codex' }] }),
  host('laptop', 'Offline laptop', { online: false, environment, providerManagement: true, providers: [{ providerId: 'claude', displayName: 'Claude Code' }] }), host('lent', 'Shared server', { access: 'shared' }),
];
const sampledAt = Date.UTC(2026, 10, 30, 10, 0, 0);
const status = { sampledAt, uptime: 2 * 86_400 + 3 * 3_600, controllerStartedAt: Date.UTC(2026, 10, 29, 8, 0, 0), sessions: { running: 2, waiting: 1, idle: 3, failed: 0 }, cpu: { cores: 8, usage: 0.32 },
  memory: { total: 24 * GiB, used: 14 * GiB }, disks: [{ kind: 'home' as const, path: '/Users/a', total: 460 * GiB, used: 120 * GiB }],
  processes: [{ kind: 'session' as const, label: 'claude', providerId: 'claude', cpu: 0.65, memory: Math.round(1.5 * GiB) }, { kind: 'controller' as const, label: 'controller', cpu: 0.01, memory: 20 * 2 ** 20 }] };
const providerSettings = { revision: 'r1', providers: [
  { providerId: 'claude', displayName: 'Claude Code', state: 'enabled' as const, executable: { source: 'automatic' as const, path: '/usr/local/bin/claude', version: '2.1.0' } },
  { providerId: 'codex', displayName: 'Codex', state: 'unavailable' as const, reasonCode: 'not_found' as const, reasonData: { searched: 12 }, executable: { source: 'automatic' as const } },
] };
if (params.get('host') === 'laptop') { saveHostStatus('laptop', status); saveHostProviders('laptop', { revision: 'r0', providers: providerSettings.providers.slice(0, 1) }, Date.UTC(2026, 10, 30, 10, 5, 0)); }
const release = { protocolVersion: '1.8.0', version: '0.2.0', revision: 'b'.repeat(40), sha256: 'c'.repeat(64), asset: 'orchardworks-agent-remote-controller-0.2.0.tgz', nodeMajor: 22, platforms: ['darwin-arm64'] };
const service: HostPairingService = { hosts: async () => ({ hosts }), pair: async () => { throw new Error('unused'); },
  hostStatus: async () => status, providerSettings: async () => providerSettings,
  incidents: async () => ({ incidents: [incidentFixture.summary, { ...incidentFixture.summary, id: 'inc-m1abc2dz-1111', capturedAt: incidentFixture.summary.capturedAt - 3_600_000, code: 'resume_rejected', stoppedAt: 'register', providerId: 'codex' }] }),
  incident: async () => incidentFixture.incident, incidentStats: async () => incidentFixture.stats, requestLeg: async () => incidentFixture.leg,
  controllerRelease: async () => ({ release }),
  controllerUpdate: async () => ({ phase: 'idle', updatedAt: 0 }),
  revoke: async () => {}, rotate: async () => ({ ok: true as const, status: 'rotated' as const }), stop: async () => ({ results: [] }) };
installMaintenance(service, hosts, params);
const tunnel = { status: async () => ({ status: 'stopped' as const, processAlive: false, updatedAt: 0 }), start: async () => ({ status: 'starting' as const, processAlive: true, updatedAt: 0 }), stop: async () => ({ status: 'stopped' as const, processAlive: false, updatedAt: 0 }) };
const context: SettingsContext = {
  facts: { account: true, notificationsAvailable: true }, account: { name: 'Alice', email: 'alice@example.com', ready: true, openSecurity() {}, signOut() {} }, baseUrl: '/u/alice/', chainClient: settingsChainClient(),
  notifications: { enabled: true, available: true, permission: 'default', requestFailed: false, request() {}, set() {} },
  openTrace() {}, openInspector() {},
  computers: { hosts, loaded: true, service, previewClient: new HttpPreviewClient('/u/alice/'), tunnelService: tunnel as never, openPreviewSource() {}, onRevoked() {} },
};
// The address is where a computer's page and its tab are kept.
if (params.get('host')) history.replaceState(history.state, '', `${location.pathname}?${new URLSearchParams({ group: 'computers', computer: params.get('host')!, ...(params.get('tab') ? { computerTab: params.get('tab')! } : {}) })}`);
const style = document.createElement('style');
style.textContent = 'html, body, #root { height: auto; } .lab-page { position: static !important; overflow: visible !important; height: auto !important; } .lab-page > .orchard-panel.orchard-panel { overflow: visible !important; }';
document.head.append(style);

function Fixture() {
  const phone = usePhoneLayout();
  const initial = params.has('group') ? params.get('group') as SettingsGroupId : params.has('host') ? 'computers' : undefined;
  const [group, setGroup] = useState<SettingsGroupId | undefined>(initial);
  return <div className="lab-page" data-page="settings"><SettingsPage context={context} group={group} phone={phone} onGroup={setGroup} /></div>;
}
createRoot(document.getElementById('root')!).render(<LocaleProvider language={bindLanguage(document, localStorage, window)}><Fixture /></LocaleProvider>);
