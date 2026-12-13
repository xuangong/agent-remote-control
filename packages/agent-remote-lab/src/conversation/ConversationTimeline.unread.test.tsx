import { act, createElement, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it } from 'vitest';
import { SessionReadStore, type AgentReplicaState } from '@orchardworks/agent-client';
import { PROTOCOL_VERSION, type ProjectedTimelineEntry } from '@orchardworks/agent-remote-protocol';
import { replicaState } from '../test/fixtures.js';
import { SharedFeeds, SharedFeedsContext } from '../kernel/shared-feeds.js';
import { ConversationTimeline } from './ConversationTimeline.js';

// The "New messages" divider of a conversation the chat list keeps mounted (conversation-column V18): every time the reader comes back
// to it is an opening of its own, taken from the read position the reader comes with, not the one of the first time it showed.
const session = { hostId: 'host', providerId: 'recorded', nativeSessionId: 'recorded-session' };
let seq = 0;
const row = (type: 'user_message' | 'assistant_message', text: string, timestamp: string): ProjectedTimelineEntry => {
  seq += 1;
  return { providerId: 'recorded', itemKey: `${type}:${seq}`, item: { type, text, messageId: `m${seq}` } as never, turnId: `t-${text}`, timestamp, seqStart: seq, seqEnd: seq, sourceSeqRanges: [], collapsed: [], resources: [] } as ProjectedTimelineEntry;
};
const stateOf = (entries: ProjectedTimelineEntry[]): AgentReplicaState => ({ ...replicaState, timeline: { ...replicaState.timeline, hasOlder: false, entries } });

const roots: Array<{ unmount(): void }> = [];
afterEach(() => { for (const root of roots.splice(0)) act(() => root.unmount()); document.body.replaceChildren(); });
/** A mounted tree that renders again with new props, as the chat list renders a kept conversation. */
async function mount(node: ReactNode) {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => root.render(node));
  return { container, show: (next: ReactNode) => act(async () => root.render(next)) };
}

function setup() {
  const feeds = new SharedFeeds(), reads = new SessionReadStore();
  reads.subscribe(view => feeds.set({ reads: view }));
  reads.apply({ protocolVersion: PROTOCOL_VERSION, type: 'session_reads', snapshot: true, since: Date.parse('2026-12-13T07:00:00.000Z'), reads: [] });
  const view = (state: AgentReplicaState, visible: boolean) => createElement(SharedFeedsContext.Provider, { value: feeds }, createElement(ConversationTimeline, {
    state, hostId: session.hostId, sessionStatus: 'ready', visible, readingPositions: new Map(), actions: {},
    toolsTargetRef: () => {}, toolsCollapsible: false, hasTarget: true, runtimeMutationDisabled: false } as never));
  return { reads, view };
}
const dividerBefore = (container: HTMLElement) => {
  const divider = container.querySelector('[data-unread-divider]');
  if (!divider) return undefined;
  const rows = [...container.querySelectorAll('.agent-timeline-entry')];
  return rows.find(entry => divider.compareDocumentPosition(entry) & Node.DOCUMENT_POSITION_FOLLOWING)?.textContent?.trim();
};

const first = [row('user_message', 'Plan the release.', '2026-12-13T07:26:42.000Z'), row('assistant_message', 'Chief is ready.', '2026-12-13T07:26:47.000Z')];
const ownSend = row('user_message', 'Check the build.', '2026-12-13T07:27:42.000Z');
const reply = row('assistant_message', 'The build is green.', '2026-12-13T07:27:48.000Z');

it('a kept conversation shown again opens at a divider before the reply that came while it was parked, after the owner\'s own send from another device', async () => {
  const { reads, view } = setup();
  // Read to its latest reply while on screen.
  reads.advance(session, Date.parse(first[1]!.timestamp));
  const { container, show } = await mount(view(stateOf(first), true));
  expect(dividerBefore(container)).toBeUndefined();
  // Parked while the owner asks from the command line and the reply arrives.
  await show(view(stateOf([...first, ownSend, reply]), false));
  // Shown again: what came while it was parked is unread.
  await show(view(stateOf([...first, ownSend, reply]), true));
  expect(dividerBefore(container)).toContain('The build is green.');
});

it('a kept conversation shown again with nothing new has no divider, and a reply that arrives while it is on screen starts none', async () => {
  const { reads, view } = setup();
  reads.advance(session, Date.parse(first[1]!.timestamp));
  const { container, show } = await mount(view(stateOf(first), true));
  await show(view(stateOf(first), false));
  await show(view(stateOf(first), true));
  expect(dividerBefore(container)).toBeUndefined();
  await show(view(stateOf([...first, ownSend, reply]), true));
  expect(dividerBefore(container)).toBeUndefined();
});

it('a conversation mounted for the first time opens at a divider before the reply after the read position', async () => {
  const { reads, view } = setup();
  reads.advance(session, Date.parse(first[1]!.timestamp));
  const { container } = await mount(view(stateOf([...first, ownSend, reply]), true));
  expect(dividerBefore(container)).toContain('The build is green.');
});
