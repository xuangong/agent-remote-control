import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createReplicaState } from '@orchardworks/agent-client';
import { buildSnapshot, TimelineRows } from '@orchardworks/agent-client/testing';
import { AgentTimeline } from '@orchardworks/agent-client-web/react';
import type { AgentTimelineItem } from '@orchardworks/agent-remote-protocol';
import '@orchardworks/agent-client-web/theme.css';
import '@orchardworks/agent-client-web/styles.css';
import '@orchardworks/agent-client-web/primitives.css';

const items: AgentTimelineItem[] = [
  { type: 'user_message', text: 'Please check the build.', messageId: 'user' },
  { type: 'assistant_message', text: 'I will check it now.\n\n[Open details](#details)\n\n```text\n' + 'scrollable-code '.repeat(30) + '\n```', messageId: 'assistant' },
  { type: 'tool_call', callId: 'sleep', name: 'clock.sleep', status: 'completed', detail: { type: 'other', description: 'Wait up to 15 seconds (requested)' }, error: null },
  { type: 'assistant_message', text: 'Missing timestamp', messageId: 'invalid' },
  { type: 'tool_call', callId: 'wait', name: 'agent.wait', status: 'completed', detail: { type: 'other', description: 'Wait for', sessionReference: { nativeSessionId: 'research', title: '/root/research' } }, error: null },
  { type: 'reasoning', text: 'Check the output.' },
  { type: 'error', message: 'Example diagnostic' },
  ...Array.from({ length: 10 }, (_, i): AgentTimelineItem => ({ type: 'assistant_message', text: `More context ${i}. ` + 'Long task details. '.repeat(50), messageId: `long-${i}` })),
];
const state = createReplicaState();
function Fixture() {
  const [updated, setUpdated] = useState(false);
  const [side, setSide] = useState(false);
  const editable = new URLSearchParams(location.search).has('edit');
  const [edits, setEdits] = useState(0);
  const [inspections, setInspections] = useState(0);
  return <div style={{ height: '100dvh', overflow: 'auto' }} data-testid="scroll">
  {editable ? <output data-testid="edits">{edits}</output> : null}
  {editable ? <output data-testid="inspections">{inspections}</output> : null}
  <button onClick={() => setUpdated(true)}>Update message</button>
  <button onClick={() => setSide(true)}>Open Side conversation</button>
  {side ? <AgentTimeline state={{ ...state, timeline: { ...state.timeline, epoch: 'side', initialized: true, entries: [{
    providerId: 'codex', item: { type: 'assistant_message', messageId: 'side', text: 'Side conversation' }, timestamp: '2026-09-18T02:11:17.158Z',
    seqStart: 1, seqEnd: 1, sourceSeqRanges: [{ startSeq: 1, endSeq: 1 }], collapsed: [], resources: [],
  }] } }} /> : null}
  {/* Full: every step at preview level, so each kind of row can show its time. */}
  <AgentTimeline processMode="full" onInspectEntry={editable ? () => setInspections(value => value + 1) : undefined} onEditPrompt={editable ? async () => { setEdits(value => value + 1); } : undefined} resolveSessionLink={() => ({ href: "#research", async open() { location.hash = "research"; } })} state={{ ...state, timeline: { ...state.timeline, epoch: 'time', initialized: true, entries: items.map((item, i) => ({
    providerId: 'codex', item: updated && item.type === 'assistant_message' && item.messageId === 'assistant' ? { ...item, text: item.text + '\n\nStreaming update' } : item, timestamp: i === 3 ? 'invalid' : '2026-09-18T02:11:17.158Z',
    turnId: 'turn-' + i, seqStart: i + 1, seqEnd: i + 1, sourceSeqRanges: [{ startSeq: i + 1, endSeq: i + 1 }], collapsed: [], resources: [],
  })) } }} />
</div>;
}
function AnswerTail() {
  const [ended, setEnded] = useState(new URLSearchParams(location.search).has('history'));
  const [updated, setUpdated] = useState(false);
  const rows = new TimelineRows('codex');
  const turn = { turnId: 'reply' };
  rows.user('Check the result.', turn);
  rows.assistant('The report is ready.', turn);
  rows.assistant(updated ? 'Read the summary.' : '', turn);
  rows.assistant('  \n', turn);
  const agent = buildSnapshot(ended ? {} : { status: 'running', activeTurn: turn });
  return <>
    <button onClick={() => setUpdated(true)}>Continue reply</button>
    <button onClick={() => setEnded(true)}>Finish turn</button>
    <AgentTimeline assistant={{ name: 'Chief', avatar: <span data-testid="chief">●</span> }}
      state={{ ...state, agent, timeline: { ...state.timeline, epoch: 'tail', initialized: true, entries: rows.entries, nextSeq: rows.entries.length + 1 } }} />
  </>;
}
createRoot(document.getElementById('root')!).render(new URLSearchParams(location.search).has('tail') ? <AnswerTail /> : <Fixture />);
