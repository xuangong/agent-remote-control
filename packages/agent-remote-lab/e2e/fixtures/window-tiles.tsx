/// <reference types="vite/client" />
// A Window of 1 to 4 tiles in the real Workbench (?tiles=N, default 3; ?bots=1 makes its group a group of bots), each tile a
// long conversation; ?workbench=1 makes the Window the workbench of the standing bot Reviewer, with its main tile first and a kept sub-session second; ?docks=N docks 1 or 2 more sessions beside them, and ?working=tile-2,… names the sessions that are working.
// ?settings gives each session a model and an effort setting, ?users=N makes every Nth row a message of the person's, and ?background=1 gives each session a long command running in the background.
// The Window workspace answers from memory and the sessions from a recorded transport; no Relay runs.
import { createRoot } from 'react-dom/client';
import { applyGroupOperation, createWindowView, type WindowGroup } from '@orchardworks/agent-remote-protocol';
import { RemoteTeamClient, WindowWorkspaceClient, type HttpWebSocketTransport, type RemoteAgentTransport, type RemoteTransportListener } from '@orchardworks/agent-client';
import { App } from '../../src/App.js';
import { SessionDirectoryClient } from '../../src/kernel/directory-client.js';
import { SessionStarsClient } from '../../src/features/sessions/session-stars-client.js';
import { replicaState } from '../../src/test/fixtures.js';
import { browserLocale } from '@orchardworks/agent-client-web/react';
import '../../src/session-view-styles.js';
import { trackFocusModality } from '../../src/kernel/focus-modality.js';

const stopTrackingFocus = trackFocusModality(document);
if (import.meta.hot) import.meta.hot.dispose(stopTrackingFocus);

const params = new URLSearchParams(location.search);
const count = Math.max(1, Math.min(4, Number(params.get('tiles') ?? 3)));
const baseUrl = location.origin + '/u/alice/';
// The sample data is in the reader's language: a Chinese fixture shows Chinese sample data, an English one English.
const zh = browserLocale() === 'zh';
// ?cast=guide shows the user guide's workbench: Atlas's conversation, the sub-session csv-backend whose goal is done, and csv-ui.
const guide = params.get('cast') === 'guide';
// The guide's Atlas wears the picture it has in every Chats image.
const ATLAS_PICTURE = { shape: 'triangle', color: '#ff8a3d', gaze: 1 } as const;
const guideTitles = zh ? ['规划 2.0 发布', 'csv-backend', 'csv-ui'] : ['Plan the 2.0 release', 'csv-backend', 'csv-ui'];
const binding = (index: number) => ({ hostId: 'host', providerId: 'recorded', nativeSessionId: `tile-${index}`,
  title: guide && guideTitles[index - 1] ? guideTitles[index - 1]! : zh ? `用 LOCAL 和 OK 回答，第 ${index} 块` : `Reply with the words LOCAL and OK, tile ${index}` });
