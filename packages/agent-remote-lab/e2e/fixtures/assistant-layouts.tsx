// Bot mode's real layout on builder states: three assistants of one group, with Chief's conversation of every kind. The
// workspace applies group operations in memory, the navigation is the Workbench's own (the URL's mode, section and bot).
import { useRef, useState, type ReactNode } from 'react';
import { applyGroupOperation, createWindowView, type WindowGroup, type WindowGroupOperation } from '@orchardworks/agent-remote-protocol';
import { applyMoveSteps, type MoveStep } from '../../src/kernel/assistant-groups.js';
import { appendedRank } from '../../src/kernel/bot-roster.js';
import { translator } from '@orchardworks/agent-client';
import { browserLocale } from '@orchardworks/agent-client-web/react';
import { AssistantAvatar } from '@orchardworks/agent-client-web/primitives';
import { BotWorkspace, type BotWorkspaceProps } from '../../src/features/chats/BotWorkspace.js';
import { useWorkbenchMode } from '../../src/kernel/useWorkbenchMode.js';
import { projectBotRoster } from '../../src/kernel/bot-roster.js';
import { unopenableSessions } from '../../src/kernel/ended-work-sessions.js';
import type { SessionActivityStatus } from '../../src/kernel/session-activity-status.js';
import type { SessionSurfaceDescriptor } from '../../src/conversation/SessionConversationSurfaces.js';
import type { AssistantRef } from '../../src/conversation/assistant/AssistantDetails.js';
import { AssistantNamesContext } from '../../src/kernel/names-context.js';
import { accountNames } from '../../src/kernel/assistant-names.js';
import { HttpPreviewClient } from '@orchardworks/agent-client';
import { NavigationRail } from '../../src/shell/NavigationRail.js';
import { TabBar } from '../../src/shell/TabBar.js';
import { useDeviceLink } from '../../src/kernel/DeviceLinkIndicator.js';
import { SettingsPage, type SettingsContext } from '../../src/features/settings/SettingsPage.js';
import { usePhoneLayout } from '../../src/kernel/usePhoneLayout.js';
import type { RemoteHost } from '../../src/kernel/remote-host.js';
import { DesktopFrame, useDetailsBeside } from '../../src/shell/DesktopFrame.js';
import { shownAssistantName } from '../../src/kernel/window-title.js';
import { settingsChainClient } from './settings-chain-view.js';

// ?cast=guide gives the page the cast of the user guide (docs/guide.md): Atlas the primary bot with its staff Reviewer and Windows Worker.
const guide = new URLSearchParams(location.search).get('cast') === 'guide';
const binding = (id: string, title: string) => ({ hostId: 'mac', providerId: 'claude', nativeSessionId: `${id}-session`, title });
/** The sample data in the reader's language: a Chinese fixture shows Chinese sample data, an English one English. */
export const SAMPLE = guide ? { names: ['Atlas', 'Reviewer', 'Windows Worker'], group: browserLocale() === 'zh' ? '工作室' : 'Studio', ask: browserLocale() === 'zh' ? '为什么慢了？' : 'Why the delay?', reply: browserLocale() === 'zh' ? '桌面版构建通过了' : 'The desktop build is green',
    earlier: 'Earlier notes', oldest: 'Oldest notes', current: browserLocale() === 'zh' ? '规划 2.0 发布' : 'Plan the 2.0 release', subagent: 'Explore the notes folder', helper: (index: number) => `Helper ${index}`, label: 'Tester',
    longLabel: 'Release engineering and on-call lead', research: 'Research', researchers: ['Scout', 'Gauge'], probe: 'Probe', own: [['Ink', 'Draft the release notes'], ['Rice', 'Check the weekly report']] as const }
  : browserLocale() === 'zh'
  ? { names: ['团团', '软糖', '石子'], group: '笔记', ask: '为什么慢了？', reply: '看完啦，有 3 点想法', earlier: '之前的笔记', oldest: '最早的笔记', current: '整理 IM 原则',
    subagent: '看看 notes 文件夹', helper: (index: number) => `助手 ${index}`, label: '测试', longLabel: '发布工程与值班负责人',
    research: '研究', researchers: ['小探', '量尺'], probe: '探针', own: [['墨点', '起草发布说明'], ['米粒', '检查周报']] as const }
  : { names: ['Chief', 'Builder', 'Reviewer'], group: 'Notes', ask: 'Why the delay?', reply: 'Done reading, I have 3 thoughts', earlier: 'Earlier notes', oldest: 'Oldest notes',
    current: 'Chief', subagent: 'Explore the notes folder', helper: (index: number) => `Helper ${index}`, label: 'Tester', longLabel: 'Release engineering and on-call lead',
    research: 'Research', researchers: ['Scout', 'Gauge'], probe: 'Probe', own: [['Ink', 'Draft the release notes'], ['Rice', 'Check the weekly report']] as const };
