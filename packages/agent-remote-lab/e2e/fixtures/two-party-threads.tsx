// Two-party threads on builder states, with no Relay: a bot's conversation in which it asks the press officer, hands work to two more bots and
// hears back, and the Relay's thread answered by a stub. The marker lines stand for the exchanges, and a marker opens the read-only thread: a
// sheet on a phone, a pane on a wider screen. The fixture also shows the avatar's kinds at 16, 24 and 32 px (`?view=kinds`).
import { createRoot } from 'react-dom/client';
import { createReplicaState } from '@orchardworks/agent-client';
import { TimelineRows } from '@orchardworks/agent-client/testing';
import { assistantMessageText, type BotThread, type BotThreadMessage } from '@orchardworks/agent-remote-protocol';
import { AgentTimeline, LocaleContext, ProcessModeContext, TaskDirectoryContext, browserLocale, type TaskDirectory } from '@orchardworks/agent-client-web/react';
import { AssistantAvatar, MotionProvider } from '@orchardworks/agent-client-web/primitives';
// The product's cascade, so the conversation's canvas follows the theme as it does in the app.
import '../../src/session-view-styles';

const zh = browserLocale() === 'zh';
const me = 'b_' + 'a'.repeat(32), press = 'b_' + 'b'.repeat(32), design = 'b_' + 'c'.repeat(32), qa = 'b_' + 'd'.repeat(32), legal = 'b_' + 'e'.repeat(32);
const faces: Record<string, string> = zh ? { [me]: 'OrchardBot', [press]: '新闻发言人', [design]: '设计师', [qa]: '测试员', [legal]: '法务' }
  : { [me]: 'OrchardBot', [press]: 'Press Officer', [design]: 'Designer', [qa]: 'Tester', [legal]: 'Legal' };
const start = Date.parse('2026-12-09T10:00:00Z');
const w = zh ? {
  ask: '新闻稿什么时候能发？另外把发布清单核对一下。', going: '我去问一下新闻发言人，清单交给测试员和设计师核对。', asked: '已经问了，等他回我，我再转给你。',
  q: '新闻稿定在哪天发？主人在问。', ack: '收到，我确认一下排期，稍后回你。', a: '周四上午 10 点发。法务周三下班前给最终意见。', thanks: '好的，我转告主人。',
  forward: '新闻发言人说：周四上午 10 点发，法务周三下班前给最终意见。', check: '核对发布清单的每一项，标出缺的。', cover: '封面图准备好了吗？', legalQ: '法务意见能提前到周三中午吗？', qaQ: '回归测试什么时候跑完？',
} : {
  ask: 'When can the press release go out? Also check the launch checklist.', going: 'I will ask the press officer, and hand the checklist to the tester and the designer.', asked: 'I asked; once they answer I will forward it.',
  q: 'Which day does the press release go out? The person is asking.', ack: 'Received, checking the schedule; back soon.', a: 'Thursday 10:00. Legal signs off Wednesday evening.', thanks: 'Thanks, I will tell the person.',
  forward: 'The press officer says: Thursday 10:00, and legal signs off Wednesday evening.', check: 'Check every item of the launch checklist and mark what is missing.', cover: 'Is the cover image ready?', legalQ: 'Can the sign-off move to Wednesday noon?', qaQ: 'When does the regression run finish?',
};
const m = (id: number, from: string, to: string, text: string, at: number, extra: Partial<BotThreadMessage> = {}): BotThreadMessage => ({ id: `m${id.toString(16).padStart(12, '0')}`, from, to, text, at, ...extra });
const thread: BotThreadMessage[] = [
  m(1, me, press, w.q, start + 2_500, { delivered: start + 3_000, seen: start + 3_500, steered: true, urgent: true, item: 12 }),
  m(5, me, qa, w.qaQ, start + 2_600, { delivered: start + 3_000 }),
  m(6, me, design, w.cover, start + 2_700),
  m(7, me, legal, w.legalQ, start + 2_800, { delivered: start + 3_000, seen: start + 9_000 }),
  m(2, press, me, w.ack, start + 20_000, { replyTo: 'm000000000001', status: 'ack' }),
  m(3, press, me, w.a, start + 50_000, { replyTo: 'm000000000001', final: true }),
  m(4, me, press, w.thanks, start + 55_000, { replyTo: 'm000000000003', delivered: start + 56_000 }),
];
const send = (rows: TimelineRows, key: string, turnId: string, at: number) => rows.add({ type: 'tool_call', callId: key, name: 'mcp__agent_remote__message', detail: { type: 'other', description: 'mcp__agent_remote__message' }, status: 'completed', error: null }, { key, turnId, at });
const frame = (message: BotThreadMessage) => assistantMessageText({ messageId: message.id, from: faces[message.from]!, ...(message.replyTo ? { replyTo: message.replyTo, ...(message.final ? { final: true } : {}) } : {}), body: message.text });
const rows = new TimelineRows('claude', start);
rows.user(w.ask, { key: 'u1', turnId: 't1', at: start + 1_000 } as never);
rows.add({ type: 'assistant_message', text: w.going, messageId: 'n1' }, { key: 'n1', turnId: 't1', at: start + 2_000 });
send(rows, 's1', 't1', start + 2_500); send(rows, 's2', 't1', start + 2_600); send(rows, 's3', 't1', start + 2_700); send(rows, 's4', 't1', start + 2_800);
rows.add({ type: 'assistant_message', text: w.asked, messageId: 'a1' }, { key: 'a1', turnId: 't1', at: start + 3_000 });
// The officer's acknowledgement starts a turn that says nothing; the answer starts the one that forwards it.
rows.add({ type: 'user_message', text: frame(thread[4]!), messageId: 'u2' }, { key: 'u2', turnId: 't2', at: start + 20_000 });
rows.add({ type: 'user_message', text: frame(thread[5]!), messageId: 'u3' }, { key: 'u3', turnId: 't3', at: start + 50_000 });
send(rows, 's5', 't3', start + 55_000);
rows.add({ type: 'assistant_message', text: w.forward, messageId: 'a3' }, { key: 'a3', turnId: 't3', at: start + 56_000 });

