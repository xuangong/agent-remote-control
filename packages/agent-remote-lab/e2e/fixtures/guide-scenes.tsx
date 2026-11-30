// The scenes of the user guide (docs/guide.md) as one Relay-free page: the Workbench's Bot mode with the guide's cast (Atlas the primary bot, its
// staff Reviewer and Windows Worker, the shop-web repository), over in-memory state. `scripts/guide-images.mjs` opens it with `?cast=guide&layout=bot&mode=bot&section=notes&bot=chief`
// and drives it like a person: it picks a details tab, opens Settings, types into the composer. Flags: `?goal=1` gives the conversation a completed goal,
// `?pages=1` pins Atlas's team page, `?mention=1` shows the Reviewer's answer to an @mention. The words follow the browser's language.
import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import { createReplicaState } from '@orchardworks/agent-client';
import { buildEveryKindConversation, TimelineRows } from '@orchardworks/agent-client/testing';
import type { AgentSessionGoal, Board, BoardItem, Routine, Team, TeamTask } from '@orchardworks/agent-remote-protocol';
import { bindAppearance } from '@orchardworks/agent-client-web/browser';
import { browserLocale, LocaleProvider, TaskDirectoryContext, type AskLine, type PageView, type TaskDirectory } from '@orchardworks/agent-client-web/react';
import { MotionProvider } from '@orchardworks/agent-client-web/primitives';
import { deviceChoices } from '../../src/kernel/device-choices.js';
import { LabWorkbench } from '../../src/conversation/LabWorkbench.js';
import type { AssistantRef } from '../../src/conversation/assistant/AssistantDetails.js';
import { taskDirectory } from '../../src/features/tasks/task-directory.js';
import { ToastProvider } from '../../src/kernel/Toast.js';
import '../../src/session-view-styles';
import { BotFixture } from './assistant-layouts.js';
import { trackFocusModality } from '../../src/kernel/focus-modality.js';

const stopTrackingFocus = trackFocusModality(document);
if (import.meta.hot) import.meta.hot.dispose(stopTrackingFocus);

const params = new URLSearchParams(location.search);
bindAppearance(document, localStorage).set('light');
localStorage.setItem('agent-remote:process-mode', 'concise');
const zh = browserLocale() === 'zh';
document.documentElement.lang = zh ? 'zh-CN' : 'en';
const now = Date.now();
const MIN = 60_000, HOUR = 3_600_000;
const ids = { atlas: 'b_' + '1'.repeat(32), reviewer: 'b_' + '2'.repeat(32), worker: 'b_' + '3'.repeat(32) };
const names: Record<string, string> = { [ids.atlas]: 'Atlas', [ids.reviewer]: 'Reviewer', [ids.worker]: 'Windows Worker' };