export const ASSISTANTS = [
  { id: 'chief', title: SAMPLE.names[0]!, picture: { shape: 'triangle', color: '#ff8a3d', gaze: 1 }, activity: guide ? 'idle' : 'waiting' },
  { id: 'builder', title: SAMPLE.names[1]!, picture: { shape: 'circle', color: '#3d8bff', gaze: 2 }, activity: 'running' },
  { id: 'reviewer', title: SAMPLE.names[2]!, picture: { shape: 'sideways', color: '#8b6cff', gaze: 3 }, activity: 'idle', reply: SAMPLE.reply },
] as const;
// ?assistants=N adds quiet assistants after the three, for a list that scrolls.
const extra = Math.max(0, Number(new URLSearchParams(location.search).get('assistants') ?? 0) - ASSISTANTS.length);
// ?longName=1 gives Chief a long name, as a bot whose session is titled by its first prompt has.
// ?longName=1 also titles Chief's session with its first prompt, as a real session often is.
const longName = new URLSearchParams(location.search).has('longName');
const LONG = 'Reply with the words LOCAL and OK joined by a hyphen, and nothing else';
const chiefName = longName ? LONG : SAMPLE.names[0]!;
const currentTitle = longName ? LONG : SAMPLE.current;
// ?longTags=1 gives Builder a long label and makes Chief the primary assistant: the tags a row must keep off its name's line.
const longTags = new URLSearchParams(location.search).has('longTags');
/** `?host=offline`: the Relay's word on the Host is that it is offline. */
const hostFacts = () => ({ online: new URLSearchParams(location.search).get('host') !== 'offline', name: 'Mac mini' });
const quiet = Array.from({ length: extra }, (_, index) => ({ id: `helper-${index + 1}`, title: SAMPLE.helper(index + 1) }));
// Chief is pinned and has an Ask; Builder carries a label; Reviewer is Chief's Side, so its row shows the role tag.
// A Side follows the view it is attached to, as a Window keeps it, so the group stays valid for the group operations.
const views = [ASSISTANTS[0], ...(guide ? [ASSISTANTS[1], ASSISTANTS[2]] : [ASSISTANTS[2], ASSISTANTS[1]]), ...quiet].map(item => item.id === 'reviewer' && !guide ? { ...createWindowView(item.id, binding(item.id, item.title), 'attached'), attachedTo: 'chief' }
  : createWindowView(item.id, binding(item.id, item.id === 'chief' ? chiefName : item.title), 'primary'));
views.push({ ...createWindowView('chief-ask', { ...binding('chief-ask', SAMPLE.ask) }, 'float'), bindingPolicy: 'managed', closeWith: 'chief', feature: { kind: 'ask', id: 'ask-1' } });
// ?subagents=1 gives Chief three native subagents it opened (working, waiting for you, done) and Builder one; each is an attached view
// bound with its parent, as opening a subagent in Chats saves it. ?stray=1 adds two subagents an earlier build saved as assistants.
const withSubagents = new URLSearchParams(location.search).has('subagents');
const withStray = new URLSearchParams(location.search).has('stray');
const SUBAGENT_WORDS = browserLocale() === 'zh'
  ? [{ id: 'explore', parent: 'chief', title: '看看 notes 文件夹', activity: 'running' }, { id: 'checklist', parent: 'chief', title: '核对发布清单', activity: 'waiting' }, { id: 'audit', parent: 'chief', title: '检查日志', activity: 'idle' }, { id: 'lint', parent: 'builder', title: '跑一遍 lint', activity: 'running' }] as const
  : [{ id: 'explore', parent: 'chief', title: 'Explore the notes folder', activity: 'running' }, { id: 'checklist', parent: 'chief', title: 'Check the release checklist', activity: 'waiting' }, { id: 'audit', parent: 'chief', title: 'Audit the logs', activity: 'idle' }, { id: 'lint', parent: 'builder', title: 'Run the linter', activity: 'running' }] as const;
