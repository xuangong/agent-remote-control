// Where a conversation runs, as the page says it: the real details of a bot, of a subagent and of a work session, the ⋯ menu of a session's
// heading, and the notice of a session that failed to open, each over a computer list with two computers of one name. `?view=bot|subagent|work|menu|notice`
// picks the one shown; `?surface=sheet|panel` forces the phone's sheet. The computer's page is opened through `window.openedComputers`. The words follow the browser's language.
import { createRoot } from 'react-dom/client';
import { LocaleProvider } from '@orchardworks/agent-client-web/react';
import { bindLanguage } from '@orchardworks/agent-client-web/browser';
import { AssistantDetails, type AssistantRef } from '../../src/conversation/assistant/AssistantDetails.js';
import { SubagentDetails } from '../../src/conversation/assistant/SubagentDetails.js';
import { SessionHeadingActions } from '../../src/conversation/SessionHeadingActions.js';
import { RunsOn } from '../../src/conversation/RunsOn.js';
import { SessionConnectionNotice, sessionConnectionFailure } from '../../src/kernel/SessionConnectionNotice.js';
import { DirectoryError } from '../../src/kernel/directory-client.js';
import { HostUninstallationsContext, type HostUninstallations } from '../../src/kernel/host-uninstallations.js';
import { hostLabels } from '../../src/kernel/host-display.js';
import { hostOsLabel, hostOsOf } from '@orchardworks/agent-remote-protocol';
import type { RemoteHost } from '../../src/kernel/remote-host.js';
import { useTranslate } from '@orchardworks/agent-client-web/react';
import '../../src/session-view-styles';
import '../../src/features/chats/bot-workspace.css';
import './orchard-primitives.css';

const params = new URLSearchParams(location.search);
const view = params.get('view') ?? 'bot';
const environment = (platform: string, name: string, release: string, wsl = false) => ({ detectedAt: 1, os: { platform, name, arch: 'arm64', release }, wsl, container: false,
  shell: { source: 'unknown' as const }, shells: [], browsers: [], vscode: { status: 'unknown' as const } });
const hosts: RemoteHost[] = [
  { id: 'aaaaaaaa-0000-4000-8000-00000000a1b2', name: 'Mac mini', online: true, environment: environment('darwin', 'macOS', '25.2.0') },
  { id: 'bbbbbbbb-0000-4000-8000-00000000c3d4', name: 'CPC-xanzh-FIB1W', online: true, environment: environment('win32', 'Windows', '10.0.26100') },
  { id: 'cccccccc-0000-4000-8000-00000000e5f6', name: 'CPC-xanzh-FIB1W', online: true, environment: environment('linux', 'Ubuntu', '6.6.0', true) },
];
const labels = hostLabels(hosts);
const opened: string[] = (window as unknown as { openedComputers: string[] }).openedComputers = [];
const places: HostUninstallations = {
  uninstalledAt: () => undefined,
  hostPlace: id => { const host = hosts.find(item => item.id === id); const os = host && hostOsOf(host.environment); return host ? { label: labels.get(id)!, ...(os ? { system: hostOsLabel(os) } : {}), online: host.online, providers: { claude: 'Claude' } } : undefined; },
  openComputer: id => { opened.push(id); },
};
const onMac = hosts[0]!.id, onTwin = hosts[2]!.id;
const sheet = params.has('surface') ? params.get('surface') === 'sheet' : innerWidth < 700;
const surface = sheet ? 'sheet' as const : 'panel' as const;

function Shown() {
  const t = useTranslate();
  const assistant: AssistantRef = { id: 'b_' + '1'.repeat(32), name: 'Chief of staff', role: 'Chief',
    where: { host: 'Mac mini', hostId: onMac, online: true, provider: 'Claude Code', earlier: [] } };
  const frame = (child: React.ReactNode) => sheet ? child : <aside className="lab-assistant-details" style={{ width: 360, height: 640, overflow: 'auto' }}>{child}</aside>;
  switch (view) {
    case 'subagent': case 'work': return frame(<SubagentDetails kind={view === 'work' ? 'work' : 'subagent'} title="Audit the logs" hostId={onTwin} state="working" surface={surface} onClose={() => {}} />);
    case 'menu': return <div style={{ padding: 24, display: 'flex', justifyContent: 'flex-end' }}><SessionHeadingActions sessionKey="s" alwaysCollapsed><RunsOn hostId={onMac} /></SessionHeadingActions></div>;
    case 'notice': {
      const failure = Object.assign(new DirectoryError('The native CLI stopped answering. Check the Controller log, then reopen the session.', 'native_unresponsive', 503, 'req-1'), { hostId: onMac, providerId: 'claude' });
      return <div style={{ padding: 16, maxWidth: 420 }}><SessionConnectionNotice notice={sessionConnectionFailure(failure, false, t)} /></div>;
    }
    default: return frame(<AssistantDetails assistant={assistant} surface={surface} onClose={() => {}} defaultTab="setup" />);
  }
}
createRoot(document.getElementById('root')!).render(<LocaleProvider language={bindLanguage(document, localStorage, window)}><HostUninstallationsContext.Provider value={places}><Shown /></HostUninstallationsContext.Provider></LocaleProvider>);
