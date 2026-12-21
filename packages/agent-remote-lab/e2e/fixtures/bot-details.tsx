// A standing bot's whole details panel: the real AssistantDetails over in-memory state, with every part a bot can have (card actions, a
// board, routines, pages, sessions with a handoff chain, sub-sessions with a framed title, staff, mission, memory, chief, primary mark, model
// settings and files). `?width=<px>` sets the panel's column (default 320), `?surface=sheet|panel` forces the phone's sheet or the panel (a narrow window shows the sheet), `?tab=routines|setup`
// opens a tab, `?longName=1` gives the bot and its sub-sessions long names. What the person changes is recorded on `window.detailsChanges`.
// The words follow the browser's language. The panel sits in the host's own frame: a sticky "Details" bar over a scrolling column.
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { BackgroundModelChoices, Board, BoardItem, BotFact, Routine, Team, TeamTask } from '@orchardworks/agent-remote-protocol';
import { noPricedWords } from '@orchardworks/agent-client';
import { LocaleProvider, TaskDirectoryContext, useTranslate, type PageView } from '@orchardworks/agent-client-web/react';
import { AgentSessionSettings } from '@orchardworks/agent-client-web/testing';
import { bindLanguage } from '@orchardworks/agent-client-web/browser';
import { AssistantDetails, type AssistantRef } from '../../src/conversation/assistant/AssistantDetails.js';
import { taskDirectory } from '../../src/features/tasks/task-directory.js';
import { replicaState } from '../../src/test/fixtures.js';
import { IconButton } from '../../src/ui/IconButton.js';
import '../../src/session-view-styles';
import '../../src/features/chats/bot-workspace.css';
import './orchard-primitives.css';

const params = new URLSearchParams(location.search);
const zh = document.documentElement.lang.startsWith('zh') || navigator.language.startsWith('zh');
const long = params.has('longName');
const tab = (['routines', 'setup'] as const).find(name => name === params.get('tab')) ?? 'now';
const now = Date.now();
const ids = { chief: 'b_' + '1'.repeat(32), tracker: 'b_' + '2'.repeat(32), regression: 'b_' + '3'.repeat(32) };
const names: Record<string, string> = { [ids.chief]: 'Chief of staff', [ids.tracker]: 'Release tracker', [ids.regression]: 'Regression run' };
const changes: unknown[] = (window as unknown as { detailsChanges: unknown[] }).detailsChanges = [];
const owner = { hostId: 'mac', providerId: 'claude', nativeSessionId: 'chief' };

function subSession(id: string, title: string, task: Partial<TeamTask>): Team {
  const member = { hostId: 'mac', providerId: 'claude', responsibility: '', activity: 'idle' as const, summary: '', updatedAt: now };
  return { id, operationId: id, revision: 1, title, status: 'active', createdAt: now - 600_000, updatedAt: now - 2_520_000, source: { ...owner, title: 'Chief of staff' }, messages: [],
    members: [{ ...member, id: `${id}-w`, role: 'leader', name: title, creation: 'ready', nativeSessionId: `${id}-session` },
      { ...member, id: `${id}-o`, role: 'requester', name: 'Chief of staff', creation: 'ready', nativeSessionId: owner.nativeSessionId }],
    task: { title, brief: 'Collect it.', state: 'working', createdAt: now - 600_000, updatedAt: now - 2_520_000, ...task } as TeamTask } as Team;
}
const teams: Team[] = [
  subSession('t_csv', long ? 'csv-totals-exporter-for-the-quarterly-finance-review-with-a-very-long-working-name' : 'csv-totals', { state: 'idle', lastWork: { title: 'Export the totals', at: now - 2_520_000 } }),
  subSession('t_form', 'csv-form', { state: 'working', currentStep: 'Checking the form fields' }),
  subSession('t_framed', '[Message from Reviewer · m2fbe591d179b] Reviewer ready on shop-web', { state: 'idle' }),
  subSession('t_wait', 'Release notes writer', { state: 'needs_input', waiting: { reason: 'interaction', text: 'Run npm run notes?', since: now - 30_000 } }),
  subSession('t_old', 'Changelog check', { state: 'ended', result: { outcome: 'finished', text: 'Done.', at: now - 7_200_000 } }),
];
const directory = taskDirectory(teams, () => {}, async (taskId, action) => { changes.push({ taskId, action }); });

