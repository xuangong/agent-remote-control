// The assistant's conversation on builder states (I3 plan, Task A8): a turn of every item kind, a running turn, every pending
// interaction, outgoing messages, older history and an earlier session in the chain, inside the Lab's workbench.
// ?layout=bot shows it in Bot mode's three panels with two more assistants (I3 plan, Task B2).
// ?mode=concise|process|full sets this device's process mode; ?theme=light|dark|system the appearance; ?width=phone narrows the
// page; ?status=connecting makes requests wait for the connection; ?respond=none leaves them unanswerable; ?pending=none answers
// every request, so the last turn runs with its live line; ?older=1 leaves older pages of this session to load. The words follow
// the browser's language. ?goal=active|paused|complete|long gives the session a completion goal (long: an objective too long for the line),
// whose actions run as the adapter's commands would (`window.goalCommands` lists them); `window.setGoal(patch | null)` rewrites it as its CLI would.
import { useEffect, useState, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { PROTOCOL_VERSION, type AgentChildSession, type AgentInteractionRequest, type AgentSessionGoal } from '@orchardworks/agent-remote-protocol';
import { createReplicaState, translator, type AgentReplicaState, type RemoteSessionStatus } from '@orchardworks/agent-client';
import { buildEveryKindConversation, buildTailPage, TimelineRows } from '@orchardworks/agent-client/testing';
import { assistantMessageText, itemChangedText, routineText, standingInstructionsText } from '@orchardworks/agent-remote-protocol';
import { bindAppearance } from '@orchardworks/agent-client-web/browser';
import { browserLocale, LocaleProvider, TaskDirectoryContext, type PageView } from '@orchardworks/agent-client-web/react';
import { deviceChoices } from '../../src/kernel/device-choices.js';
import { AssistantAvatar, MotionProvider } from '@orchardworks/agent-client-web/primitives';
import { LabWorkbench } from '../../src/conversation/LabWorkbench.js';
import { EarlierConversation, type EarlierTransport } from '../../src/conversation/EarlierConversation.js';
import { ReplicaInspector } from '../../src/features/diagnostics/ReplicaInspector.js';
import { ToastProvider } from '../../src/kernel/Toast.js';
import '../../src/session-view-styles';
import { BotFixture, SAMPLE } from './assistant-layouts.js';
import { trackFocusModality } from '../../src/kernel/focus-modality.js';

const stopTrackingFocus = trackFocusModality(document);
if (import.meta.hot) import.meta.hot.dispose(stopTrackingFocus);

const params = new URLSearchParams(location.search);
const appearance = bindAppearance(document, localStorage);
const theme = params.get('theme');
if (theme === 'light' || theme === 'dark' || theme === 'system') appearance.set(theme);
const mode = params.get('mode');
if (mode === 'concise' || mode === 'process' || mode === 'full') localStorage.setItem('agent-remote:process-mode', mode);
else localStorage.removeItem('agent-remote:process-mode');
if (params.get('width') === 'phone') document.documentElement.style.maxWidth = '390px';
const status: RemoteSessionStatus = params.get('status') === 'connecting' ? 'connecting' : 'ready';
const locale = browserLocale();
document.documentElement.lang = locale === 'zh' ? 'zh-CN' : 'en';

const built = buildEveryKindConversation({ locale });
const zh = locale === 'zh';
const SAMPLE_REVIEWER = zh ? '石子' : 'Reviewer';
// ?events=1 starts the conversation with the bookkeeping events a bot's session receives (standing instructions, a routine that ran, an item
// that changed, another assistant's message) and gives it a delegated answer, as a bot that has been at work for a while shows.
const withEvents = params.get('events') === '1';
const eventRows = new TimelineRows('claude', Date.parse(built.entries[0]!.timestamp) - 600_000);
if (withEvents) {
  eventRows.user(standingInstructionsText(zh ? '每天早上看一遍主分支。' : 'Check the main branch every morning.'), { key: 'event-standing', turnId: 'event-1' });
  eventRows.user(routineText({ name: zh ? '晨报' : 'Morning briefing', detail: 'quiet', quiet: true, items: [] }), { key: 'event-routine', turnId: 'event-2' });
  eventRows.user(itemChangedText({ title: zh ? '跟进主分支' : 'Track main', what: zh ? '标题已改' : 'retitled; brief changed' }), { key: 'event-item', turnId: 'event-3' });
  eventRows.user(assistantMessageText({ messageId: 'm000000000001', from: SAMPLE_REVIEWER, body: zh ? '分支已切好。' : 'Branch is cut.' }), { key: 'event-assistant', turnId: 'event-4' });
}
const shift = eventRows.entries.length;
const conversation = { ...built, entries: [...eventRows.entries, ...built.entries.map(entry => ({ ...entry, seqStart: entry.seqStart + shift, seqEnd: entry.seqEnd + shift,
  sourceSeqRanges: entry.sourceSeqRanges.map(range => ({ startSeq: range.startSeq + shift, endSeq: range.endSeq + shift })) }))] };
const invalid: AgentInteractionRequest = { kind: 'tool_approval', requestId: 'pending-invalid', toolCallId: 'call-invalid', toolName: 'Bash', summary: 'Allow Bash?',
  detail: { type: 'shell', command: 'rm -rf build' }, allowedDecisions: ['allow'], allowScopes: [] };
// ?children=many gives the session the subagents of a long-running bot: two at work, one waiting for the person, two that ended
// minutes ago and forty that ended hours or days ago, which wait behind Earlier.
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const manyChildren: AgentChildSession[] = params.get('children') !== 'many' ? [] : [
  ...[[zh ? '后台跑完整测试' : 'Run the full test suite in the background', 'running', 1], [zh ? '审查侧栏改动' : 'Review the sidebar change', 'running', 3],
    [zh ? '要不要删掉旧分支' : 'Ask before deleting the old branch', 'waiting', 6], [zh ? '核对发布清单' : 'Check the release checklist', 'closed', 8],
    [zh ? '整理截图' : 'Collect the screenshots', 'closed', 20]].map(([title, status, ago], index) => ({ nativeSessionId: `child-${index}`, title: title as string,
    status: status as AgentChildSession['status'], observation: status === 'closed' ? 'saved_history' as const : 'live' as const, createdAt: minutesAgo((ago as number) + 30), updatedAt: minutesAgo(ago as number) })),
  ...Array.from({ length: 40 }, (_, index) => ({ nativeSessionId: `old-${index}`, title: index === 7 ? (zh ? '修复发布脚本' : 'Fix the release script') : `${zh ? '旧任务' : 'Old task'} ${index + 1}`,
    status: 'closed' as const, observation: 'saved_history' as const, createdAt: minutesAgo(120 + index * 60), updatedAt: minutesAgo(60 + index * 60) })),
];
const base = createReplicaState();
// ?empty=1 is a new assistant's chat: no row yet, nothing waiting, though the page may still claim older history (?older=1).
const empty = params.get('empty') === '1';
const answered = empty || params.get('pending') === 'none';
// ?background=1: a long command the conversation's CLI runs in the background (conversation-column V22).
const backgroundTasks = params.get('background') === 'failed' ? [{ id: 'test', kind: 'command' as const, status: 'failed' as const,
  startedAt: new Date(Date.now() - 7500).toISOString(), endedAt: new Date().toISOString(), title: 'sleep 7; exit 7' }]
  : params.get('background') === '1' ? [{ id: 'watch', kind: 'command' as const, status: 'running' as const, startedAt: '2026-11-20T05:10:00Z',
  title: `pnpm --filter @orchardworks/agent-remote-lab exec vitest --watch --reporter=verbose ${'src/conversation/ConversationComposer.test.tsx '.repeat(6)}` }] : undefined;
const state: AgentReplicaState = { ...base, agent: { ...conversation.snapshot, status: empty ? 'idle' : answered ? 'running' : 'waiting', runtimeInfo: { ...conversation.snapshot.runtimeInfo, sessionId: conversation.snapshot.runtimeInfo?.sessionId ?? 'chief-session',
  ...(manyChildren.length ? { childSessions: manyChildren } : {}), ...(backgroundTasks ? { backgroundTasks } : {}) } },
  pendingInteractions: answered ? [] : [...conversation.pendingInteractions, invalid],
  timeline: { ...base.timeline, epoch: 'fixture', initialized: true, entries: empty ? [] : conversation.entries, nextSeq: empty ? 1 : conversation.entries.length + 1, hasOlder: params.get('older') === '1' },
  outgoingMessages: empty ? [] : [
    { id: 'outgoing-sending', agentId: conversation.snapshot.id, text: zh ? '顺便把标题改成「IM 原则」。' : 'Also rename the title to IM principles.', status: 'sending' },
    { id: 'outgoing-failed', agentId: conversation.snapshot.id, text: zh ? '再加一行总结。' : 'And add a summary line.', status: 'failed', error: zh ? '电脑没有接收这条消息。' : 'The Host did not accept the message.' },
  ] };

// ?goal=… gives the conversation a completion goal. Its actions run as the adapter's commands: Pause and Resume change the status, Clear removes it.
const LONG_OBJECTIVE = 'Every unit, contract and component test passes on desktop and phone, the architecture check is clean, and the release notes name each change';
const goalActions = (status: AgentSessionGoal['status']): NonNullable<AgentSessionGoal['actions']> => status === 'active' ? [{ kind: 'pause', commandId: 'goal', args: 'pause' }, { kind: 'clear', commandId: 'goal', args: 'clear' }]
  : status === 'paused' ? [{ kind: 'resume', commandId: 'goal', args: 'resume' }, { kind: 'clear', commandId: 'goal', args: 'clear' }] : [];
const goalParam = params.get('goal');
let goal: AgentSessionGoal | undefined = goalParam ? { objective: goalParam === 'long' ? LONG_OBJECTIVE : 'All tests pass', status: goalParam === 'paused' || goalParam === 'complete' ? goalParam : 'active',
  iterations: 3, tokensUsed: 12_400, timeUsedSeconds: 245, lastReason: 'Two tests still fail', actions: goalActions(goalParam === 'paused' || goalParam === 'complete' ? goalParam : 'active') } : undefined;
const goalListeners = new Set<() => void>();
const goalCommands: Array<[string, string]> = [];
const setGoal = (next: AgentSessionGoal | undefined) => { goal = next; for (const listener of goalListeners) listener(); };
Object.assign(window, { goalCommands, setGoal: (patch: Partial<AgentSessionGoal> | null) => setGoal(patch === null || !goal ? undefined : { ...goal, ...patch, ...(patch.status ? { actions: goalActions(patch.status) } : {}) }) });
const goalExecute = async (id: string, args: string) => { goalCommands.push([id, args]); if (args === 'clear') setGoal(undefined); else if (goal && (args === 'pause' || args === 'resume')) setGoal({ ...goal, status: args === 'pause' ? 'paused' : 'active', actions: goalActions(args === 'pause' ? 'paused' : 'active') }); return {}; };
/** The conversation's state with the goal as it stands now. */
const currentState = (): AgentReplicaState => goalParam ? { ...state, agent: { ...state.agent!, capabilities: { ...state.agent!.capabilities, commands: true },
  runtimeInfo: { ...state.agent!.runtimeInfo, ...(goal ? { goal } : {}) } } } : state;

/** The session before this one, in the assistant's chain: read once, then the one before it fails after a moment of loading. */
const earlierRows = new TimelineRows('claude', Date.parse('2026-11-19T09:00:00Z'));
earlierRows.user(zh ? '开始写笔记。' : 'Start the notes.', { key: 'earlier-prompt', turnId: 'earlier-1' });
earlierRows.assistant(zh ? '已经建好 notes.md，加了标题。' : 'Started notes.md with a title.', { key: 'earlier-answer', turnId: 'earlier-1' });
const earlierTransport: EarlierTransport = {
  fetchSnapshot: async agentId => ({ protocolVersion: PROTOCOL_VERSION, type: 'agent_snapshot', payload: { ...conversation.snapshot, id: agentId, status: 'idle', activeTurn: null,
    runtimeInfo: { ...conversation.snapshot.runtimeInfo, sessionId: agentId } } }),
  fetchTimeline: async agentId => buildTailPage(earlierRows.entries, { epoch: `epoch-${agentId}`, agentId }),
};
const earlierDirectory = () => ({ attach: async (_providerId: string, nativeSessionId: string) => {
  if (nativeSessionId === 'oldest') { await new Promise(resolve => setTimeout(resolve, 600)); throw new Error('Unavailable'); }
  return { agentId: `agent-${nativeSessionId}` };
} });

function Conversation() {
  const [selected, setSelected] = useState<ReadonlySet<string>>();
  const [inspected, setInspected] = useState<string>();
  const respond = params.get('respond') === 'none' ? undefined : () => new Promise<void>(() => {});
  return <ToastProvider><div className="lab-shell fixture-assistant" style={{ display: 'block', height: '100dvh' }}>
    <EveryKindWorkbench selected={selected} setSelected={setSelected} respond={respond} setInspected={setInspected} />
    <details className="fixture-inspector"><summary>Replica Inspector</summary>
      <p data-testid="inspected">{inspected ?? ''}</p>
      <ReplicaInspector state={state} sessionStatus={status} providerName="Claude Code" />
    </details>
  </div></ToastProvider>;
}

// ?pages=1 gives the conversation a team page, which `window.rewritePage()` rewrites as its bot would.
const teamPage = (rows: number): PageView => ({ pageId: 'pg_0a1b2c3d4e5f', botId: 'b_' + '1'.repeat(32), bot: 'Release tracker', title: 'Release 2.0 tracker', version: rows, updatedAt: Date.now() - 120_000, team: true,
  contents: ['| Task | Owner | Status |', '|---|---|---|', ...Array.from({ length: rows }, (_, index) => `| Task ${index + 1} | Tracker | open |`)].join('\n') });
let page = teamPage(2);
const pageListeners = new Set<() => void>();
(window as unknown as { rewritePage(): void }).rewritePage = () => { page = { ...teamPage(page.version + 1), updatedAt: Date.now() }; for (const listener of pageListeners) listener(); };
const answeredAt = Date.parse(built.entries[0]!.timestamp) + 30_000;
const asks = withEvents ? [{ id: 'ask-1', botId: 'b_reviewer', bot: SAMPLE_REVIEWER, text: zh ? '第三个修复周五能发吗？' : 'Is the third fix safe to ship on Friday?', at: answeredAt,
  answer: { text: zh ? '可以发，发完盯一小时重试。' : 'Ship it, and watch the first hour of retries.', at: answeredAt + 1000 } }] : [];
function WithPage({ children }: { children: React.ReactNode }) {
  const [, tick] = useState(0);
  pageListeners.add(() => tick(value => value + 1));
  return <TaskDirectoryContext.Provider value={{ canOpen: () => false, open: () => {}, owned: () => [], act: async () => {}, ...(params.get('pages') === '1' ? { pages: () => [page] } : {}), asks: from => from.nativeSessionId === state.agent!.runtimeInfo.sessionId ? asks : [] }}>{children}</TaskDirectoryContext.Provider>;
}

/** Chief's conversation: every kind of entry, as the Lab's workbench shows it. */
export function EveryKindWorkbench({ selected, setSelected, respond, setInspected, ...props }: { selected?: ReadonlySet<string>; setSelected(keys: ReadonlySet<string>): void;
  respond?: () => Promise<void>; setInspected(key: string): void } & Partial<ComponentProps<typeof LabWorkbench>>) {
  const [, tick] = useState(0);
  useEffect(() => { const listener = () => tick(value => value + 1); goalListeners.add(listener); return () => { goalListeners.delete(listener); }; }, []);
  const workbench = <LabWorkbench state={currentState()} sessionStatus={status} draftSessionKey="every-kind"
      assistant={{ name: SAMPLE.names[0]!, avatar: <AssistantAvatar id="chief" picture={{ shape: 'triangle', color: '#ff8a3d', gaze: 1 }} size={26} mood="working" /> }}
      onInspectEntry={key => setInspected(key)}
      entrySelection={{ selected, label: translator(locale)('sessions.quotes.quote'), select(keys, value) { const next = new Set(selected); for (const key of keys) if (value) next.add(key); else next.delete(key); setSelected(next); } }}
      timelineStart={empty ? null : <EarlierConversation baseUrl="http://fixture/" transport={earlierTransport} directory={earlierDirectory}
        sessions={[{ hostId: 'local', providerId: 'claude', nativeSessionId: 'earlier', title: SAMPLE.earlier }, { hostId: 'local', providerId: 'claude', nativeSessionId: 'oldest', title: SAMPLE.oldest }]}
        readCached={() => undefined} />}
      actions={{
        ...(respond ? { respondToInteraction: respond } : {}),
        ...(goalParam ? { executeCommand: goalExecute } : {}),
        sendMessage: async () => {}, retryMessage: async () => {}, deleteMessage: () => {}, editPrompt: async () => {}, cancel: async () => {},
        loadOlder: async () => { await new Promise(resolve => setTimeout(resolve, 300)); throw new Error('Earlier activity could not be loaded.'); },
      }} {...props} />;
  return params.get('pages') === '1' || withEvents ? <WithPage>{workbench}</WithPage> : workbench;
}

function Fixture() {
  const [selected, setSelected] = useState<ReadonlySet<string>>();
  const respond = params.get('respond') === 'none' ? undefined : () => new Promise<void>(() => {});
  if (params.get('layout') === 'bot') return <ToastProvider><BotFixture conversation={({ subagent, workSession, ...extra }) => <EveryKindWorkbench selected={selected} setSelected={setSelected} respond={respond} setInspected={() => {}}
    {...(workSession ? { sessionIdentity: { hostId: 'mac', providerId: 'claude', ...workSession } } : {})}
    {...(subagent ? { sessionIdentity: { hostId: 'mac', providerId: 'claude', ...subagent },
      state: { ...currentState(), agent: { ...currentState().agent!, capabilities: { ...currentState().agent!.capabilities, sendMessage: params.get('input') === 'open' } } } } : {})} {...extra} />} /></ToastProvider>;
  return <Conversation />;
}

createRoot(document.getElementById('root')!).render(<LocaleProvider language={deviceChoices().language}><MotionProvider><Fixture /></MotionProvider></LocaleProvider>);