// ?longtitles=1 gives Chief's first subagent and first work session titles far wider than any sidebar, as a bot's own title for a sub-session can be.
const longTitles = new URLSearchParams(location.search).has('longtitles');
const LONG_TITLE = browserLocale() === 'zh' ? '在线状态光环、工作席位、不稳定的进程测试，以及更多需要一起处理的事情和非常长的说明文字' : 'Presence halo, work seats, flaky process tests, and a great many more things to handle together with a very long explanation';
const SUBAGENTS = SUBAGENT_WORDS.map((item, index) => longTitles && index === 0 ? { ...item, title: `${LONG_TITLE} (subagent)` } : item);
// ?oldsubagents=1 adds subagents of Chief that ended hours ago, which wait behind Earlier.
const OLD_SUBAGENT_WORDS = browserLocale() === 'zh'
  ? [{ id: 'old-docs', parent: 'chief', title: '整理文档索引', activity: 'idle', ago: 180 }, { id: 'old-deps', parent: 'chief', title: '升级依赖', activity: 'idle', ago: 600 }] as const
  : [{ id: 'old-docs', parent: 'chief', title: 'Index the docs', activity: 'idle', ago: 180 }, { id: 'old-deps', parent: 'chief', title: 'Upgrade the dependencies', activity: 'idle', ago: 600 }] as const;
const OLD_SUBAGENTS = new URLSearchParams(location.search).has('oldsubagents') ? OLD_SUBAGENT_WORDS : [];
/** When each subagent last did something, in minutes before now: the done one of Chief ended a few minutes ago. */
const subagentAgo: Record<string, number> = { explore: 0, checklist: 2, audit: 4, lint: 1, 'stray-checklist': 10, ...Object.fromEntries(OLD_SUBAGENTS.map(item => [item.id, item.ago])) };
const subagentActivityAt = (session: { nativeSessionId: string }) => { const ago = subagentAgo[session.nativeSessionId.replace(/-session$/, '')]; return ago === undefined ? undefined : Date.now() - ago * 60_000; };
// Chief's subagent in its details ended five minutes ago, so the default list shows it; with ?children=many (a long-running bot's
// many subagents) it carries no time and waits behind Earlier with the old ones.
const exploreEndedRecently = new URLSearchParams(location.search).get('children') !== 'many';
const subagentBinding = (item: { id: string; parent: string; title: string }) => ({ ...binding(item.id, item.title), parentNativeSessionId: `${item.parent}-session` });
// An attached view follows the view it is attached to, as a Window keeps its views.
if (withSubagents) for (const item of [...SUBAGENTS, ...OLD_SUBAGENTS]) {
  const last = views.reduce((found, view, index) => view.id === item.parent || view.attachedTo === item.parent || (found >= 0 && view.attachedTo?.startsWith('sub-') && views[found]?.attachedTo === item.parent) ? index : found, -1);
  views.splice(last + 1, 0, { ...createWindowView(`sub-${item.id}`, subagentBinding(item), 'attached'), attachedTo: item.parent });
}
if (withStray) views.push(createWindowView('stray-checklist', subagentBinding({ id: 'stray-checklist', parent: 'chief', title: browserLocale() === 'zh' ? '核对迁移脚本' : 'Check the migration' }), 'primary'),
  createWindowView('stray-lost', subagentBinding({ id: 'stray-lost', parent: 'gone', title: browserLocale() === 'zh' ? '清理临时文件' : 'Clean temp files' }), 'primary'));
// ?worksessions=1 gives Chief two work sessions (sub-sessions it started: working, waiting for you), each an attached view bound with
// the bot it works for, as opening a sub-session in Chats saves it. ?workstray=1 adds two a person opened from the bot's details before
// the Relay marked them: plain views, one of a bot that is gone.
const withWorkSessions = new URLSearchParams(location.search).has('worksessions');
const withWorkStray = new URLSearchParams(location.search).has('workstray');
const WORKSESSIONS = (browserLocale() === 'zh'
  ? [{ id: 'board', title: '搭建状态看板', activity: 'running' }, { id: 'notes', title: '撰写发布说明', activity: 'waiting' }]
  : [{ id: 'board', title: 'Build the status board', activity: 'running' }, { id: 'notes', title: 'Write the release notes', activity: 'waiting' }]).map((item, index) => longTitles && index === 0 ? { ...item, title: LONG_TITLE } : item);
