import { describe, expect, it } from 'vitest';

import { openJournal, text } from './journal.test-fixture.js';
import { SessionJournal } from './session-journal.js';
import { sequentialEpochs } from './testing.js';

// A window that holds the session's first item says so (`start`), and the journal then tells no reader there is history above it, though the
// Relay has not asked the Controller (N22: "Load earlier activity" above a chat's first message).
const ROOM = { roomBytes: Number.MAX_SAFE_INTEGER };
const window = (...keys: string[]) => keys.map((key, at) => ({ row: text(key, `s-${key}`, `text ${key}`, `turn-${at}`), digest: `digest-${key}` }));
const tail = { requestId: 'r', agentId: 'agent', direction: 'tail' as const, limit: 50 };
const hasOlder = (journal: SessionJournal) => {
  const page = journal.page(tail, { olderBeyondJournal: true });
  if (page.kind !== 'page') throw new Error('expected a page');
  return page.page.payload.hasOlder;
};

describe('the start of a session\'s history', () => {
  it('is said by a window that holds it: the tail page has nothing older, though the Relay has not asked the Host', () => {
    const { journal, publish } = openJournal();
    journal.sync(publish(), window('u1', 'a1'), { ...ROOM, start: true });
    expect(hasOlder(journal)).toBe(false);
  });

  it('is unknown without that word: the Host may hold more, as before', () => {
    const { journal, publish } = openJournal();
    journal.sync(publish(), window('u1', 'a1'), ROOM);
    expect(hasOlder(journal)).toBe(true);
  });

  it('holds while later windows only extend the journal, and goes with a replacement that does not say it', () => {
    const { journal, publish } = openJournal();
    journal.sync(publish(), window('u1', 'a1'), { ...ROOM, start: true });
    expect(journal.sync(publish(), window('u1', 'a1', 'u2'), ROOM).outcome).toBe('appended');
    expect(hasOlder(journal)).toBe(false);
    expect(journal.sync(publish(), window('x1', 'x2'), ROOM).outcome).toBe('replaced');
    expect(hasOlder(journal)).toBe(true);
  });

  it('is kept with the journal: a journal restored from its store still knows it', () => {
    const { journal, publish } = openJournal();
    journal.sync(publish(), window('u1', 'a1'), { ...ROOM, start: true });
    const changes = journal.takeChanges();
    expect(changes?.meta.start).toBe(true);
    const restored = new SessionJournal(journal.state(), sequentialEpochs());
    expect(hasOlder(restored)).toBe(false);
  });

  it('is not claimed by an empty window, and a duplicate publication changes nothing', () => {
    const { journal, publish } = openJournal();
    journal.sync(publish(), [], { ...ROOM, start: true });
    expect(journal.state().meta.start).toBeUndefined();
    const first = publish();
    journal.sync(first, window('u1'), ROOM);
    journal.sync(first, window('u1'), { ...ROOM, start: true });
    expect(journal.state().meta.start).toBeUndefined();
  });
});
