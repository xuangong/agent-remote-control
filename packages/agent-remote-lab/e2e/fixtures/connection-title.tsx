// The connection title on builder states, with no Relay: Bot mode's real layout inside the real gateway, whose access check the spec answers
// (`page.route('/auth/status')`). The browser's own network events drive it (`context.setOffline`). The conversation holds one message that has
// not reached the Relay yet, so its words follow the connection. `?bot=<id>` opens a conversation, none shows the list (phone) or the welcome.
// `?host=offline` has the Relay say its Host is offline; `window.reportRelayLink` reports the activity channel's link. `?view=details` shows an online assistant's details instead: its card and its status log read the same connection.
import { useContext, useEffect, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { AgentReplica, translator, type AgentReplicaState } from '@orchardworks/agent-client';
import { buildSessionToStore, TimelineRows } from '@orchardworks/agent-client/testing';
import { browserLocale, LocaleProvider } from '@orchardworks/agent-client-web/react';
import { AssistantAvatar, MotionProvider } from '@orchardworks/agent-client-web/primitives';
import { deviceChoices } from '../../src/kernel/device-choices.js';
import { LabWorkbench } from '../../src/conversation/LabWorkbench.js';
import { ToastProvider } from '../../src/kernel/Toast.js';
import { GatewayController } from '../../src/GatewayController.js';
import { RelayLinkReport } from '../../src/kernel/workspace-access.js';
import type { ChannelLink } from '@orchardworks/agent-client';
import '../../src/session-view-styles';
import { BotFixture } from './assistant-layouts.js';
import { AssistantDetails } from '../../src/conversation/assistant/AssistantDetails.js';
import { presenceView } from '../../src/kernel/bot-presence-view.js';
import type { HistoryPage, PresenceRecord } from '@orchardworks/agent-remote-protocol';

const zh = browserLocale() === 'zh';
document.documentElement.lang = zh ? 'zh-CN' : 'en';
localStorage.setItem('agent-remote:process-mode', 'concise');

const rows = new TimelineRows('claude');
for (let turn = 1; turn <= 4; turn++) {
  rows.user(zh ? `第 ${turn} 个问题` : `Question ${turn}`, { key: `u${turn}`, turnId: `t${turn}` });
  rows.assistant(zh ? `第 ${turn} 轮的回答。` : `Answer to turn ${turn}.`, { key: `a${turn}`, turnId: `t${turn}` });
}
const stored = buildSessionToStore(rows.entries.length, { epoch: 'fixture', nativeSessionId: 'builder-session' });
const replica = new AgentReplica();
replica.restoreFromDevice({ snapshot: { ...stored.snapshot, status: 'idle', activeTurn: null }, epoch: 'fixture', nextSeq: rows.entries.length + 1, hasOlder: false, entries: rows.entries });
// The Relay's first page confirmed the saved rows: the header says the assistant's state, not Syncing.
{
  const newer = new TimelineRows('claude', Date.parse('2026-11-20T11:00:00Z'));
  const base = rows.entries.length;
  const fresh = [newer.user(zh ? '第 5 个问题' : 'Question 5', { key: 'u5', turnId: 't5' }), newer.assistant(zh ? '第 5 轮的回答。' : 'Answer to turn 5.', { key: 'a5', turnId: 't5' })]
    .map((entry, index) => ({ ...entry, seqStart: base + index + 1, seqEnd: base + index + 1, sourceSeqRanges: [{ startSeq: base + index + 1, endSeq: base + index + 1 }] }));
  const last = base + fresh.length;
  replica.applyHistory({ protocolVersion: 1, type: 'timeline_page', payload: { requestId: 'after', agentId: stored.agentId, direction: 'after', error: null, hasNewer: false, epoch: 'fixture',
    reset: false, staleCursor: false, gap: false, window: { minSeq: base + 1, maxSeq: last, nextSeq: last + 1 }, startCursor: { epoch: 'fixture', seq: base + 1 }, endCursor: { epoch: 'fixture', seq: last },
    hasOlder: false, entries: fresh } } as unknown as HistoryPage);
}
let shownState: { from: AgentReplicaState; to: AgentReplicaState } | undefined;
const shown = (): AgentReplicaState => {
  const from = replica.getState();
  if (shownState?.from !== from) shownState = { from, to: { ...from, outgoingMessages: [{ id: 'on-the-train', agentId: from.agent?.id ?? stored.agentId, text: zh ? '在火车上写的' : 'Written on the train', status: 'sending', afterKey: 'a5' }] } };
  return shownState.to;
};

function Conversation({ headingMode, ...props }: Parameters<Parameters<typeof BotFixture>[0]['conversation']>[0]) {
  const state = useSyncExternalStore(replica.subscribe.bind(replica), shown, shown);
  return <LabWorkbench state={state} sessionStatus="ready" draftSessionKey="connection-title" headingMode={headingMode} {...props}
    assistant={{ name: props.assistant.name, avatar: <AssistantAvatar id="builder" size={26} mood="idle" /> }}
    actions={{ respondToInteraction: async () => {}, sendMessage: async () => {}, retryMessage: async () => {}, deleteMessage: () => {}, editPrompt: async () => {}, cancel: async () => {} }} />;
}

function Details() {
  const since = Date.now() - 3_600_000;
  const online: PresenceRecord = { botId: 'b_1', current: { state: 'online', since }, actions: ['release'], history: [{ at: since, from: 'dormant', to: 'online', previousMs: 90_000 }] };
  const presence = presenceView({ activity: 'idle', asleep: false, host: { name: 'Mac mini', online: true }, residency: { resident: true } }, translator(zh ? 'zh' : 'en'))!;
  return <aside aria-label="Details" className="lab-assistant-details orchard-panel" style={{ width: 360, height: '100dvh', overflow: 'auto', boxSizing: 'border-box', padding: 0, display: 'flex', flexDirection: 'column' }}>
    <AssistantDetails surface="panel" onClose={() => {}} assistant={{ id: 'builder', name: 'Builder', presence, statusLog: { read: async () => online, act: async () => online, names: { host: 'Mac mini', provider: 'Claude' } } }} />
  </aside>;
}

/** The activity channel's link as the spec reports it (`window.reportRelayLink`): no Relay here, so it opens only when the spec says so. */
function LinkReport() {
  const report = useContext(RelayLinkReport);
  useEffect(() => { (window as unknown as { reportRelayLink(link: ChannelLink): void }).reportRelayLink = link => report.report(link); }, [report]);
  return null;
}

const details = new URLSearchParams(location.search).get('view') === 'details';
createRoot(document.getElementById('root')!).render(<LocaleProvider language={deviceChoices().language}><MotionProvider><ToastProvider>
  <GatewayController automaticAccess>{() => <><LinkReport />{details ? <Details /> : <BotFixture conversation={props => <Conversation {...props} />} />}</>}</GatewayController>
</ToastProvider></MotionProvider></LocaleProvider>);