const workOwner = (bot: string) => ({ hostId: 'mac', providerId: 'claude', nativeSessionId: `${bot}-session` });
const workBinding = (item: { id: string; title: string }, bot = 'chief') => ({ ...binding(item.id, item.title), subSessionOf: workOwner(bot) });
if (withWorkSessions) for (const item of WORKSESSIONS) {
  const last = views.reduce((found, view, index) => view.id === 'chief' || view.attachedTo === 'chief' ? index : found, -1);
  views.splice(last + 1, 0, { ...createWindowView(`work-${item.id}`, workBinding(item), 'attached'), attachedTo: 'chief' });
}
// ?endedwork=1 gives Chief three work sessions whose sub-sessions ended: 5 minutes ago, 2 hours ago (behind Earlier), and 10 minutes
// ago with no history kept on the Relay, which cannot be opened.
const withEndedWork = new URLSearchParams(location.search).has('endedwork');
const ENDED_WORK = browserLocale() === 'zh'
  ? [{ id: 'lifecycle', title: '原生进程生命周期', ago: 5 }, { id: 'archive', title: '归档旧日志', ago: 120 }, { id: 'lost', title: '清理旧分支', ago: 10 }]
  : [{ id: 'lifecycle', title: 'Native process lifecycle', ago: 5 }, { id: 'archive', title: 'Archive the old logs', ago: 120 }, { id: 'lost', title: 'Prune old branches', ago: 10 }];
if (withEndedWork) {
  for (const item of ENDED_WORK) {
    const last = views.reduce((found, view, index) => view.id === 'chief' || view.attachedTo === 'chief' ? index : found, -1);
    views.splice(last + 1, 0, { ...createWindowView(`work-${item.id}`, workBinding(item), 'attached'), attachedTo: 'chief' });
  }
  unopenableSessions.add(binding('lost', ''));
}
const workEndedAt = (session: { nativeSessionId: string }) => {
  const item = withEndedWork ? ENDED_WORK.find(each => `${each.id}-session` === session.nativeSessionId) : undefined;
  return item ? Date.now() - item.ago * 60_000 : undefined;
};
if (withWorkStray) views.push(createWindowView('stray-work', workBinding({ id: 'stray-work', title: browserLocale() === 'zh' ? '起草更新日志' : 'Draft the changelog' }), 'primary'),
  createWindowView('stray-work-lost', workBinding({ id: 'stray-work-lost', title: browserLocale() === 'zh' ? '整理旧笔记' : 'Sort the old notes' }, 'gone'), 'primary'));
const GUIDE_BOTS = { atlas: 'b_' + '1'.repeat(32), reviewer: 'b_' + '2'.repeat(32), worker: 'b_' + '3'.repeat(32) };
const activityOf = (session: { nativeSessionId: string }) => (ASSISTANTS.find(item => `${item.id}-session` === session.nativeSessionId)?.activity
  ?? [...SUBAGENTS, ...OLD_SUBAGENTS].find(item => `${item.id}-session` === session.nativeSessionId)?.activity ?? WORKSESSIONS.find(item => `${item.id}-session` === session.nativeSessionId)?.activity ?? 'unknown') as SessionActivityStatus;
