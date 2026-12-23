// Bot presence on builder states, with no Relay: the Chats roster with one bot in each presence (online, dormant, working, needs you, offline for a missing
// provider, a failed open, a Host away and a Host in its reconnect grace, a resting bot, and two online bots with work going on for them: sub-sessions, a subagent), the conversation header's second line for each, and a
// bot's details with its status log, and a bot's conversation fold of its sub-sessions and subagents beside its header, both from one source (`?view=fold`).
// `?view=roster|header|details|fold` picks one (default roster), `?state=dormant|offline|online|abnormal` the record the details read,
// `?width=<px>` the details' column. What the person asks of the status log is recorded on `window.presenceActions`.
import { createRoot } from 'react-dom/client';
import { USAGE_VERIFICATION_STEP, createWindowView, type AgentChildSession, type PresenceRecord, type TaskView, type WindowGroup } from '@orchardworks/agent-remote-protocol';
import { delegatedWork, translator } from '@orchardworks/agent-client';
import { AgentChildSessionList, LocaleProvider } from '@orchardworks/agent-client-web/react';
import { MotionProvider } from '@orchardworks/agent-client-web/primitives';
import { bindLanguage } from '@orchardworks/agent-client-web/browser';
import { projectBotRoster, type BotRosterOptions } from '../../src/kernel/bot-roster.js';
import { presenceView } from '../../src/kernel/bot-presence-view.js';
import { BotRoster } from '../../src/features/chats/BotRoster.js';
import { AssistantTopBar } from '../../src/features/chats/AssistantTopBar.js';
import { AssistantDetails } from '../../src/conversation/assistant/AssistantDetails.js';
import '../../src/session-view-styles';
import '../../src/features/chats/bot-workspace.css';
import './orchard-primitives.css';

const params = new URLSearchParams(location.search);
const zh = document.documentElement.lang.startsWith('zh') || navigator.language.startsWith('zh');
const t = translator(zh ? 'zh' : 'en');
const view = params.get('view') ?? 'roster';
const NOW = Date.now();
(window as unknown as { presenceActions: unknown[] }).presenceActions = [];

type Case = { id: string; name: string; host: string; activity: 'idle' | 'running' | 'waiting' | 'offline'; residency?: { resident: boolean; openFailure?: string }; provider?: boolean; asleep?: true;
  delegated?: { subSessions: number; subagents: number } };
const cases: Case[] = [
  { id: 'online', name: 'Atlas', host: 'mac', activity: 'idle', residency: { resident: true } },
  { id: 'dormant', name: 'Reviewer', host: 'mac', activity: 'idle', residency: { resident: false } },
  { id: 'working', name: 'Builder', host: 'mac', activity: 'running', residency: { resident: true } },
  { id: 'needs_you', name: 'Scribe', host: 'mac', activity: 'waiting', residency: { resident: true } },
  { id: 'missing', name: 'Planner', host: 'mac', activity: 'idle', residency: { resident: false }, provider: false },
  { id: 'failed', name: 'Tester', host: 'mac', activity: 'idle', residency: { resident: false, openFailure: 'native_unresponsive' } },
  { id: 'away', name: 'Courier', host: 'away', activity: 'offline' },
  { id: 'grace', name: 'Runner', host: 'grace', activity: 'offline' },
  { id: 'resting', name: 'Sleepy', host: 'mac', activity: 'idle', residency: { resident: false }, asleep: true },
  { id: 'delegated', name: 'Mentor', host: 'mac', activity: 'idle', residency: { resident: true }, delegated: { subSessions: 2, subagents: 0 } },
  { id: 'helped', name: 'Guide', host: 'mac', activity: 'idle', residency: { resident: true }, delegated: { subSessions: 0, subagents: 1 } },
];
const hosts: Record<string, { online: boolean; reconnecting?: true; name: string }> = { mac: { online: true, name: 'Mac mini' }, away: { online: false, name: 'Studio' }, grace: { online: false, reconnecting: true, name: 'Laptop' } };
const byNative = new Map(cases.map(item => [item.id, item]));
const group: WindowGroup = { window: { schemaVersion: 3, id: 'g', revision: 0, title: 'Team', selectedPrimaryViewId: 'online', selectedViewId: 'online',
  views: cases.map(item => createWindowView(item.id, { hostId: item.host, providerId: 'claude', nativeSessionId: item.id, title: item.name }, 'primary')) },
  bots: { rank: 'a', members: Object.fromEntries(cases.map(item => [item.id, { name: item.name, ...(item.asleep ? { asleep: true as const } : {}) }])) } } as WindowGroup;