const item = (key: number, extra: Partial<BoardItem>): BoardItem => ({ key, title: `Item ${key}`, status: 'open', assignee: 'self', links: [], version: 1, changedAt: {}, updatedBy: ids.chief, updatedAt: now - 600_000, ...extra });
const board: Board = { next: 5, plan: { text: 'Cut the 2.0 release: the tracker watches the build and the notes follow once it is green.', version: 2, changes: [{ at: now - 3_600_000, by: ids.chief, why: 'The build broke on Tuesday.' }] },
  items: [item(1, { title: 'Release 2.0 end to end, with the changelog and the announcement text', status: 'working', assignee: ids.tracker, report: 'Build is red on main.' }),
    item(2, { title: 'Write the release notes', parent: 1 }), item(3, { title: 'Update the website', status: 'done', result: 'Deployed.', closedAt: now - 86_400_000 })] };

const routines: Routine[] = [
  { id: 'r1', name: 'Morning check', by: 'bot', schedule: { kind: 'weekdays', days: [1, 2, 3, 4, 5], time: '08:30' }, anchor: now - 86_400_000, runCount: 1, dueAt: now + 5 * 3_600_000,
    runs: [{ n: 1, trigger: 'schedule', dueAt: now - 86_400_000, state: 'done', usd: 0.0214, tokens: 48_000 }] },
  { id: 'r2', name: 'Weekly summary', by: 'person', schedule: { kind: 'weekdays', days: [5], time: '17:00' }, anchor: now - 86_400_000, runCount: 0, paused: true, runs: [] },
];
const reviewRoutine: Routine = { id: 'review', name: 'review', by: 'system', review: true, schedule: { kind: 'quiet', minutes: 10 }, anchor: now - 86_400_000, runCount: 1, maxRunsPerDay: 3,
  runs: [{ n: 1, trigger: 'schedule', dueAt: now - 10_800_000, startedAt: now - 10_800_000, state: 'done', usd: 0.031, tokens: 28_000, model: 'claude-haiku-4-5', modelSource: 'automatic', reason: 'saved 2, rejected 1' }] };
// ?unpriced shows a provider whose models have no price: nothing priced can be chosen, and the bot's own model works in the small sessions.
const unpriced = params.has('unpriced');
const choices: BackgroundModelChoices = unpriced
  ? { label: 'Claude Code', listed: true, flag: 'no priced model', models: [{ value: 'claude-haiku-4-5' }, { value: 'claude-sonnet-4-5' }], resolved: { source: 'fallback', flags: ['no priced model'] } }
  : { label: 'Claude Code', listed: true, automatic: 'claude-haiku-4-5', models: [{ value: 'claude-haiku-4-5', usd: 0.025 }, { value: 'claude-sonnet-4-5', usd: 0.075 }], resolved: { model: 'claude-haiku-4-5', source: 'automatic' } };
const reviewEntries = [{ at: now - 10_800_000, run: 1, kind: 'memory' as const, op: 'add' as const, id: 'f3a9c1d2', after: 'The repo uses pnpm workspaces.' },
  { at: now - 10_800_000, run: 1, kind: 'about' as const, op: 'replace' as const, id: 'f77b0a31', before: 'Prefers long answers.', after: 'Prefers short answers.' },
  { at: now - 10_800_000, run: 1, kind: 'skill' as const, op: 'add' as const, id: 'release-checklist', after: 'v1' }];
const pages: PageView[] = [{ pageId: 'p1', botId: ids.chief, bot: 'Chief of staff', title: 'Release status', contents: '## Status\n\nThe build is red on main.', version: 3, updatedAt: now - 1_800_000 },
  { pageId: 'p2', botId: ids.chief, bot: 'Chief of staff', title: 'Team handbook', contents: 'How we work.', version: 1, updatedAt: now - 86_400_000, team: true }];
const sessionOf = (id: string, title: string) => ({ hostId: 'mac', providerId: 'claude', nativeSessionId: id, title });
const chainNow = sessionOf('chief-session', long ? 'Reply with the words LOCAL and OK joined by a hyphen, and nothing else' : 'Plan the 2.0 release');