/** What each session of the guide's workbench has said. */
const guideSay = (agentId: string, index: number): string => {
  const lines = zh ? {
    'tile-1': ['**早报，Sam**\n\n- 昨天完成：CSV 导出的后端\n- 在等你：批准上线', '我把后端和界面分给了两个子会话，都审过之后告诉你。', '后端已经合并；界面还在写。'],
    'tile-2': ['导出接口 `/orders/export.csv` 已经写好，按行流式输出。', '新增 14 个测试，`pnpm test` 连续三次通过。', '目标完成：`pnpm test` 连续三次通过。'],
    'tile-3': ['正在写订单页的“导出”按钮和下载状态。', '按钮在导出时显示进度，失败时给出重试。', '等后端合并后接上真实接口。'] } : {
    'tile-1': ['**Morning briefing, Sam**\n\n- Finished: the CSV export backend\n- Waiting for you: approve the production deploy', 'I split the work into two sub-sessions and will tell you when both are reviewed.', 'The backend is merged; the UI is still being written.'],
    'tile-2': ['The export endpoint `/orders/export.csv` is written and streams rows.', 'Added 14 tests; `pnpm test` passes three times in a row.', 'Goal reached: `pnpm test` passes three times in a row.'],
    'tile-3': ['Writing the Export button and its download state on the orders page.', 'The button shows progress while it exports and offers a retry on failure.', 'Wiring it to the real endpoint once the backend is merged.'] };
  const own = lines[agentId as keyof typeof lines] ?? lines['tile-1'];
  return own[index % own.length]!;
};
const docks = Math.max(0, Math.min(2, Number(params.get('docks') ?? 0)));
const working = new Set((params.get('working') ?? '').split(',').filter(Boolean));
const statusOf = (nativeSessionId: string) => working.has(nativeSessionId) ? 'running' as const : 'idle' as const;
const settings = params.has('settings') ? [
  { id: 'model', category: 'model' as const, label: 'Model', value: 'recorded-large', mutable: true, scope: 'session' as const, options: [{ value: 'recorded-large', label: 'Recorded Large' }, { value: 'recorded-small', label: 'Recorded Small' }] },
  { id: 'effort', category: 'model' as const, label: 'Reasoning effort', value: 'medium', mutable: true, scope: 'session' as const, options: [{ value: 'low', label: 'low' }, { value: 'medium', label: 'medium' }] },
] : undefined;
const backgroundTasks = params.has('background') ? [{ id: 'watch', kind: 'command' as const, status: 'running' as const, startedAt: '2026-11-20T05:10:00Z',
  title: `pnpm --filter @orchardworks/agent-remote-lab exec vitest --watch --reporter=verbose ${'src/conversation/ConversationComposer.test.tsx '.repeat(6)}` }] : undefined;
const userEvery = Math.max(0, Number(params.get('users') ?? 0));
const workbench = params.has('workbench');
// ?width=N sets every tile's width and ?folded=tile-N,… folds the named tiles, to see a tile at a given width and as a rail.
const tileWidth = Number(params.get('width') ?? 0);
const folded = new Set((params.get('folded') ?? '').split(',').filter(Boolean));
const views = [...Array.from({ length: count }, (_, index) => {
  const created = createWindowView(`v${index + 1}`, binding(index + 1), 'primary');
  const view = { ...created, ...(tileWidth ? { width: tileWidth } : {}), ...(folded.has(`tile-${index + 1}`) ? { collapsed: true } : {}) };
  // A bot's workbench: the first tile is the bot's main session, the second a sub-session the person kept; neither is named by its place in the Window.
  return workbench && index === 0 ? { ...view, feature: { kind: 'bot', id: 'b_' + '1'.repeat(32) }, bindingPolicy: 'managed' as const }
    : workbench && index === 1 ? { ...view, binding: { ...view.binding!, title: guide ? guideTitles[1]! : 'Fix the tests' }, feature: { kind: 'sub', id: 't1' } } : view;
}),
  ...Array.from({ length: docks }, (_, index) => createWindowView(`d${index + 1}`, binding(count + index + 1), 'dock'))];
let group: WindowGroup = { window: { schemaVersion: 3, id: 'tiles', revision: 1, title: guide ? (zh ? '工作室' : 'Studio') : zh ? '窗口' : 'Tiles', selectedPrimaryViewId: 'v1', selectedViewId: 'v1', views },
  ...(guide ? { bots: { rank: 'm', members: { v1: { name: 'Atlas', ...(guide ? { picture: ATLAS_PICTURE } : {}) }, v2: { name: guideTitles[1] }, v3: { name: guideTitles[2] } } } as never }
    : params.has('bots') ? { bots: { rank: 'm', members: {} } } : {}) };
localStorage.setItem(`agent-remote:recovery:${baseUrl}:shared-window:tiles`, JSON.stringify(group));
if (!params.has('window')) history.replaceState(null, '', `${location.pathname}${location.search ? `${location.search}&` : '?'}window=tiles`);

