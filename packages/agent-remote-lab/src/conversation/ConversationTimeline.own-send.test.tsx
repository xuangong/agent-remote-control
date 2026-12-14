import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { replicaState } from '../test/fixtures.js';
import { ConversationTimeline } from './ConversationTimeline.js';

// The person's own send shows at the latest wherever they were reading (conversation-column V26). The scroll itself is the hook's
// (`useTimelineScroll.test.tsx`, and in a browser E47e); here, each send the composer reports asks it for the latest, once.
const scrollToLatest = vi.fn();
vi.mock('./useTimelineScroll.js', async () => {
  const actual = await vi.importActual<typeof import('./useTimelineScroll.js')>('./useTimelineScroll.js');
  return { useTimelineScroll: (...args: Parameters<typeof actual.useTimelineScroll>) => ({ ...actual.useTimelineScroll(...args), scrollToLatest }) };
});

const roots: Array<{ unmount(): void }> = [];
afterEach(() => { for (const root of roots.splice(0)) act(() => root.unmount()); document.body.replaceChildren(); scrollToLatest.mockReset(); });

const view = (ownSends: number, state = replicaState) => createElement(ConversationTimeline, {
  state, hostId: 'host', sessionStatus: 'ready', visible: true, readingPositions: new Map(), actions: {},
  toolsTargetRef: () => {}, toolsCollapsible: false, hasTarget: true, runtimeMutationDisabled: false, ownSends } as never);

it('goes to the latest once for each message the person sends, and not on opening', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => root.render(view(0)));
  expect(scrollToLatest).not.toHaveBeenCalled();
  await act(async () => root.render(view(1)));
  expect(scrollToLatest).toHaveBeenCalledTimes(1);
  // Another render for something else is not a send.
  await act(async () => root.render(view(1)));
  expect(scrollToLatest).toHaveBeenCalledTimes(1);
  await act(async () => root.render(view(2)));
  expect(scrollToLatest).toHaveBeenCalledTimes(2);
});

it('stays where the reader is when the person\'s message comes from another device', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => root.render(view(0)));
  // The same person's message, sent from their phone or the command line, arrives as a row: only a send from this page moves the reader.
  const fromElsewhere = { providerId: 'recorded', itemKey: 'user_message:elsewhere', item: { type: 'user_message', text: 'Check the build.', messageId: 'elsewhere' },
    turnId: 't-elsewhere', timestamp: '2026-12-14T08:00:00.000Z', seqStart: 9_000, seqEnd: 9_000, sourceSeqRanges: [], collapsed: [], resources: [] };
  await act(async () => root.render(view(0, { ...replicaState, timeline: { ...replicaState.timeline, entries: [...replicaState.timeline.entries, fromElsewhere as never] } })));
  expect(scrollToLatest).not.toHaveBeenCalled();
});