const options: BotRosterOptions = { status: session => byNative.get(session.nativeSessionId)!.activity, host: hostId => hosts[hostId], t,
  residency: session => byNative.get(session.nativeSessionId)?.residency, provider: () => ({ name: 'Claude', available: true }),
  workingSubSessions: session => byNative.get(session.nativeSessionId)?.delegated?.subSessions ?? 0, reply: () => ({ replyAt: NOW - 3_600_000, preview: 'Done.' }) };
const model = projectBotRoster([group], [], options);
// One bot's provider is missing on its Host: its row's facts say so.
for (const section of model.sections) for (const row of section.rows) if (byNative.get(row.session.nativeSessionId)?.provider === false) {
  row.presenceFacts = { ...row.presenceFacts, provider: { name: 'Claude', available: false } };
}
// One bot's native subagent runs: its row's facts carry it as the subagent list would.
for (const section of model.sections) for (const row of section.rows) {
  const delegated = byNative.get(row.session.nativeSessionId)?.delegated;
  if (delegated) row.presenceFacts = { ...row.presenceFacts, delegated };
}

const record = (state: string): PresenceRecord => {
  // The online bot has answered the person before: its record carries how long they waited for its first word; the others have none.
  if (state === 'online') return { botId: 'b_1', current: { state: 'online', since: NOW - 3_600_000 }, actions: ['release'], history: [{ at: NOW - 3_600_000, from: 'dormant', to: 'online', previousMs: 8 * 3_600_000 }],
    firstReply: { medianMs: 3_200, p90Ms: 8_400, lastMs: 2_100, turns: 27 } };
  if (state === 'dormant') return { botId: 'b_1', current: { state: 'dormant', since: NOW - 600_000 }, actions: ['prepare'], history: [{ at: NOW - 600_000, from: 'online', to: 'dormant', previousMs: 45 * 60_000 }, { at: NOW - 3_000_000, to: 'online' }] };
  return { botId: 'b_1', current: { state: 'offline', since: NOW - 120_000, reason: 'open_failed', failure: 'native_unresponsive', abnormal: 'offline', incidentId: 'inc-abc12345', hostId: 'mac' }, actions: ['retry'],
    history: [{ at: NOW - 120_000, from: 'online', to: 'offline', reason: 'open_failed', failure: 'native_unresponsive', hostId: 'mac', previousMs: 3 * 3_600_000, abnormal: 'offline', incidentId: 'inc-abc12345', repeats: 2 },
      { at: NOW - 3 * 3_600_000, from: 'dormant', to: 'online', previousMs: 90_000 }, { at: NOW - 4 * 3_600_000, to: 'dormant' }] };
};

function Header({ item }: { item: Case }) {
  const presence = presenceView({ activity: item.activity, asleep: !!item.asleep, host: hosts[item.host]!, ...(item.residency ? { residency: item.residency } : {}),
    ...(item.provider === false ? { provider: { name: 'Claude', available: false } } : {}), ...(item.delegated ? { delegated: item.delegated } : {}) }, t);
  return <div className="fixture-header" data-case={item.id}><AssistantTopBar id={item.id} name={item.name} presence={presence} detailsOpen={false} onToggleDetails={() => {}} /></div>;
}

function Details() {
  const state = params.get('state') ?? 'abnormal';
  let current = record(state);
  const presence = presenceView({ activity: 'idle', asleep: false, host: hosts.mac!, residency: state === 'online' ? { resident: true } : state === 'dormant' ? { resident: false } : { resident: false, openFailure: 'native_unresponsive' } }, t)!;
  const log = { read: async () => current, names: { host: 'Mac mini', provider: 'Claude' }, openIncident: (id: string) => { (window as unknown as { presenceActions: unknown[] }).presenceActions.push({ incident: id }); },
    act: async (action: 'prepare' | 'retry' | 'release') => {
      (window as unknown as { presenceActions: unknown[] }).presenceActions.push({ action });
      current = action === 'release' ? record('dormant') : record('online');
      return current;
    } };
  return <aside aria-label="Details" className="lab-assistant-details orchard-panel" style={{ width: Number(params.get('width') ?? 360), height: '100dvh', overflow: 'auto', boxSizing: 'border-box', padding: 0, display: 'flex', flexDirection: 'column' }}>
    <AssistantDetails surface="panel" onClose={() => {}} assistant={{ id: 'online', name: 'Atlas', presence, statusLog: log }} />
  </aside>;
}

