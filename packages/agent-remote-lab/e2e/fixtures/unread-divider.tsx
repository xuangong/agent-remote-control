// A conversation opened with replies the account has not read, in Bot mode's real layout. The read position is the owner's latest
// message: ?unread=short leaves one reply after it, ?unread=long eight long ones, more than a phone's screen. ?unread=none has read it all.
// The words follow the browser's language.
import { useMemo } from 'react';
import { createRoot } from 'react-dom/client';
import { createReplicaState, SessionReadStore, type AgentReplicaState } from '@orchardworks/agent-client';
import { buildSessionToStore, TimelineRows } from '@orchardworks/agent-client/testing';
import { browserLocale, LocaleProvider } from '@orchardworks/agent-client-web/react';
import { AssistantAvatar, MotionProvider } from '@orchardworks/agent-client-web/primitives';
import { deviceChoices } from '../../src/kernel/device-choices.js';
import { LabWorkbench } from '../../src/conversation/LabWorkbench.js';
import { ToastProvider } from '../../src/kernel/Toast.js';
import { SharedFeeds, SharedFeedsContext } from '../../src/kernel/shared-feeds.js';
import '../../src/session-view-styles';
import { BotFixture } from './assistant-layouts.js';

const params = new URLSearchParams(location.search);
const unread = params.get('unread') ?? 'short';
const zh = browserLocale() === 'zh';
document.documentElement.lang = zh ? 'zh-CN' : 'en';
localStorage.setItem('agent-remote:process-mode', 'concise');

const answer = (label: string) => zh
  ? `${label}：这里写得长一点，让每条消息都占几行，滚动的位置才有意义。第二句让它再长一点，避免一行就结束。`
  : `${label}. It runs on for a few lines so that every message has some height and a reading position means something. A second sentence keeps it from fitting on one line.`;
const rows = new TimelineRows('claude');
for (let turn = 1; turn <= 8; turn++) {
  rows.user(zh ? `第 ${turn} 个问题` : `Question ${turn}`, { key: `u${turn}`, turnId: `t${turn}` });
  rows.assistant(answer(zh ? `第 ${turn} 轮的回答` : `Answer to turn ${turn}`), { key: `a${turn}`, turnId: `t${turn}` });
}
const asked = rows.user(zh ? '把发布情况讲一下' : 'Walk me through the release', { key: 'u9', turnId: 't9' });
const replies = unread === 'long' ? 8 : 1;
for (let index = 1; index <= replies; index++) rows.assistant(answer(zh ? `发布报告第 ${index} 部分` : `Release report part ${index}`), { key: `r${index}`, turnId: 't9' });

const stored = buildSessionToStore(rows.entries.length, { epoch: 'fixture', nativeSessionId: 'chief-session' });
const base = createReplicaState();
const state: AgentReplicaState = { ...base, agent: { ...stored.snapshot, status: 'idle', activeTurn: null },
  timeline: { ...base.timeline, epoch: 'fixture', initialized: true, nextSeq: rows.entries.length + 1, entries: rows.entries } };

// The account's read positions as the Relay shares them: read up to the owner's question, or up to the last reply.
const reads = new SessionReadStore();
const readAt = Date.parse((unread === 'none' ? rows.entries.at(-1)! : asked).timestamp);
reads.apply({ type: 'session_reads', snapshot: true, since: 0, reads: [{ hostId: 'local', providerId: stored.snapshot.providerId, nativeSessionId: 'chief-session', readAt }] } as never);
const feeds = new SharedFeeds();
feeds.set({ reads: reads.view() });

function Conversation({ headingMode, ...props }: Parameters<Parameters<typeof BotFixture>[0]['conversation']>[0]) {
  const assistant = useMemo(() => ({ name: props.assistant.name, avatar: <AssistantAvatar id="chief" size={26} mood="idle" /> }), [props.assistant.name]);
  return <LabWorkbench state={state} sessionStatus="ready" draftSessionKey="unread" headingMode={headingMode} {...props} assistant={assistant}
    actions={{ sendMessage: async () => {}, retryMessage: async () => {}, deleteMessage: () => {}, editPrompt: async () => {} }} />;
}

createRoot(document.getElementById('root')!).render(<LocaleProvider language={deviceChoices().language}><MotionProvider><ToastProvider>
  <SharedFeedsContext.Provider value={feeds}><BotFixture conversation={props => <Conversation {...props} />} /></SharedFeedsContext.Provider>
</ToastProvider></MotionProvider></LocaleProvider>);
