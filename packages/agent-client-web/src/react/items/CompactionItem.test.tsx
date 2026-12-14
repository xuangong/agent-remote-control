// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { decodeServerMessage, PROTOCOL_VERSION } from '@orchardworks/agent-remote-protocol';
import { render } from '../../test/setup.js';
import { CompactionItem } from './CompactionItem.js';

/** A compaction as the page reads it from a timeline page a Controller sent. */
function readCompaction(status: string) {
  const decoded = decodeServerMessage(JSON.stringify({ protocolVersion: PROTOCOL_VERSION, type: 'timeline_page', payload: {
    requestId: 'r', agentId: 'a', direction: 'tail', epoch: 'e', reset: false, staleCursor: false, gap: false, error: null,
    window: { minSeq: 1, maxSeq: 1, nextSeq: 2 }, startCursor: null, endCursor: null, hasOlder: false, hasNewer: false,
    entries: [{ providerId: 'codex', timestamp: '2026-12-15T00:00:00.000Z', seqStart: 1, seqEnd: 1, sourceSeqRanges: [{ startSeq: 1, endSeq: 1 }], collapsed: [], resources: [],
      item: { type: 'compaction', status, trigger: 'auto' } }] } }));
  if (decoded.status !== 'ok' || decoded.value.type !== 'timeline_page') throw new Error(`The page did not decode: ${JSON.stringify(decoded)}`);
  const item = decoded.value.payload.entries[0]!.item;
  if (item.type !== 'compaction') throw new Error('Not a compaction.');
  return item;
}

it('shows a compaction state a later Controller adds as unknown, never as done (protocol.md, Enumerated values)', async () => {
  const container = await render(<CompactionItem item={readCompaction('aborted')} />);
  expect(container.textContent).toContain('State unknown');
  expect(container.textContent).not.toContain('Completed');
});

it('shows a finished compaction as completed', async () => {
  const container = await render(<CompactionItem item={readCompaction('completed')} />);
  expect(container.textContent).toContain('Completed');
});
