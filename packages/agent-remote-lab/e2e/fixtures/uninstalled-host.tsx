// A computer whose Controller was uninstalled, beside one that is offline, on builder states: its Settings card and page (?view=card), a session on it
// (?view=session: the notice, the history and the disabled composer) and a bot whose main session is on it (?view=bot-conversation, ?view=bot-details).
// ?host=offline|reconnecting|uninstalled|online picks the Host's state (default uninstalled); ?outbox=1 or 0 adds what the outbox says of the session
// view (the Controller delivers from the outbox, or does not); ?theme=light|dark; the words follow the browser's language.
// `window.opened` lists what the notice's "Open Computers" action was asked to open.
import { createRoot } from 'react-dom/client';
import { createReplicaState, HttpPreviewClient, translator, type AgentReplicaState } from '@orchardworks/agent-client';
import { buildEveryKindConversation } from '@orchardworks/agent-client/testing';
import { bindAppearance } from '@orchardworks/agent-client-web/browser';
import { AssistantAvatar, MotionProvider } from '@orchardworks/agent-client-web/primitives';
import { browserLocale, LocaleProvider } from '@orchardworks/agent-client-web/react';
import { deviceChoices } from '../../src/kernel/device-choices.js';
import { HostUninstallationsContext } from '../../src/kernel/host-uninstallations.js';
import type { RemoteHost } from '../../src/kernel/remote-host.js';
import { LabWorkbench } from '../../src/conversation/LabWorkbench.js';
import type { SessionViewContext } from '../../src/conversation/session-view-contribution.js';
import { outboxContribution } from '../../src/features/sessions/outbox-contribution.js';
import { AssistantDetails } from '../../src/conversation/assistant/AssistantDetails.js';
import { ComputerSettings, type ComputerServices } from '../../src/features/settings/ComputerSettings.js';
import { ToastProvider } from '../../src/kernel/Toast.js';
import '../../src/session-view-styles';
import '../../src/features/chats/bot-workspace.css';
import './orchard-primitives.css';

const params = new URLSearchParams(location.search);
const appearance = bindAppearance(document, localStorage);
const theme = params.get('theme');
if (theme === 'light' || theme === 'dark' || theme === 'system') appearance.set(theme);
const locale = browserLocale();
document.documentElement.lang = locale === 'zh' ? 'zh-CN' : 'en';
localStorage.removeItem('agent-remote:process-mode');
const opened: string[] = (window as unknown as { opened: string[] }).opened = [];
const UNINSTALLED_AT = Date.UTC(2026, 10, 28, 9, 30);
const condition = ['offline', 'reconnecting', 'online'].includes(params.get('host')!) ? params.get('host')! : 'uninstalled';
const NAME = locale === 'zh' ? '旧 Mac' : 'Old Mac';
const controller = { version: '0.3.19', platform: 'darwin', arch: 'arm64', nodeMajor: 22 } as RemoteHost['controller'];
const providers = [{ providerId: 'codex', displayName: 'Codex' }];
const host = (extra: Partial<RemoteHost> & Pick<RemoteHost, 'id' | 'name'>): RemoteHost => ({ online: false, managed: true, access: 'owner', controller, providers, ...extra });
const hosts: RemoteHost[] = [host({ id: 'studio', name: locale === 'zh' ? '工作室 Mac' : 'Studio Mac', online: true, sessionControl: true }),
  host({ id: 'old', name: NAME, ...(condition === 'uninstalled' ? { uninstalled: true, uninstalledAt: UNINSTALLED_AT } : { online: condition === 'online', ...(condition === 'reconnecting' ? { reconnecting: true as const } : {}) }) }),
  host({ id: 'laptop', name: locale === 'zh' ? '笔记本' : 'Laptop' })];
const services: ComputerServices = { hosts, loaded: true, previewClient: new HttpPreviewClient('http://fixture/'),
  tunnelService: { status: async () => { throw new Error('unused'); }, start: async () => { throw new Error('unused'); }, stop: async () => { throw new Error('unused'); } } as ComputerServices['tunnelService'],
  service: { hosts: async () => ({ hosts }), pair: async () => ({ key: 'arc_' + 'x'.repeat(43), expiresAt: new Date(Date.now() + 600_000).toISOString(), serverUrl: 'https://relay.example' }), revoke: async () => undefined },
  openPreviewSource: () => undefined, onRevoked: () => undefined };