const initialGroup: WindowGroup = {
  window: { schemaVersion: 3, id: 'notes', revision: 0, title: SAMPLE.group, selectedPrimaryViewId: 'chief', selectedViewId: 'chief', views },
  // Each assistant has its own name, stored with its details as a bot's first edit stores it.
  bots: { rank: 'm', members: { ...Object.fromEntries(quiet.map(item => [item.id, { name: item.title }])), ...Object.fromEntries(ASSISTANTS.map(item => [item.id, { name: item.title, picture: item.picture }])),
    chief: { name: chiefName, picture: ASSISTANTS[0].picture, pinned: true, ...(longTags || guide ? { primary: true } : {}), ...(guide ? { botId: GUIDE_BOTS.atlas } : {}) },
    builder: { name: ASSISTANTS[1].title, picture: ASSISTANTS[1].picture, ...(guide ? { botId: GUIDE_BOTS.reviewer, chief: GUIDE_BOTS.atlas } : { label: longTags ? SAMPLE.longLabel : SAMPLE.label }) },
    ...(guide ? { reviewer: { name: ASSISTANTS[2].title, picture: ASSISTANTS[2].picture, botId: GUIDE_BOTS.worker, chief: GUIDE_BOTS.atlas } } : {}) } },
};
// ?groups=1 adds a group of two assistants and two assistants in groups of their own, which the default group holds; ?muted=1
// mutes the second group.
// ?hidden=1 also hides the second group in Chats (Window mode keeps it) and Builder in the first, which the sidebar's Hidden section lists.
const withHidden = new URLSearchParams(location.search).has('hidden');
const withGroups = new URLSearchParams(location.search).has('groups') || withHidden;
const researchGroup: WindowGroup = { window: { schemaVersion: 3, id: 'research', revision: 0, title: SAMPLE.research, selectedPrimaryViewId: 'scout', selectedViewId: 'scout',
  views: SAMPLE.researchers.map((name, index) => createWindowView(['scout', 'gauge'][index]!, binding(['scout', 'gauge'][index]!, name), 'primary')) },
  bots: { rank: 't', members: { scout: { name: SAMPLE.researchers[0], picture: { shape: 'circle', color: '#2fb380', gaze: 0 } }, gauge: { name: SAMPLE.researchers[1], picture: { shape: 'squircle', color: '#e85d8a', gaze: 4 } } },
    ...(new URLSearchParams(location.search).has('muted') ? { muted: true as const } : {}) } };
/** ?team=1: Scout leads a team in Research, Gauge was recruited by Scout and Probe by Gauge. */
const botOf = (digit: string) => `b_${digit.repeat(32)}`;
const teamedResearch: WindowGroup = { window: { ...researchGroup.window, views: [...researchGroup.window.views, createWindowView('probe', binding('probe', SAMPLE.probe), 'primary')] },
  bots: { ...researchGroup.bots!, members: { scout: { ...researchGroup.bots!.members.scout!, botId: botOf('1') }, gauge: { ...researchGroup.bots!.members.gauge!, botId: botOf('2'), chief: botOf('1') },
    probe: { name: SAMPLE.probe, picture: { shape: 'triangle', color: '#8a6df0', gaze: 2 }, botId: botOf('3'), chief: botOf('2') } } } };
const withTeam = new URLSearchParams(location.search).has('team');
/** An assistant New assistant started: a group of its own, named after its session. */
const ownGroup = ([name, title]: readonly [string, string], index: number): WindowGroup => ({ window: { schemaVersion: 3, id: `own-${index + 1}`, revision: 0, title,
  selectedPrimaryViewId: 'main', selectedViewId: 'main', views: [createWindowView('main', binding(`own-${index + 1}`, title), 'primary')] },
  bots: { rank: 'z', members: { main: { name, picture: { shape: index ? 'triangle' : 'sideways', color: index ? '#f2b33d' : '#5b8def', gaze: index + 1 } } } } });
/** `?roster=unknown` is a roster nothing has answered yet, `?roster=empty` one a load confirmed empty; either has no assistants. */
const rosterState = new URLSearchParams(location.search).get('roster');
const hiddenGroup = (group: WindowGroup): WindowGroup => ({ ...group, presentation: { bots: false } });
const hiddenBuilder = (group: WindowGroup): WindowGroup => ({ ...group, bots: { ...group.bots!, members: { ...group.bots!.members, builder: { ...group.bots!.members.builder!, hidden: true } } } });
const initialGroups: WindowGroup[] = rosterState ? [] : withGroups ? [withHidden ? hiddenBuilder(initialGroup) : initialGroup, withHidden ? hiddenGroup(withTeam ? teamedResearch : researchGroup) : withTeam ? teamedResearch : researchGroup, ...SAMPLE.own.map(ownGroup)] : [initialGroup];
const sessionOf = (id: string, title: string) => ({ hostId: 'mac', providerId: 'claude', nativeSessionId: id, title });
/** Chief's handoff chain (?history=1 shows the earlier session, with Return to current) and its subagents. */
const chain = (history: boolean) => ({ roleKey: 'chief', history, session: history ? sessionOf('chief-earlier', SAMPLE.earlier) : sessionOf('chief-session', currentTitle),
  current: sessionOf('chief-session', currentTitle), ...(history ? { ancestors: [sessionOf('chief-oldest', SAMPLE.oldest)] } : { predecessor: sessionOf('chief-earlier', SAMPLE.earlier), ancestors: [sessionOf('chief-oldest', SAMPLE.oldest)] }) });