function Settings() {
  const t = useTranslate();
  void t;
  const state = { ...replicaState, agent: { ...replicaState.agent!, status: 'idle' as const, capabilities: { ...replicaState.agent!.capabilities, sessionSettings: true }, settingChanges: [],
    runtimeInfo: { ...replicaState.agent!.runtimeInfo, status: 'idle' as const, model: 'model-a', settings: [
      { id: 'model', category: 'model', label: 'Model', value: 'model-a', mutable: true, scope: 'session', options: [{ value: 'model-a', label: 'Model A' }, { value: 'model-b', label: 'Model B' }] },
      { id: 'approval', category: 'permissions', label: 'Approval policy', value: 'ask', mutable: true, scope: 'session', options: [{ value: 'ask', label: 'Ask' }, { value: 'allow', label: 'Allow' }] }] } } };
  const [view, setView] = useState<Parameters<typeof AgentSessionSettings>[0]['view']>();
  return <AgentSessionSettings state={state as never} presentation="list" disabled={false} view={view} busy={false} onView={setView} onPendingChange={() => {}} onSelect={async () => {}} />;
}

function Fixture() {
  const t = useTranslate();
  const [mission, setMission] = useState('Keep the 2.0 release on track and tell me when something blocks it.');
  const [personality, setPersonality] = useState('A dry, precise reviewer.');
  const [explicitReview, setExplicitReview] = useState(new URLSearchParams(location.search).has('explicitReview'));
  const [reviewPaused, setReviewPaused] = useState(false), [reviewModel, setReviewModel] = useState(''), [undone, setUndone] = useState<number[]>([]);
  const [facts, setFacts] = useState<BotFact[]>([{ id: 'f3a9c1d2', text: 'The repo uses pnpm workspaces.', via: 'review' as const, at: now - 10_800_000 }, { id: 'f1', text: 'Prefers short status updates in the morning.' }, { id: 'f2', text: 'The staging cluster is called orchard-stage.' }]);
  const [primary, setPrimary] = useState(false);
  const [chief, setChief] = useState<string | undefined>();
  const record = (kind: string, value: unknown) => { changes.push({ [kind]: value }); };
  const assistant: AssistantRef = {
    id: ids.chief, name: long ? 'Reply with the words LOCAL and OK joined by a hyphen, and nothing else' : names[ids.chief]!, role: 'Coordinator', label: 'Studio',
    action: { label: 'Pin to a workbench', icon: 'pin', onSelect: () => record('pin', true) },
    actions: [{ label: 'Label…', onSelect: () => {} }, { label: 'Sleep', onSelect: () => {} }, { kind: 'separator' }, { label: 'Remove assistant…', destructive: true, onSelect: () => {} }],
    setPicture: picture => record('picture', picture), rename: name => record('rename', name),
    where: { host: 'Mac mini', online: true, provider: 'Claude Code', earlier: ['Codex'] },
    sessions: { chain: { open: async () => true, navigation: { roleKey: 'chief', history: false, session: chainNow, current: chainNow, predecessor: sessionOf('chief-earlier', 'Earlier notes'), ancestors: [sessionOf('chief-oldest', 'Oldest notes')] } as never },
      time: now - 120_000, directory: '/Users/sam/projects/orchard', sessionId: 'chief-session',
      subagents: [{ nativeSessionId: 'chief-explore', title: 'Explore the notes folder', status: 'idle', createdAt: new Date(now - 3_600_000).toISOString() }], openSubagent: () => {} },
    tasks: directory.owned(owner), bots: [{ botId: ids.tracker, name: names[ids.tracker]! }, { botId: ids.regression, name: names[ids.regression]! }],
    board: { board, name: id => names[id] ?? id, choices: [{ botId: ids.tracker, name: names[ids.tracker]! }], staffBoard: () => undefined, canOpen: () => true, open: () => {}, save: async edit => { record('board', edit); return { items: [] }; } },
    review: { bot: 'Chief of staff', routine: { ...reviewRoutine, ...(explicitReview ? { model: 'claude-sonnet-4-5' } : {}), ...(reviewPaused ? { paused: true as const } : {}) }, background: { provider: 'Claude Code', choices, ownModel: 'Model A', ...(reviewModel ? { override: reviewModel } : {}) }, models: [{ value: 'claude-haiku-4-5', label: 'Haiku' }, { value: 'claude-sonnet-4-5', label: 'Sonnet' }],
      entries: reviewEntries.map((entry, index) => undone.includes(index) ? { ...entry, undone: true as const } : entry),
      clearReviewModel: async () => { record('clearReview', true); setExplicitReview(false); },
      setPaused: async paused => { record('reviewPaused', paused); setReviewPaused(paused); }, setModel: async model => { record('reviewModel', model); setReviewModel(model); },
      undo: async index => { record('reviewUndo', index); if (reviewEntries[index]?.kind !== 'memory') return false; setUndone(current => [...current, index]); return true; } },
    routines: { routines: [...routines, reviewRoutine], zone: 'UTC', ...(unpriced ? { backgroundWarning: noPricedWords('Claude Code', 'Model A', t) } : {}), botPaused: false, pauseBot: async paused => { record('pauseBot', paused); }, save: async spec => { record('routine', spec); return undefined; },
      pause: async () => {}, remove: async () => {}, test: async () => {} },
    pages, process: { mode: 'concise', device: 'concise', chooseForAssistant: mode => record('process', mode), chooseForDevice: () => {} },
    mission: { text: mission, guidance: 'Answer messages at once; run long work in sub-sessions and report the evidence.', save: text => { record('mission', text); setMission(text); },
      versions: [{ at: Date.UTC(2026, 11, 9, 8, 0), by: 'Tracker', byBot: ids.tracker, why: 'Learned the release gate.', mission: 'Keep the release on track.' },
        { at: Date.UTC(2026, 11, 10, 9, 30), by: 'Chief', byBot: ids.tracker, why: 'It ran every tier itself; it plans and delegates now.', mission: 'Keep the 2.0 release on track and tell me when something blocks it.', guidance: 'Answer messages at once; run long work in sub-sessions and report the evidence.' }] },
    personality: { text: personality, save: text => { record('personality', text); setPersonality(text); } },
    memory: { facts, save: next => { record('memory', next); setFacts([...next]); } },
    chief: { choices: [{ botId: ids.tracker, name: names[ids.tracker]! }], ...(chief ? { current: { botId: chief, name: names[chief]! } } : {}), move: async next => { record('chief', next); setChief(next ?? undefined); } },
    primary: { current: primary, eligible: true, set: async next => { record('primary', next); setPrimary(next); } },
    workLog: [{ seq: 1, at: now - 3_600_000, where: 'Design review', question: 'Is the build green?', answer: 'Not yet: the retry test fails.' }],
    answering: [{ teamId: 't1', conversation: 'Design review', lastAt: now - 600_000, count: 2 }],
    settings: <Settings />,
    files: [{ path: '/Users/sam/projects/orchard/docs/release-notes-2.0.md', source: 'change', change: 'modified', entryKey: 'e1', additions: 12, deletions: 3 },
      { path: '/Users/sam/projects/orchard/CHANGELOG.md', source: 'change', change: 'added', entryKey: 'e2' }, { path: '/tmp/build.log', source: 'resource', entryKey: 'e3' }],
    openFile: () => {},
  };
  const sheet = params.has('surface') ? params.get('surface') === 'sheet' : innerWidth < 700;
  return <TaskDirectoryContext.Provider value={directory}>{sheet ? <AssistantDetails assistant={assistant} surface="sheet" onClose={() => {}} defaultTab={tab} />
    : <aside aria-label="Details" className="lab-assistant-details orchard-panel" style={{ width: Number(params.get('width') ?? 320), height: '100dvh', overflow: 'auto', boxSizing: 'border-box', padding: 0, display: 'flex', flexDirection: 'column' }}>
      <header className="lab-assistant-details-head"><h2>{zh ? '详情' : 'Details'}</h2><IconButton icon="close" label="Close details" onClick={() => {}} /></header>
      <AssistantDetails assistant={assistant} surface="panel" onClose={() => {}} defaultTab={tab} /></aside>}</TaskDirectoryContext.Provider>;
}
createRoot(document.getElementById('root')!).render(<LocaleProvider language={bindLanguage(document, localStorage, window)}><Fixture /></LocaleProvider>);