const words = zh ? {
  ask: '每个工作日 8:00 给我一份早报：昨天完成了什么、谁在做什么、有什么在等我、无人值守的工作今天花了多少。',
  briefing: ['**早报，Sam（工作日 8:00）**', '', '- **昨天完成：** 订单页 CSV 导出的后端（Reviewer 已审），登录跳转的修复', '- **正在做：** Windows Worker 在做桌面版构建；Reviewer 在审 CSV 导出的界面',
    '- **在等你：** 批准 CSV 导出上线到生产环境', '- **无人值守的花费，今天：** ≈ $1.01', '', '主分支是绿的。'].join('\n'),
  mentionQuestion: 'CSV 导出这个改动可以发布吗？', mentionAnswer: '可以。它只动了导出模块，有测试覆盖，也不碰生产数据。发布后看一小时的错误率就行。',
  pageTitle: '团队页', rows: [['任务', '负责人', '状态'], ['CSV 导出后端', 'Atlas，Studio Mac', '已完成'], ['CSV 导出界面', 'Reviewer，Studio Mac', '审查中'],
    ['桌面版构建', 'Windows Worker，Build box', '进行中']], goal: 'pnpm test 连续三次通过',
  mission: '你是 Atlas，是 `shop-web` 仓库的技术负责人。保持主分支一直是绿的，合并前先审查改动，大一点的任务交给子会话去做。动到生产环境之前先问我。',
  plan: '给订单页加 CSV 导出：后端和界面分成两个子会话，都审过之后告诉 Sam。', items: ['CSV 导出的后端', 'CSV 导出的界面', '桌面版构建', '更新发布说明'], done: ['修复登录跳转'],
  subs: ['csv-backend', 'csv-ui', 'flaky-tests'], steps: ['正在写导出的界面', '在修不稳定的测试'], routines: ['工作日早报', '安静时检查', 'GitHub 推送'], routinePrompt: '审查推送的提交，并对有风险的改动留言。',
  facts: ['喜欢早上收到简短的状态。', '预发布集群叫 orchard-stage。'], pageBody: '# 团队页\n\n谁负责什么。',
} : {
  ask: 'Every weekday at 8:00, brief me: what finished since yesterday, who is working on what, anything waiting for me, and what unattended work cost today.',
  briefing: ['**Morning briefing, Sam (weekdays 8:00)**', '', '- **Finished since yesterday:** the CSV export backend (reviewed), the login redirect fix', '- **Working now:** Windows Worker on the desktop build; Reviewer on the CSV export UI',
    '- **Waiting for you:** approve the CSV export for production', '- **Unattended work, today:** ≈ $1.01', '', 'The main branch is green.'].join('\n'),
  mentionQuestion: 'Is the CSV export change safe to ship?', mentionAnswer: 'Yes. It only touches the export module, it has tests, and it never reads production data. Watch the error rate for the first hour.',
  pageTitle: 'Team page', rows: [['Task', 'Owner', 'Status'], ['CSV export backend', 'Atlas on Studio Mac', 'done'], ['CSV export UI', 'Reviewer on Studio Mac', 'in review'],
    ['Desktop build', 'Windows Worker on Build box', 'working']], goal: 'pnpm test passes three times in a row',
  mission: 'You are Atlas, my engineering lead for the `shop-web` repository. Keep the main branch green, review changes before they merge, and hand larger tasks to sub-sessions. Ask me before anything that touches production.',
  plan: 'Add CSV export to the orders page: the backend and the UI in separate sub-sessions, and tell Sam when both are reviewed.', items: ['CSV export backend', 'CSV export UI', 'Desktop build', 'Update the release notes'], done: ['Fix the login redirect'],
  subs: ['csv-backend', 'csv-ui', 'flaky-tests'], steps: ['Writing the export UI', 'Fixing the flaky tests'], routines: ['Weekday briefing', 'Quiet-time check', 'GitHub push'], routinePrompt: 'Review the pushed commits and comment on risky changes.',
  facts: ['Prefers short status updates in the morning.', 'The staging cluster is called orchard-stage.'], pageBody: '# Team page\n\nWho owns what.',
};

const table = (rows: string[][]) => [`| ${rows[0]!.join(' | ')} |`, `| ${rows[0]!.map(() => '---').join(' | ')} |`, ...rows.slice(1).map(row => `| ${row.join(' | ')} |`)].join('\n');
const teamPage: PageView = { pageId: 'pg_0a1b2c3d4e5f', botId: ids.atlas, bot: 'Atlas', title: words.pageTitle, contents: table(words.rows), version: 4, updatedAt: now - 12 * MIN, team: true };

// The conversation: the request, then the briefing the routine delivered.
const rows = new TimelineRows('claude', now - 26 * HOUR);
rows.user(words.ask, { key: 'ask', turnId: 't1' });
rows.assistant(zh ? '好的，我建了一个工作日 8:00 的例程。' : 'Done. I set a routine for weekdays at 8:00.', { key: 'ack', turnId: 't1' });
rows.assistant(words.briefing, { key: 'briefing', turnId: 't2' });
const built = buildEveryKindConversation({ locale: zh ? 'zh' : 'en' });
const goal: AgentSessionGoal | undefined = params.has('goal') ? { objective: words.goal, status: 'complete', iterations: 4, tokensUsed: 41_200, timeUsedSeconds: 1260, actions: [] } : undefined;
const base = createReplicaState();
const state = { ...base, agent: { ...built.snapshot, status: 'idle' as const, activeTurn: null, runtimeInfo: { ...built.snapshot.runtimeInfo, sessionId: 'chief-session', status: 'idle' as const, ...(goal ? { goal } : {}) } },
  pendingInteractions: [], outgoingMessages: [], timeline: { ...base.timeline, epoch: 'guide', initialized: true, entries: rows.entries, nextSeq: rows.entries.length + 1, hasOlder: false } };