// The Window workspace, from memory.
const reviewer: WindowGroup = { window: { schemaVersion: 3, id: 'reviewer-chat', revision: 1, title: guide ? (zh ? '和 Atlas 聊天' : 'Chat with Atlas') : 'Reviewer', selectedPrimaryViewId: 'r1', selectedViewId: 'r1',
  views: [createWindowView('r1', { hostId: 'host', providerId: 'recorded', nativeSessionId: 'reviewer-main', title: 'Reply with the words LOCAL and OK' }, 'primary')] },
  bots: { rank: 'a', members: { r1: { botId: 'b_' + '1'.repeat(32), name: guide ? 'Atlas' : 'Reviewer', ...(guide ? { picture: ATLAS_PICTURE } : {}) }, ...(guide ? { r2: { botId: 'b_' + '2'.repeat(32), name: 'Reviewer', picture: { shape: 'circle', color: '#3d8bff', gaze: 2 } } } : {}) } } as never };
WindowWorkspaceClient.prototype.listGroups = async () => workbench ? [reviewer, group] : [group];
WindowWorkspaceClient.prototype.inspect = async () => group as never;
WindowWorkspaceClient.prototype.changes = (_id, _revision, signal) => new Promise((_resolve, reject) => { signal.addEventListener('abort', () => reject(signal.reason), { once: true }); });
WindowWorkspaceClient.prototype.mutate = async (_id, mutation) => {
  group = applyGroupOperation(group, mutation.operation as never);
  return { ...group, result: { operationId: mutation.operationId, status: 'committed', revision: group.window.revision, committedAt: Date.now(), expiresAt: Date.now() + 86_400_000 } } as never;
};

// ?cast=guide gives Atlas's inbox the board the ledger beside the workbench shows.
if (guide) {
  const at = Date.now(), item = (key: number, title: string, status: string, assignee: string, extra: object = {}) => ({ key, title, status, assignee, links: [], version: 1, changedAt: {}, updatedBy: 'b_' + '1'.repeat(32), updatedAt: at - 30 * 60_000, ...extra });
  const items = zh ? [item(1, 'CSV 导出的后端', 'done', 'self', { result: '已合并。', closedAt: at - 3_600_000 }), item(2, 'CSV 导出的界面', 'working', 'b_' + '2'.repeat(32)), item(3, '更新发布说明', 'open', 'self')]
    : [item(1, 'CSV export backend', 'done', 'self', { result: 'Merged.', closedAt: at - 3_600_000 }), item(2, 'CSV export UI', 'working', 'b_' + '2'.repeat(32)), item(3, 'Update the release notes', 'open', 'self')];
  const inbox = { id: 'inbox-atlas', status: 'active', title: 'Atlas', createdAt: at, updatedAt: at, revision: 1, operationId: 'inbox-atlas', messages: [],
    members: [{ id: 'm1', hostId: 'host', providerId: 'recorded', role: 'leader', name: 'Atlas', nativeSessionId: 'tile-1', creation: 'ready', responsibility: '', activity: 'idle', summary: '', updatedAt: at }],
    inbox: { botId: 'b_' + '1'.repeat(32), board: { next: 4, plan: { text: zh ? '给订单页加 CSV 导出，审过之后告诉 Sam。' : 'Add CSV export to the orders page and tell Sam when it is reviewed.', version: 1, changes: [] }, items } } };
  RemoteTeamClient.prototype.list = async () => [inbox as never];
}
// Every directory client of the page, the ones a Window makes per Host included.
SessionDirectoryClient.prototype.list = async () => ({ items: views.map(view => ({ ...view.binding!, state: statusOf(view.binding!.nativeSessionId), createdAt: '2026-11-20', updatedAt: '2026-11-20' })), hasMore: false, revision: '1' });
SessionDirectoryClient.prototype.workspaces = async () => ({ workspaces: [] });
SessionDirectoryClient.prototype.attach = async (_providerId, nativeSessionId) => ({ agentId: nativeSessionId, nativeSessionId });
// No favorites: without an answer the page would say the favorites failed, in a toast over the last tile's composer.
SessionStarsClient.prototype.snapshot = async () => ({ stars: [], folders: [], revision: 0 });
const directory = new SessionDirectoryClient(baseUrl, undefined, 'host');
const TOTAL = guide ? 3 : 24;
const entries = (agentId: string) => Array.from({ length: TOTAL }, (_, index) => ({ providerId: 'recorded', seqStart: index + 1, seqEnd: index + 1, timestamp: '2026-11-20T05:20:00Z',
  sourceSeqRanges: [{ startSeq: index + 1, endSeq: index + 1 }], collapsed: [], resources: [],
  item: userEvery && (index + 1) % userEvery === 0
    ? { type: 'user_message' as const, messageId: `${agentId}-${index + 1}`, text: zh ? `${agentId} 的第 ${index + 1} 个问题` : `Question ${index + 1} of ${agentId}` }
    : guide ? { type: 'assistant_message' as const, messageId: `${agentId}-${index + 1}`, text: guideSay(agentId, index) }
    : { type: 'assistant_message' as const, messageId: `${agentId}-${index + 1}`, text: zh ? `${agentId} 的第 ${index + 1} 条。${'不能被遮住的对话文字。'.repeat(3)}` : `Item ${index + 1} of ${agentId}. ${'Readable conversation text that must stay uncovered. '.repeat(3)}` } }));