const directory: TaskDirectory = {
  canOpen: () => false, open: () => {}, owned: () => [], act: async () => {},
  botFace: botId => faces[botId] ? { name: faces[botId]! } : undefined, bots: () => Object.entries(faces).map(([botId, name]) => ({ botId, name })),
  botThreads: { read: async (_botId, query): Promise<BotThread> => ({ botId: me, ...(query?.with ? { with: query.with } : {}),
    messages: thread.filter(message => !query?.with || message.from === query.with || message.to === query.with) }) },
};
const state = createReplicaState();
const view = new URLSearchParams(location.search).get('view');
const kinds = <section className="fixture-kinds" aria-label="Avatar kinds" style={{ display: 'grid', gridTemplateColumns: 'repeat(3, max-content)', gap: 16, padding: 24, alignItems: 'center' }}>
  {[16, 24, 32].flatMap(size => (['bot', 'sub_session', 'subagent'] as const).map(kind => <span key={`${kind}-${size}`} data-kind-sample={`${kind}-${size}`}><AssistantAvatar id={me} size={size} kind={kind} /></span>))}
</section>;
createRoot(document.getElementById('root')!).render(
  <MotionProvider><LocaleContext.Provider value={browserLocale()}><TaskDirectoryContext.Provider value={directory}><ProcessModeContext.Provider value="concise">
    <main className="lab-session-view" style={{ minHeight: '100vh', background: 'var(--orchard-ground)', color: 'var(--orchard-text)' }} aria-label="Conversation">
      {view === 'kinds' ? kinds : <div style={{ maxWidth: 640, margin: '0 auto' }}>
        <AgentTimeline state={{ ...state, timeline: { ...state.timeline, epoch: 'two-party', initialized: true, entries: rows.entries } }} assistant={{ name: 'OrchardBot', botId: me }} onInspectEntry={key => { (window as unknown as { traced?: string }).traced = key; }} />
      </div>}
    </main>
  </ProcessModeContext.Provider></TaskDirectoryContext.Provider></LocaleContext.Provider></MotionProvider>,
);