const built = buildEveryKindConversation({ locale });
const base = createReplicaState();
const state: AgentReplicaState = { ...base, agent: { ...built.snapshot, status: 'idle', activeTurn: null }, pendingInteractions: [],
  timeline: { ...base.timeline, epoch: 'fixture', initialized: true, entries: built.entries, nextSeq: built.entries.length + 1, hasOlder: false } };
const hostFacts = condition === 'online' ? { online: true, name: NAME } : condition === 'offline' ? { online: false, name: NAME } : condition === 'reconnecting' ? { online: false, reconnecting: true as const, name: NAME } : { online: false, name: NAME, uninstalled: true as const, uninstalledAt: UNINSTALLED_AT };
const noop = async () => {};
const actions = { sendMessage: noop, retryMessage: noop, deleteMessage: () => {}, editPrompt: noop, cancel: noop, loadOlder: noop };
const assistant = { name: locale === 'zh' ? '阿特拉斯' : 'Atlas', avatar: <AssistantAvatar id="atlas" picture={{ shape: 'triangle', color: '#ff8a3d', gaze: 1 }} size={26} mood="idle" /> };
const gone = hostFacts.online === false && 'uninstalled' in hostFacts;
const where = { host: NAME, provider: 'Codex', earlier: [], online: hostFacts.online, ...(gone ? { uninstalledAt: UNINSTALLED_AT } : {}) };

// The outbox's contribution to this view, from the real feature over a Host that delivers from the outbox (outbox=1) or does not (outbox=0).
const outboxProps = () => {
  const outbox = params.get('outbox');
  if (outbox !== '1' && outbox !== '0') return {};
  const source = { hostId: 'old', providerId: 'codex', nativeSessionId: 'uninstalled', viewId: 'view' };
  const old = hosts.find(item => item.id === 'old')!;
  const view = { source, host: outbox === '1' ? { ...old, outbox: 1 } : old,
    context: { offline: hostFacts.online === false, operationBinding: { historical: false } } } as unknown as SessionViewContext;
  const { timelineEnd: _list, loadingNotice: _loading, ...props } = outboxContribution({ transport: { queueMessage: noop, cancelQueuedMessage: noop, retryQueuedMessage: noop } as never, t: translator(locale) })(view).props ?? {};
  return props;
};
const workbench = (bot: boolean) => <LabWorkbench state={state} sessionStatus="ready" draftSessionKey="uninstalled" host={hostFacts} hostLabel={NAME} actions={actions}
  {...(bot ? { assistant, headingMode: 'assistant' as const } : {})} {...outboxProps()} />;
const Details = () => <aside aria-label="Details" className="lab-assistant-details orchard-panel" style={{ ['--lab-details-top' as string]: '0px', width: 'min(360px, 100%)', height: '100dvh', overflow: 'auto', boxSizing: 'border-box', padding: 0, display: 'flex', flexDirection: 'column' }}>
  <AssistantDetails assistant={{ id: 'atlas', name: assistant.name, where, ...(gone ? { uninstalled: { host: NAME, at: UNINSTALLED_AT, remove: () => { opened.push('remove'); } } } : {}) }} surface="panel" onClose={() => {}} /></aside>;

const view = params.get('view') ?? 'card';
const body = view === 'card' ? <div style={{ maxWidth: 760, margin: '0 auto' }}><ComputerSettings services={services} visible /></div>
  : view === 'bot-details' ? <Details /> : <div className="lab-shell fixture-assistant" style={{ display: 'block', height: '100dvh' }}>{workbench(view === 'bot-conversation')}</div>;
createRoot(document.getElementById('root')!).render(<LocaleProvider language={deviceChoices().language}><MotionProvider><ToastProvider>
  <HostUninstallationsContext.Provider value={{ uninstalledAt: () => gone ? UNINSTALLED_AT : undefined, openComputers: () => { opened.push('computers'); } }}>{body}</HostUninstallationsContext.Provider>
</ToastProvider></MotionProvider></LocaleProvider>);
