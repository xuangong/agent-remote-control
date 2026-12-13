import { expect, it } from 'vitest';
import { readsFrameAcceptedAt0356 } from './testing/old-readers.js';
import { decodeSessionChannelServerMessage } from './codec.js';
import { SESSION_READ_BATCH, SESSION_READ_LIMIT, isSessionRead, isSessionReadsRequest } from './session-reads.js';

const read = { hostId: 'host', providerId: 'codex', nativeSessionId: 'thread', readAt: 7 };

it('accepts bounded batches of read positions', () => {
  expect(isSessionReadsRequest({ reads: [read] })).toBe(true);
  expect(isSessionReadsRequest({ reads: [] })).toBe(true);
  expect(isSessionReadsRequest({ reads: Array.from({ length: SESSION_READ_BATCH + 1 }, (_, index) => ({ ...read, nativeSessionId: `thread-${index}` })) })).toBe(false);
  for (const invalid of [{ ...read, readAt: -1 }, { ...read, readAt: 1.5 }, { ...read, hostId: '' }, { ...read, title: 'Secret' }]) {
    expect(isSessionRead(invalid)).toBe(false);
    expect(isSessionReadsRequest({ reads: [invalid] })).toBe(false);
  }
  expect(isSessionReadsRequest({ reads: [read], extra: true })).toBe(false);
});

it('carries the owner\'s mark as unread on a position, and only as true', () => {
  expect(isSessionRead({ ...read, markedUnread: true })).toBe(true);
  expect(isSessionReadsRequest({ reads: [{ ...read, markedUnread: true }] })).toBe(true);
  for (const invalid of [{ ...read, markedUnread: false }, { ...read, markedUnread: 'yes' }]) expect(isSessionRead(invalid)).toBe(false);
});

it('shares read positions on the session channel', () => {
  const frame = (fields: Record<string, unknown>) => decodeSessionChannelServerMessage(JSON.stringify({ protocolVersion: '1.8.0', type: 'session_reads', ...fields })).status;
  expect(frame({ snapshot: true, since: 5, reads: [read] })).toBe('ok');
  expect(frame({ reads: [read] })).toBe('ok');
  expect(frame({ snapshot: true })).toBe('ok');
  expect(frame({ reads: Array.from({ length: SESSION_READ_LIMIT + 1 }, (_, index) => ({ ...read, nativeSessionId: `thread-${index}` })) })).not.toBe('ok');
  expect(frame({ since: -1 })).not.toBe('ok');
});

it('a page reads past a field a newer Relay adds: the old reader is why marks are asked for, the current one drops what it does not know', () => {
  const marked = { protocolVersion: '1.8.0', type: 'session_reads', reads: [{ ...read, markedUnread: true }] };
  // A page built at 0.3.56 rejects a mark it does not know, which fails its whole channel: such a page is sent positions alone (reads=1).
  expect(readsFrameAcceptedAt0356(marked)).toBe(false);
  expect(readsFrameAcceptedAt0356({ ...marked, reads: [read] })).toBe(true);
  // The current reader takes the mark, and a field a later Relay adds, at any level, is accepted and dropped.
  const later = { ...marked, since: 5, settledAt: 9, reads: [{ ...read, markedUnread: true, pinnedAt: 3 }] };
  expect(decodeSessionChannelServerMessage(JSON.stringify(later))).toEqual({ status: 'ok', value: { ...marked, since: 5 } });
  // Every field it names keeps its rules, and an unknown kind of frame is still refused.
  expect(decodeSessionChannelServerMessage(JSON.stringify({ ...later, reads: [{ ...read, markedUnread: false, pinnedAt: 3 }] })).status).toBe('rejected');
  expect(decodeSessionChannelServerMessage(JSON.stringify({ ...later, since: -1 })).status).toBe('rejected');
  expect(decodeSessionChannelServerMessage(JSON.stringify({ protocolVersion: '1.8.0', type: 'session_marks' })).status).toBe('rejected');
});