// Sub-sessions, the board, routines and the rest of Atlas's details.
const owner = { hostId: 'mac', providerId: 'claude', nativeSessionId: 'chief-session' };
function subSession(id: string, title: string, task: Partial<TeamTask>): Team {
  const member = { hostId: 'mac', providerId: 'claude', responsibility: '', activity: 'idle' as const, summary: '', updatedAt: now };
  return { id, operationId: id, revision: 1, title, status: 'active', createdAt: now - 3 * HOUR, updatedAt: now - 40 * MIN, source: { ...owner, title: 'Atlas' }, messages: [],
    members: [{ ...member, id: `${id}-w`, role: 'leader', name: title, creation: 'ready', nativeSessionId: `${id}-session` }, { ...member, id: `${id}-o`, role: 'requester', name: 'Atlas', creation: 'ready', nativeSessionId: owner.nativeSessionId }],
    task: { title, brief: 'Collect it.', state: 'working', createdAt: now - 3 * HOUR, updatedAt: now - 40 * MIN, ...task } as TeamTask } as Team;
}
const teams: Team[] = [
  subSession('t_ui', words.subs[1]!, { state: 'working', currentStep: words.steps[0]! }),
  subSession('t_backend', words.subs[0]!, { state: 'idle', lastWork: { title: words.items[0]!, at: now - 40 * MIN } }),
  subSession('t_flaky', words.subs[2]!, { state: 'ended', result: { outcome: 'finished', text: 'Done.', at: now - 5 * HOUR } }),
];
const item = (key: number, extra: Partial<BoardItem>): BoardItem => ({ key, title: `Item ${key}`, status: 'open', assignee: 'self', links: [], version: 1, changedAt: {}, updatedBy: ids.atlas, updatedAt: now - 30 * MIN, ...extra });
const board: Board = { next: 7, plan: { text: words.plan, version: 2, changes: [] }, items: [
  item(1, { title: words.items[0]!, status: 'done', result: 'Merged.', closedAt: now - HOUR }), item(2, { title: words.items[1]!, status: 'working', assignee: ids.reviewer }),
  item(3, { title: words.items[2]!, status: 'working', assignee: ids.worker }), item(4, { title: words.items[3]! }), item(5, { title: words.done[0]!, status: 'done', result: 'Deployed.', closedAt: now - 20 * HOUR })] };
const base0 = { anchor: now - 86_400_000, runCount: 0 } as const;
let routines: Routine[] = [
  { ...base0, id: 'r1', name: words.routines[0]!, by: 'bot', schedule: { kind: 'weekdays', days: [1, 2, 3, 4, 5], time: '08:00' }, dueAt: now + 23 * HOUR, runCount: 3, prompt: words.ask,
    runs: [{ n: 3, trigger: 'schedule', dueAt: now - HOUR, state: 'done', usd: 0.36, tokens: 61_000 }] },
  { ...base0, id: 'r2', name: words.routines[1]!, by: 'person', schedule: { kind: 'quiet', minutes: 30 }, dueAt: now + 20 * MIN, runs: [] },
  { ...base0, id: 'r3', name: words.routines[2]!, by: 'person', schedule: { kind: 'event' }, hook: { id: 'a'.repeat(12), hash: 'b'.repeat(64) }, prompt: words.routinePrompt, runs: [] },
];
const choices = [{ botId: ids.reviewer, name: 'Reviewer' }, { botId: ids.worker, name: 'Windows Worker' }];