const snapshot = (agentId: string) => ({ ...replicaState.agent!, id: agentId, status: statusOf(agentId), runtimeInfo: { ...replicaState.agent!.runtimeInfo, sessionId: agentId, status: statusOf(agentId), ...(settings ? { settings } : {}), ...(backgroundTasks ? { backgroundTasks } : {}),
  ...(guide && agentId === 'tile-2' ? { goal: { objective: zh ? 'pnpm test 连续三次通过' : 'pnpm test passes three times in a row', status: 'complete' as const, iterations: 4, tokensUsed: 41_200, timeUsedSeconds: 1260, actions: [] } } : {}) } });
const transport: RemoteAgentTransport & Pick<HttpWebSocketTransport, 'listProviders' | 'createAgent' | 'resumeAgent'> = {
  listProviders: async () => [{ providerId: 'recorded', displayName: 'Recorded' }],
  createAgent: async () => { throw new Error('Creation is not used'); },
  resumeAgent: async () => { throw new Error('Resume is not used'); },
  fetchSnapshot: async agentId => ({ protocolVersion: '1.8.0', type: 'agent_snapshot', payload: snapshot(agentId) }),
  fetchTimeline: async agentId => ({ protocolVersion: '1.8.0', type: 'timeline_page', payload: {
    requestId: 'history', agentId, direction: 'tail', epoch: 'fixture', reset: false, staleCursor: false, gap: false,
    window: { minSeq: 1, maxSeq: TOTAL, nextSeq: TOTAL + 1 }, startCursor: { epoch: 'fixture', seq: 1 }, endCursor: { epoch: 'fixture', seq: TOTAL },
    hasOlder: false, hasNewer: false, error: null, entries: entries(agentId),
  } }),
  onDiagnostic: () => () => {}, onProtocolMessage: () => () => {},
  connect(agentId, listener: RemoteTransportListener) {
    queueMicrotask(() => listener.onOpen());
    return { close: () => {}, send: message => {
      if (message.type === 'negotiate' && message.observation === 'activity') {
        listener.onMessage({ protocolVersion: '1.8.0', type: 'negotiated' });
        listener.onMessage({ protocolVersion: '1.8.0', type: 'agent_activity', payload: { agentId, status: statusOf(agentId) } });
      } else if (message.type === 'negotiate') {
        listener.onMessage({ protocolVersion: '1.8.0', type: 'negotiated' });
        listener.onMessage({ protocolVersion: '1.8.0', type: 'agent_snapshot', payload: snapshot(agentId) });
      } else if (message.type === 'timeline_subscription') {
        listener.onMessage({ protocolVersion: '1.8.0', type: 'timeline_subscribed', payload: { requestId: message.payload.requestId, agentIds: [agentId] } });
      }
    } };
  },
};
const hostService = { hosts: async () => ({ hosts: [{ id: 'host', name: 'Work Mac', online: true, providers: [{ providerId: 'recorded', displayName: 'Recorded' }] }] }),
  pair: async () => { throw new Error('Pairing is not used'); } };
createRoot(document.getElementById('root')!).render(<App baseUrl={baseUrl} userScoped transport={transport} directory={directory} hostService={hostService}
  account={{ name: 'Alice Example', ready: true, openSecurity: () => {}, signOut: () => {} }} />);
