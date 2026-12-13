import { expect, it } from 'vitest';
import { SessionReadStore } from './session-reads.js';

const thread = { hostId: 'host', providerId: 'codex', nativeSessionId: 'thread' };
const frame = (fields: object) => ({ protocolVersion: '1.8.0' as const, type: 'session_reads' as const, ...fields });

it('knows nothing is unread until the account keeps positions, then compares replies with them', () => {
  const store = new SessionReadStore(), seen: Array<boolean> = [];
  store.subscribe(view => seen.push(view.unread(thread, 10)));
  expect(store.view().unread(thread, 10)).toBe(false);
  store.apply(frame({ snapshot: true, since: 5, reads: [] }));
  // A reply after the account started keeping positions, never read, is unread; one from before is not.
  expect(store.view().unread(thread, 10)).toBe(true);
  expect(store.view().unread(thread, 4)).toBe(false);
  store.apply(frame({ since: 5, reads: [{ ...thread, readAt: 10 }] }));
  expect(store.view().unread(thread, 10)).toBe(false);
  expect(store.view().unread(thread, 11)).toBe(true);
  expect(store.view().readAt(thread)).toBe(10);
  expect(seen).toEqual([false, true, false]);
});

it('advances a position locally, never moves it back, and starts over on a snapshot', () => {
  const store = new SessionReadStore();
  store.apply(frame({ snapshot: true, since: 1, reads: [{ ...thread, readAt: 10 }] }));
  expect(store.advance(thread, 8)).toBe(false);
  expect(store.advance(thread, 12)).toBe(true);
  expect(store.view().readAt(thread)).toBe(12);
  store.apply(frame({ reads: [{ ...thread, readAt: 11 }] }));
  expect(store.view().readAt(thread)).toBe(12);
  store.apply(frame({ snapshot: true, since: 1, reads: [] }));
  expect(store.view().readAt(thread)).toBeUndefined();
});

it('keeps the owner\'s mark as unread until a read clears it, and a shared position behind this page\'s never brings it back', () => {
  const store = new SessionReadStore();
  store.apply(frame({ snapshot: true, since: 1, reads: [{ ...thread, readAt: 10 }] }));
  // Marked at the same position: unread with no newer reply, or with none at all; marking again changes nothing.
  expect(store.advance(thread, 10, true)).toBe(true);
  expect(store.view().marked(thread)).toBe(true);
  expect(store.view().unread(thread, 10)).toBe(true);
  expect(store.view().unread(thread, undefined)).toBe(true);
  expect(store.advance(thread, 10, true)).toBe(false);
  // A read clears it without moving the position back.
  expect(store.advance(thread, 4)).toBe(true);
  expect(store.view().marked(thread)).toBe(false);
  expect(store.view().readAt(thread)).toBe(10);
  expect(store.view().unread(thread, undefined)).toBe(false);
  // Another device marks it unread: the shared position at the same time carries the mark.
  store.apply(frame({ reads: [{ ...thread, readAt: 10, markedUnread: true }] }));
  expect(store.view().marked(thread)).toBe(true);
  store.apply(frame({ reads: [{ ...thread, readAt: 10 }] }));
  expect(store.view().marked(thread)).toBe(false);
  // This page read further; an older shared position that was still marked does not mark it again.
  store.advance(thread, 20);
  store.apply(frame({ reads: [{ ...thread, readAt: 10, markedUnread: true }] }));
  expect(store.view().marked(thread)).toBe(false);
  expect(store.view().readAt(thread)).toBe(20);
});

it('knows no mark before the account keeps positions', () => {
  const store = new SessionReadStore();
  store.advance(thread, 3, true);
  expect(store.view().unread(thread, undefined)).toBe(false);
});