const asks: AskLine[] = params.has('mention') ? [{ id: 'ask-1', botId: ids.reviewer, bot: 'Reviewer', avatarId: 'builder', picture: { shape: 'circle', color: '#3d8bff', gaze: 2 }, text: words.mentionQuestion, at: now - 4 * MIN, answer: { text: words.mentionAnswer, at: now - 3 * MIN } }] : [];
const directory: TaskDirectory = { ...taskDirectory(teams, () => {}), pages: () => params.has('pages') ? [teamPage] : [], asks: () => asks,
  bots: () => choices, ask: async () => {} };

function Scenes() {
  const [mission, setMission] = useState(words.mission);
  const [facts, setFacts] = useState(words.facts.map((text, index) => ({ id: `f${index}`, text })));
  const [primary, setPrimary] = useState(true);
  const [, bump] = useState(0);
  const change = async (apply: () => void) => { apply(); bump(count => count + 1); };
  const detailsOf = (extra: Partial<AssistantRef>): Partial<AssistantRef> => ({ ...extra, role: zh ? '主机器人' : 'Primary bot',
    where: { host: 'Studio Mac', online: true, provider: 'Claude Code', earlier: [] },
    sessions: { ...extra.sessions!, time: now - 3 * MIN, directory: '/Users/sam/projects/shop-web', sessionId: 'chief-session' },
    tasks: directory.owned(owner), bots: choices, board: { board, name: id => names[id] ?? id, choices, staffBoard: () => undefined, canOpen: () => true, open: () => {}, save: async () => ({ items: [] }) },
    routines: { routines, zone: 'UTC', botPaused: false, models: [{ value: 'default', label: 'Default' }, { value: 'sonnet', label: 'Sonnet' }, { value: 'haiku', label: 'Haiku' }],
      hookUrl: token => `https://relay.example.com/hooks/sam/${token}`, rotateHook: async name => ({ token: `${name.length}abc123abc12.` + 'x'.repeat(43) }),
      pauseBot: async () => {}, save: async spec => { await change(() => { routines = [...routines.filter(routine => routine.name !== spec.name), { ...base0, id: spec.name, name: spec.name, by: 'person', schedule: spec.schedule, runs: [] }]; });
        return spec.schedule.kind === 'event' ? { token: 'abc123abc123.' + 'y'.repeat(43) } : undefined; },
      pause: async () => {}, remove: async () => {}, test: async () => {} },
    pages: [teamPage], process: { mode: 'concise', device: 'concise', chooseForAssistant: () => {}, chooseForDevice: () => {} },
    mission: { text: mission, save: setMission }, memory: { facts, save: next => setFacts([...next]) },
    chief: { choices: [], move: async () => {} }, primary: { current: primary, eligible: true, set: async next => setPrimary(next) },
    workLog: [{ seq: 1, at: now - 3 * MIN, where: 'Atlas', question: words.mentionQuestion, answer: words.mentionAnswer }], answering: [{ teamId: 't1', conversation: 'Atlas', lastAt: now - 3 * MIN, count: 1 }] });
  const conversation = (props: Parameters<Parameters<typeof BotFixture>[0]['conversation']>[0]) => {
    const atlas = props.details.id === 'chief';
    return <LabWorkbench state={state as never} sessionStatus="ready" draftSessionKey={`guide-${props.details.id}`} assistant={props.assistant} headingMode={props.headingMode}
      details={atlas ? detailsOf(props.details) : props.details} childrenFor={props.childrenFor} visible={props.visible}
      actions={{ sendMessage: async () => {}, retryMessage: async () => {}, deleteMessage: () => {}, editPrompt: async () => {}, cancel: async () => {}, loadOlder: async () => {} }} />;
  };
  return <TaskDirectoryContext.Provider value={directory}><ToastProvider><BotFixture conversation={conversation} /></ToastProvider></TaskDirectoryContext.Provider>;
}
createRoot(document.getElementById('root')!).render(<LocaleProvider language={deviceChoices().language}><MotionProvider><Scenes /></MotionProvider></LocaleProvider>);
