// Computers by name and system, on builder states with no Relay: the list (?view=list, default) with two computers of one name, one the owner named and one under WSL;
// a computer's page where the owner renames it (?view=list, click a row; ?fail=1 makes saving fail); and the Host select of the sessions panels (?view=picker).
import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import { HttpPreviewClient } from '@orchardworks/agent-client';
import { bindAppearance, bindLanguage } from '@orchardworks/agent-client-web/browser';
import { MotionProvider } from '@orchardworks/agent-client-web/primitives';
import { LocaleProvider } from '@orchardworks/agent-client-web/react';
import type { RemoteHost } from '../../src/kernel/remote-host.js';
import { ToastProvider } from '../../src/kernel/Toast.js';
import { HostPairing } from '../../src/features/computers/HostPairing.js';
import { ComputerSettings, type ComputerServices } from '../../src/features/settings/ComputerSettings.js';
import '../../src/ui/tokens.css';
import '../../src/app.css';
import '../../src/session-view-styles';
import '../../src/features/settings/settings.css';
import './orchard-primitives.css';

const params = new URLSearchParams(location.search);
const appearance = bindAppearance(document, localStorage);
const theme = params.get('theme');
if (theme === 'light' || theme === 'dark' || theme === 'system') appearance.set(theme);
const controller = { version: '0.3.29', revision: 'a'.repeat(40), platform: 'darwin', arch: 'arm64', nodeMajor: 22, remoteUpdate: true };
const environment = (platform: string, name: string, release: string, arch: string, wsl = false) => ({ detectedAt: Date.UTC(2026, 11, 3), os: { platform, name, arch, release }, wsl, container: false,
  shell: { source: 'unknown' as const }, shells: [], browsers: [], vscode: { status: 'unknown' as const } });
const host = (id: string, name: string, extra: Partial<RemoteHost> = {}): RemoteHost => ({ id, name, online: true, access: 'owner', hostStatus: true, sessionControl: true, controller, managed: true,
  providers: [{ providerId: 'claude', displayName: 'Claude Code' }], ...extra });
const initial: RemoteHost[] = [
  host('0000-aaaa-a1b2', 'CPC-xanzh-FIB1W', { environment: environment('win32', 'Windows', '10.0.26100', 'x64') }),
  host('0000-bbbb-c3d4', 'CPC-xanzh-FIB1W', { online: false, environment: environment('win32', 'Windows', '10.0.19045', 'x64') }),
  host('0000-cccc-e5f6', 'Main Mac', { machineName: 'homelab', nameSet: true, environment: environment('darwin', 'macOS', '25.2.0', 'arm64') }),
  host('0000-dddd-0a0b', 'office-wsl2', { environment: environment('linux', 'Ubuntu', '6.6.0-microsoft-standard', 'x64', true) }),
  host('0000-eeee-0c0d', 'Lent server', { access: 'shared', hostStatus: undefined }),
];
const load: Record<string, [number, number]> = { '0000-aaaa-a1b2': [30, 0.1], '0000-cccc-e5f6': [80, 0.2], '0000-dddd-0a0b': [95, 0.9] };
const status = (id: string) => { const [used, usage] = load[id] ?? [30, 0.1]; return { sampledAt: Date.UTC(2026, 11, 3), sessions: { running: 1, waiting: 0, idle: 0, failed: 0 }, cpu: { cores: 8, usage }, memory: { total: 100, used } }; };
const machine = new Map(initial.map(item => [item.id, item.machineName ?? item.name]));

function Fixture() {
  const [hosts, setHosts] = useState(initial);
  const [selected, setSelected] = useState(initial[2]!.id);
  const services: ComputerServices = { hosts, loaded: true, previewClient: new HttpPreviewClient('http://fixture/'),
    tunnelService: { status: async () => { throw new Error('unused'); }, start: async () => { throw new Error('unused'); }, stop: async () => { throw new Error('unused'); } } as ComputerServices['tunnelService'],
    service: { hosts: async () => ({ hosts }), hostStatus: async (id: string) => status(id), pair: async () => { throw new Error('unused'); },
      async setHostName(hostId, name) {
        if (params.has('fail')) throw new Error('The Relay is unavailable.');
        const reported = machine.get(hostId)!;
        const next = name === null ? { name: reported, nameSet: false } : { name, machineName: reported, nameSet: true };
        setHosts(current => current.map(item => {
          if (item.id !== hostId) return item;
          const { machineName: _was, nameSet: _set, ...rest } = item;
          return { ...rest, name: next.name, ...(next.nameSet ? { machineName: reported, nameSet: true as const } : {}) };
        }));
        return next;
      } },
    openPreviewSource: () => undefined, onRevoked: () => undefined };
  return params.get('view') === 'picker'
    ? <div style={{ maxWidth: 420, padding: 16 }}><HostPairing selectedHostId={selected} hosts={hosts} onSelect={item => setSelected(item.id)} onRetryHosts={() => undefined} readStatus={async id => status(id)} onOpenComputer={() => undefined} /></div>
    : <div style={{ maxWidth: 760, margin: '0 auto' }}><ComputerSettings services={services} visible /></div>;
}
createRoot(document.getElementById('root')!).render(<LocaleProvider language={bindLanguage(document, localStorage, window)}><MotionProvider><ToastProvider><Fixture /></ToastProvider></MotionProvider></LocaleProvider>);