/** One bot session's delegated work: what the header's halo counts and what the fold lists are the same lists. */
const minutesAgo = (minutes: number) => NOW - minutes * 60_000;
const subSessions: TaskView[] = [
  { taskId: 'docs', title: zh ? '写使用指南' : 'Write the guide', state: 'working', lastWork: { title: zh ? '正在写第二节' : 'Writing section two', at: minutesAgo(1) }, worker: { hostId: 'mac', providerId: 'claude' }, owner: { hostId: 'mac', providerId: 'claude', nativeSessionId: 'delegated' }, createdAt: minutesAgo(20), updatedAt: minutesAgo(1) },
  { taskId: 'audit', title: zh ? '旧的审计' : 'Old audit', state: 'ended', worker: { hostId: 'mac', providerId: 'claude' }, owner: { hostId: 'mac', providerId: 'claude', nativeSessionId: 'delegated' }, createdAt: minutesAgo(200), updatedAt: minutesAgo(120) },
];
const subagents: AgentChildSession[] = [
  { nativeSessionId: 'review', title: zh ? '审查改动' : 'Review the change', status: 'closed', observation: 'live', createdAt: new Date(minutesAgo(12)).toISOString(), updatedAt: new Date(minutesAgo(4)).toISOString() },
  { nativeSessionId: 'lint', title: zh ? '检查格式' : 'Check formatting', status: 'closed', observation: 'live', createdAt: new Date(minutesAgo(12)).toISOString(), updatedAt: new Date(minutesAgo(6)).toISOString() },
];
function Fold() {
  // `?quiet=1`: only work that ended long ago, which the fold does not show at all.
  // `?idle=1`: the guide's turn ended 20 minutes ago; it is live and holds its context, but does no work.
  const quiet = params.has('quiet'), idle = params.has('idle');
  const tasks = quiet ? subSessions.filter(item => item.state === 'ended')
    : params.has('paused') ? subSessions.map(item => item.state === 'working' ? { ...item, updatedAt: minutesAgo(90), currentStep: USAGE_VERIFICATION_STEP } : item)
    : idle ? subSessions.map(item => item.state === 'working' ? { ...item, state: 'idle' as const, result: { outcome: 'finished' as const, text: 'Done.', at: minutesAgo(20) }, updatedAt: minutesAgo(20) } : item)
    : subSessions;
  const agents = quiet || idle ? [] : subagents;
  const presence = presenceView({ activity: 'idle', asleep: false, host: hosts.mac!, residency: { resident: true }, delegated: delegatedWork(tasks, agents) }, t);
  const record = (entry: unknown) => { (window as unknown as { presenceActions: unknown[] }).presenceActions.push(entry); };
  return <div className="fixture-page" style={{ maxWidth: 720 }}>
    <div className="fixture-header" data-case="fold"><AssistantTopBar id="delegated" name="Mentor" presence={presence} detailsOpen={false} onToggleDetails={() => {}} /></div>
    <AgentChildSessionList children={agents} subSessions={tasks} collapsible now={NOW} label={t('timeline.delegated.label')}
      onOpenSubSession={taskId => record({ subSession: taskId })} onOpenChildSession={child => record({ subagent: child.nativeSessionId })} />
  </div>;
}

function Fixture() {
  if (view === 'details') return <Details />;
  if (view === 'fold') return <Fold />;
  if (view === 'header') return <div className="fixture-page">{cases.map(item => <Header key={item.id} item={item} />)}</div>;
  return <div className="fixture-page"><div className="fixture-roster" style={{ width: Number(params.get('width') ?? 360) }}>
    <BotRoster model={model} groups={[group]} onSelect={() => {}} directoryControls={null} hostName={id => hosts[id]?.name ?? id} compact={params.has('compact')} /></div></div>;
}

createRoot(document.getElementById('root')!).render(<LocaleProvider language={bindLanguage(document, localStorage, window)}><MotionProvider><Fixture /></MotionProvider></LocaleProvider>);