const hosts: RemoteHost[] = [
  { id: 'mac', name: guide ? 'Studio Mac' : 'Mac mini', online: true, hostStatus: true, sessionControl: true, managed: true, credentialRotation: true, providers: [{ providerId: 'claude', displayName: 'Claude Code' }, { providerId: 'codex', displayName: 'Codex' }],
    controller: { version: '0.3.0', platform: 'darwin', arch: 'arm64', nodeMajor: 22 } as RemoteHost['controller'] },
  guide ? { id: 'studio', name: 'Build box', online: true, hostStatus: true, sessionControl: true, managed: true, providers: [{ providerId: 'claude', displayName: 'Claude Code' }],
      controller: { version: '0.3.0', platform: 'win32', arch: 'x64', nodeMajor: 22 } as RemoteHost['controller'] }
    : { id: 'studio', name: 'Studio', online: false, managed: true, access: 'shared', providers: [{ providerId: 'claude', displayName: 'Claude Code' }] },
];
const GiB = 2 ** 30, MiB = 2 ** 20;
const macStatus = { sampledAt: 1, sessions: { running: 2, waiting: 0, idle: 1, failed: 0 }, cpu: { cores: 8, usage: 0.31 }, memory: { total: 16 * GiB, used: 9 * GiB },
  processes: [{ kind: 'session' as const, label: 'claude', providerId: 'claude', cpu: 0.62, memory: 1.4 * GiB }, { kind: 'server' as const, label: 'opencode', cpu: 0.03, memory: 310 * MiB },
    { kind: 'controller' as const, label: 'controller', cpu: 0.01, memory: 96 * MiB }, { kind: 'daemon' as const, label: 'codex', cpu: 0, memory: 64 * MiB }, { kind: 'session' as const, label: 'a-long-process-name-that-must-not-widen-the-card', cpu: 0, memory: 12 * MiB }] };
const noService = async () => { throw new Error('This fixture has no Relay.'); };
/** What the Settings page reads in a fixture: a signed-in account, two computers and no Relay. */
const settingsContext: SettingsContext = {
  facts: { account: true, notificationsAvailable: !matchMedia('(pointer: coarse)').matches },
  account: { name: SAMPLE.names[0]!, email: 'chief@example.com', ready: true, openSecurity: () => {}, signOut: () => {} }, baseUrl: 'http://fixture/',
  notifications: { enabled: true, available: true, permission: 'granted', requestFailed: false, request: () => {}, set: () => {} },
  openTrace: () => {}, openInspector: () => {}, ...(guide ? { chainClient: settingsChainClient() } : {}),
  computers: { hosts, loaded: true, previewClient: new HttpPreviewClient('http://fixture/'),
    tunnelService: { status: noService, start: noService, stop: noService }, openPreviewSource: () => {}, onRevoked: () => {},
    service: { hosts: async () => ({ hosts }), pair: noService, hostStatus: async () => macStatus, smartReading: async () => ({ providers: ['claude'] }), setSmartReading: async (_host: string, provider: string, enabled: boolean) => ({ providers: enabled ? ['claude', provider] : [] }) } },
};

