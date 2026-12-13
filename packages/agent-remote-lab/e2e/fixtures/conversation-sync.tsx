// A conversation opened from this device's saved copy while the Relay's newer turns have not arrived, in Bot mode's real layout.
// `window.syncing.arrive(n)` is the Relay's answer: it confirms the saved rows and adds n newer turns, as the connection's first `after` page does.
// ?saved=N sets the number of saved turns (default 14). ?request=1 puts a request that the saved copy held in the conversation.
// ?reading=1 keeps the reading position as the app does, in this tab's storage, so that a reload reopens the conversation.
// `window.syncing.prepare(on)` is the Controller starting (or having started) the session's runtime. ?host=offline says the computer is not connected.
// The words follow the browser's language; the network follows the page (`context.setOffline`).
import { useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { AgentReplica, type AgentReplicaState } from '@orchardworks/agent-client';
import { buildSessionToStore, TimelineRows } from '@orchardworks/agent-client/testing';
import type { AgentInteractionRequest, HistoryPage, ProjectedTimelineEntry } from '@orchardworks/agent-remote-protocol';
import { bindAppearance } from '@orchardworks/agent-client-web/browser';
import { browserLocale, LocaleProvider } from '@orchardworks/agent-client-web/react';
import { AssistantAvatar, MotionProvider } from '@orchardworks/agent-client-web/primitives';
import { deviceChoices } from '../../src/kernel/device-choices.js';
import { LabWorkbench } from '../../src/conversation/LabWorkbench.js';
import { ToastProvider } from '../../src/kernel/Toast.js';
import { ReadingPositions, RecoveryScope } from '../../src/kernel/conversation-recovery.js';
import '../../src/session-view-styles';
import { BotFixture } from './assistant-layouts.js';

const params = new URLSearchParams(location.search);
const appearance = bindAppearance(document, localStorage);
const theme = params.get('theme');
if (theme === 'light' || theme === 'dark' || theme === 'system') appearance.set(theme);
const zh = browserLocale() === 'zh';
document.documentElement.lang = zh ? 'zh-CN' : 'en';
localStorage.setItem('agent-remote:process-mode', 'concise');

const saved = Number(params.get('saved') ?? 14);
const answer = (turn: number) => zh
  ? `第 ${turn} 轮的回答：这里写得长一点，让每一轮都占几行，滚动的位置才有意义。第二句让它再长一点，避免一行就结束。`
  : `Answer to turn ${turn}. It runs on for a few lines so that every turn has some height and a reading position means something. A second sentence keeps it from fitting on one line.`;
const rows = new TimelineRows('claude');
for (let turn = 1; turn <= saved; turn++) {
  rows.user(zh ? `第 ${turn} 个问题` : `Question ${turn}`, { key: `u${turn}`, turnId: `t${turn}` });
  rows.assistant(answer(turn), { key: `a${turn}`, turnId: `t${turn}` });
}
const stored = buildSessionToStore(rows.entries.length, { epoch: 'fixture', nativeSessionId: 'chief-session' });
const replica = new AgentReplica();
replica.restoreFromDevice({ snapshot: { ...stored.snapshot, status: 'idle', activeTurn: null }, epoch: 'fixture', nextSeq: rows.entries.length + 1, hasOlder: false, entries: rows.entries });

const request: AgentInteractionRequest = { kind: 'tool_approval', requestId: 'write', toolCallId: 'call', toolName: 'Write', summary: 'Allow Write?',
  detail: { type: 'write', filePath: '/w/notes.md' }, allowedDecisions: ['allow', 'deny'], allowScopes: ['once'] };
/** The state the conversation shows: the saved copy may still hold a request the Relay has since closed. */
let held: { from: AgentReplicaState; to: AgentReplicaState } | undefined;
/** While the Controller prepares the runtime the saved copy still describes the old one as failed and unavailable, as a journal head written when its process died does. */
let stale: { from: AgentReplicaState; to: AgentReplicaState } | undefined;
const shown = (): AgentReplicaState => {
  const from = replica.getState();
  if (from.sessionControl?.preparing && from.agent) {
    if (stale?.from !== from) stale = { from, to: { ...from, agent: { ...from.agent, status: 'failed', runtimeInfo: { ...from.agent.runtimeInfo, status: 'failed', connection: { state: 'unavailable' } } } } };
    return stale.to;
  }
  if (params.get('request') !== '1') return from;
  if (held?.from !== from) held = { from, to: { ...from, pendingInteractions: [request] } };
  return held.to;
};

const readingPositions = params.get('reading') === '1' ? new ReadingPositions('conversation-sync') : undefined;

let arrived = 0;
Object.assign(window, {
  replica,
  syncing: {
    /** The Controller starts the session's runtime (`on`), or has finished: the conversation stays readable and sendable either way. */
    prepare(on = true) { replica.setSessionControl({ access: 'control', available: true, ...(on ? { preparing: true as const } : {}) }); },
    /** The Relay's first page: the saved rows are confirmed and `turns` newer turns follow them. */
    arrive(turns = 3) {
      const newer = new TimelineRows('claude', Date.parse('2026-11-20T11:00:00Z'));
      const base = rows.entries.length;
      const fresh: ProjectedTimelineEntry[] = [];
      for (let turn = 1; turn <= turns; turn++) {
        const number = saved + arrived + turn;
        const user = newer.user(zh ? `第 ${number} 个问题` : `Question ${number}`, { key: `u${number}`, turnId: `t${number}` });
        const reply = newer.assistant(answer(number), { key: `a${number}`, turnId: `t${number}` });
        for (const entry of [user, reply]) { const seq = base + fresh.length + 1; fresh.push({ ...entry, seqStart: seq, seqEnd: seq, sourceSeqRanges: [{ startSeq: seq, endSeq: seq }] }); }
      }
      arrived += turns;
      const last = fresh.at(-1)!.seqEnd;
      const page: HistoryPage = { protocolVersion: 1, type: 'timeline_page', payload: { requestId: 'after', agentId: stored.agentId, direction: 'after', error: null, hasNewer: false, epoch: 'fixture',
        reset: false, staleCursor: false, gap: false, window: { minSeq: base + 1, maxSeq: last, nextSeq: last + 1 }, startCursor: { epoch: 'fixture', seq: base + 1 }, endCursor: { epoch: 'fixture', seq: last },
        hasOlder: false, entries: fresh } } as unknown as HistoryPage;
      replica.applyHistory(page);
    },
  },
});

function Conversation({ headingMode, ...props }: Parameters<Parameters<typeof BotFixture>[0]['conversation']>[0]) {
  const state = useSyncExternalStore(replica.subscribe.bind(replica), shown, shown);
  return <LabWorkbench state={state} sessionStatus="ready" draftSessionKey="saved-copy" headingMode={headingMode} {...props} {...(params.get('host') === 'offline' ? { host: { online: false, name: 'Mac mini' } } : {})}
    assistant={{ name: props.assistant.name, avatar: <AssistantAvatar id="chief" size={26} mood="idle" /> }}
    actions={{ respondToInteraction: async () => {}, sendMessage: async text => { replica.beginMessage(stored.agentId, text, undefined, crypto.randomUUID()); }, retryMessage: async () => {}, deleteMessage: () => {}, editPrompt: async () => {}, cancel: async () => {} }} />;
}

createRoot(document.getElementById('root')!).render(<LocaleProvider language={deviceChoices().language}><MotionProvider><ToastProvider>
  <RecoveryScope.Provider value={readingPositions}><BotFixture conversation={props => <Conversation {...props} />} /></RecoveryScope.Provider>
</ToastProvider></MotionProvider></LocaleProvider>);