/** Bot mode with the assistants of `initialGroup`, the rail (or the phone's tab bar) beside it and Settings over it; `conversation` renders the conversation of the assistant shown. */
export function BotFixture({ conversation }: { conversation(props: { assistant: { name: string; avatar: ReactNode }; visible: boolean; headingMode: 'assistant';
  details: Partial<AssistantRef>; childrenFor(): readonly { nativeSessionId: string; title: string }[];
  /** The conversation is a subagent's: the session it shows names its parent. */ subagent?: { nativeSessionId: string; title: string; parentNativeSessionId: string };
  /** The conversation is a bot's work session: an ordinary session that takes input. */ workSession?: { nativeSessionId: string; title: string } }): ReactNode }) {
  const [groups, setGroups] = useState<WindowGroup[]>(initialGroups);
  const latest = useRef(groups); latest.current = groups;
  const navigation = useWorkbenchMode('fixture');
  const readGroup = (id: string) => latest.current.find(group => group.window.id === id);
  const workspace = {
    groups, groupsKnowledge: rosterState === 'unknown' ? 'unknown' : 'confirmed', readGroup, sectionCreationState: { state: 'idle' }, retrySection: async () => undefined,
    operateGroup: async (id: string, operation: WindowGroupOperation) => {
      const next = latest.current.map(group => group.window.id === id ? applyGroupOperation(group, operation) : group);
      latest.current = next; setGroups(next);
    },
    // Group operations as the Relay applies them, in memory.
    createGroup: async (title: string) => {
      const id = `group-${latest.current.length + 1}`;
      const next = [...latest.current, { window: { schemaVersion: 3, id, revision: 0, title, selectedPrimaryViewId: null, selectedViewId: null, views: [] }, bots: { rank: appendedRank(latest.current), members: {} } } as WindowGroup];
      latest.current = next; setGroups(next); return id;
    },
    rename: async (id: string, title: string) => {
      const next = latest.current.map(group => group.window.id === id ? applyGroupOperation(group, { type: 'rename', title }) : group);
      latest.current = next; setGroups(next); return { saved: Promise.resolve() };
    },
    moveAssistant: async (steps: readonly MoveStep[]) => { const next = applyMoveSteps(latest.current, steps); latest.current = next; setGroups(next); },
    deleteGroup: async (id: string) => { const next = latest.current.filter(group => group.window.id !== id); latest.current = next; setGroups(next); },
  } as unknown as BotWorkspaceProps['workspace'];
  const t = translator(browserLocale());
  const roster = projectBotRoster(groups, [], {
    status: activityOf,
    reply: session => { const reply = ASSISTANTS.find(item => `${item.id}-session` === session.nativeSessionId && 'reply' in item); return reply && 'reply' in reply ? { replyAt: Date.now() - 120_000, preview: reply.reply } : undefined; },
    unread: (_session: unknown, replyAt: number | undefined) => replyAt !== undefined, host: hostFacts, t, activityAt: subagentActivityAt, workEndedAt,
  });
  const phone = usePhoneLayout();
  const everyone = projectBotRoster(groups, [], { status: activityOf, host: hostFacts, t, everyone: true, activityAt: subagentActivityAt, workEndedAt });
  const go = (target: Parameters<typeof navigation.open>[0]) => navigation.open(target, navigation.page ? 'replace' : 'push');
  const place = navigation.place;
  const group = place?.kind === 'bot' || place?.kind === 'section' ? readGroup(place.groupId) : undefined;
  const view = place?.kind === 'bot' ? group?.window.views.find(item => item.id === place.viewId) : undefined;
  const selected = { group, view, slot: view ? { id: view.id } : undefined, loading: false, error: undefined, retry: async () => {} } as unknown as BotWorkspaceProps['selected'];
  const describeConversation = (next: NonNullable<typeof place>): SessionSurfaceDescriptor | undefined => {
    if (next.kind === 'session') return { slotId: `session:${next.session.nativeSessionId}`, titleInteraction: undefined, props: { target: { hostId: 'mac', ...next.session }, visible: true } } as unknown as SessionSurfaceDescriptor;
    if (next.kind !== 'bot') return;
    const target = readGroup(next.groupId)?.window.views.find(item => item.id === next.viewId)?.binding;
    return target ? { slotId: next.viewId, titleInteraction: undefined, props: { target, visible: true } } as unknown as SessionSurfaceDescriptor : undefined;
  };
  const mount: NonNullable<BotWorkspaceProps['mount']> = ({ descriptor }) => {
    // A work session shows its own title and takes input: its details are a work session's, which BotWorkspace works out from its roster.
    const workView = place?.kind === 'session' ? groups.flatMap(item => item.window.views).find(item => item.binding?.subSessionOf && item.binding.nativeSessionId === place.session.nativeSessionId) : undefined;
    if (place?.kind === 'session' && workView) {
      return <>{conversation({ visible: descriptor.props.visible !== false, headingMode: 'assistant', details: { id: place.session.nativeSessionId, name: workView.binding!.title }, childrenFor: () => [],
        workSession: { nativeSessionId: place.session.nativeSessionId, title: workView.binding!.title },
        // An ended one opens read-only, as SessionConversation opens it from the journal: its note takes the composer's place.
        ...(workEndedAt(place.session) !== undefined ? { endedNote: t('sessions.conversation.endedNote') } : {}),
        assistant: { name: workView.binding!.title, avatar: <AssistantAvatar id={place.session.nativeSessionId} size={26} mood="idle" /> } })}</>;
    }
    // Another group's assistant (?groups=1) shows its own name and picture, from the group it is in now.
    if (place?.kind === 'session' && place.session.parentNativeSessionId) {
      const own = SUBAGENTS.find(item => `${item.id}-session` === place.session.nativeSessionId);
      return <>{conversation({ visible: descriptor.props.visible !== false, headingMode: 'assistant', details: { id: place.session.nativeSessionId, name: place.session.title }, childrenFor: () => [],
        subagent: { nativeSessionId: place.session.nativeSessionId, title: own?.title ?? place.session.title, parentNativeSessionId: place.session.parentNativeSessionId },
        assistant: { name: own?.title ?? place.session.title, avatar: <AssistantAvatar id={place.session.nativeSessionId} size={26} mood="idle" /> } })}</>;
    }
    const shownGroup = place?.kind === 'bot' ? place.groupId : 'notes';
    const stored = readGroup(shownGroup)?.bots?.members[descriptor.slotId];
    const assistant = ASSISTANTS.find(item => item.id === descriptor.slotId && shownGroup === 'notes') ?? { ...ASSISTANTS[2], id: descriptor.slotId, title: stored?.name ?? descriptor.slotId };
    const picture = stored?.picture;
    const history = new URLSearchParams(location.search).get('history') === '1';
    return <>{conversation({ visible: descriptor.props.visible !== false, headingMode: 'assistant',
      details: { id: assistant.id, name: assistant.title, ...(picture ? { picture } : {}),
        ...(assistant.id === 'chief' ? { sessions: { chain: { navigation: chain(history), open: async () => true } } } : {}) },
      childrenFor: () => assistant.id === 'chief' ? [{ nativeSessionId: 'chief-explore', title: SAMPLE.subagent, ...(exploreEndedRecently ? { updatedAt: new Date(Date.now() - 5 * 60_000).toISOString() } : {}) }] : [],
      assistant: { name: assistant.title, avatar: <AssistantAvatar id={assistant.id} {...(picture ? { picture } : {})} size={26} mood={assistant.activity === 'running' ? 'working' : 'idle'} /> } })}</>;
  };
  const page = navigation.page;
  const names = accountNames(groups, t);
  const detailsBeside = useDetailsBeside(phone);
  // The device link's notice, as the app's navigation reads it inside a gateway; none outside one.
  const notice = useDeviceLink();
  // The Workbench's own frame: the panels' widths and handles, the installed app's title bar and the window's title.
  return <AssistantNamesContext.Provider value={names}><div className="lab-shell fixture-assistant" style={{ display: 'block', height: '100dvh' }}>
    <DesktopFrame surface={page ? 'page' : 'bot'} phone={phone} title={shownAssistantName(place, !phone || !navigation.rosterVisible, names)} style={{ height: '100dvh' }}>
      {phone ? <TabBar current={navigation.destination} onGo={go} {...(notice ? { notice } : {})} /> : <NavigationRail current={navigation.destination} onGo={go} onSearch={() => {}} accountName={SAMPLE.names[0]!} {...(notice ? { notice } : {})} />}
      <BotWorkspace visible covered={!!page} compact={!detailsBeside} scope="fixture" workspace={workspace} navigation={navigation} selected={selected} roster={roster} projectEveryone={() => everyone}
        directory={{ sessions: [], sources: [], refresh: async () => {}, loadMore: async () => {} }} describeConversation={describeConversation} mount={mount}
        onNewBot={() => {}} hostName={() => 'Mac mini'}
        botInfo={() => ({ host: 'Mac mini', online: true, provider: 'Claude Code', earlier: ['Codex'] })} />
      <main className="lab-page" data-workbench-mode="page" data-page={page?.destination} hidden={!page}>
        {page?.destination === 'settings' ? <SettingsPage context={settingsContext} group={page.group} phone={phone}
          onGroup={next => next ? navigation.open({ destination: 'settings', group: next }, phone ? 'push' : 'replace') : navigation.closePage()} /> : null}
      </main>
    </DesktopFrame>
  </div></AssistantNamesContext.Provider>;
}
