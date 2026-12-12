import type { AgentNativeTimelineFollow, ProviderObservation } from '@orchardworks/agent-provider-sdk';
import { describe, expect, it } from 'vitest';

import { createTranscriptWatcher, fileWatcherLedger, type TranscriptWatcherPorts, type WatchedSession } from './transcript-watcher.js';

/** A directory in memory, with the atomic write and rename the ledger uses. */
const memoryFiles = (stored: Map<string, string>, writes: string[] = []) => ({
  read: (path: string) => stored.get(path),
  writeAtomic: (path: string, text: string) => { writes.push(path); stored.set(path, text); },
  rename: (from: string, to: string) => { const text = stored.get(from); if (text === undefined) throw new Error('missing'); stored.delete(from); stored.set(to, text); },
});

/** A transcript as lines; a cursor is the number of lines read. A follow returns the lines after it, at most `chunk` a call. */
function transcripts() {
  const files = new Map<string, string[]>();
  const reads: Array<{ key: string; from: number; to: number }> = [];
  const follow = (key: string, read: { cursor?: string; fromStart?: true }, chunk = 3): AgentNativeTimelineFollow => {
    const lines = files.get(key) ?? [];
    const from = read.cursor !== undefined ? Number(read.cursor) : read.fromStart ? 0 : lines.length;
    if (from > lines.length) return { observations: [], cursor: String(lines.length), reset: true };
    const to = Math.min(lines.length, from + chunk);
    reads.push({ key, from, to });
    const observations = lines.slice(from, to).map(text => ({ type: 'observation', sourceKey: text }) as unknown as ProviderObservation);
    return { observations, cursor: String(to), ...(to < lines.length ? { more: true as const } : {}) };
  };
  return { files, reads, follow };
}

function harness(sessions: WatchedSession[], options: { now?: number; published?: Set<string>; failAppend?: () => boolean } = {}) {
  const t = transcripts();
  const appended: string[] = [];
  const reaches: number[] = [];
  const stored = new Map<string, string>();
  const ledger = fileWatcherLedger('/state/watch', memoryFiles(stored));
  const ports: TranscriptWatcherPorts = {
    // A session's update time moves as its transcript grows or changes.
    sessions: async () => sessions.map(entry => ({ ...entry, updatedAt: entry.updatedAt || JSON.stringify(t.files.get(`${entry.providerId}:${entry.nativeSessionId}`) ?? []).length })),
    follow: async (session, read) => t.follow(`${session.providerId}:${session.nativeSessionId}`, read),
    published: key => options.published?.has(key) ?? false,
    append: async (session, observations) => {
      if (options.failAppend?.()) throw new Error('refused');
      for (const observation of observations) appended.push(`${session.nativeSessionId}:${observation.sourceKey}`);
    },
    granted: () => true,
    reportReach: reach => { reaches.push(reach); },
    ledger,
    now: () => options.now ?? 1_000,
    schedule: () => 0,
    cancel: () => undefined,
  };
  return { ...t, ports, appended, reaches, stored };
}

const session = (nativeSessionId: string, createdAt = 0): WatchedSession => ({ providerId: 'claude', nativeSessionId, createdAt, updatedAt: 0 });

describe('the transcript watcher', () => {
  it('starts an old session at its current end, so old history is never read, and appends only what is written after', async () => {
    const h = harness([session('old')]);
    h.files.set('claude:old', ['o1', 'o2', 'o3']);
    const watcher = createTranscriptWatcher(h.ports);
    await watcher.pass();
    expect(h.appended).toEqual([]);
    expect(h.reads.filter(read => read.from < 3)).toEqual([]);
    h.files.get('claude:old')!.push('n1', 'n2');
    await watcher.pass();
    expect(h.appended).toEqual(['old:n1', 'old:n2']);
    expect(h.reads.every(read => read.from >= 3)).toBe(true);
  });

  it('follows a dormant session only when a listing shows its update time moved', async () => {
    const h = harness([session('quiet'), session('busy')]);
    h.files.set('claude:quiet', ['q']); h.files.set('claude:busy', ['b']);
    const watcher = createTranscriptWatcher(h.ports, { listMs: 0, activeMs: 0 });
    await watcher.pass();
    await watcher.pass();
    const first = h.reads.length;
    h.files.get('claude:busy')!.push('b2');
    await watcher.pass();
    expect(h.reads.slice(first).map(read => read.key)).toEqual(['claude:busy']);
    expect(h.appended).toEqual(['busy:b2']);
  });

  it('follows a session active within a day at every pass, between listings', async () => {
    const h = harness([session('active')]);
    h.files.set('claude:active', ['a']);
    const watcher = createTranscriptWatcher(h.ports, { listMs: 60_000 });
    await watcher.pass();
    h.files.get('claude:active')!.push('a2');
    await watcher.pass();
    expect(h.appended).toEqual(['active:a2']);
  });

  it('reads a session created after it began from its start, in calls of bounded size', async () => {
    const sessions: WatchedSession[] = [];
    const h = harness(sessions, { now: 1_000 });
    const watcher = createTranscriptWatcher(h.ports, { listMs: 0 });
    await watcher.pass();
    sessions.push(session('fresh', 5_000));
    h.files.set('claude:fresh', ['f1', 'f2', 'f3', 'f4', 'f5']);
    await watcher.pass();
    expect(h.appended).toEqual(['fresh:f1', 'fresh:f2', 'fresh:f3', 'fresh:f4', 'fresh:f5']);
    expect(h.reads.map(read => read.to - read.from)).toEqual([3, 2]);
  });

  it('resumes after a restart at the cursor it saved, and appends nothing twice', async () => {
    const h = harness([session('s')]);
    h.files.set('claude:s', ['a']);
    await createTranscriptWatcher(h.ports).pass();
    h.files.get('claude:s')!.push('b', 'c');
    await createTranscriptWatcher(h.ports).pass();
    // A new process: a ledger read again from the same file.
    h.files.get('claude:s')!.push('d');
    h.ports.ledger = fileWatcherLedger('/state/watch', memoryFiles(h.stored));
    await createTranscriptWatcher(h.ports).pass();
    expect(h.appended).toEqual(['s:b', 's:c', 's:d']);
  });

  it('keeps its cursor when an append fails, and appends the same items at the next pass', async () => {
    let fail = true;
    const h = harness([session('s')], { failAppend: () => fail });
    h.files.set('claude:s', []);
    const watcher = createTranscriptWatcher(h.ports);
    await watcher.pass();
    h.files.get('claude:s')!.push('x');
    await watcher.pass();
    expect(h.appended).toEqual([]);
    fail = false;
    await watcher.pass();
    expect(h.appended).toEqual(['s:x']);
  });

  it('does not follow a session a runtime publishes, and starts after what the runtime wrote once it is released', async () => {
    const published = new Set(['claude:live']);
    const h = harness([session('live')], { published });
    h.files.set('claude:live', ['a']);
    const watcher = createTranscriptWatcher(h.ports);
    await watcher.pass();
    h.files.get('claude:live')!.push('written-by-runtime');
    await watcher.pass();
    published.clear();
    h.files.get('claude:live')!.push('after');
    await watcher.pass();
    expect(h.appended).toEqual(['live:after']);
  });

  it('moves to the end of a transcript that cannot be followed, and goes on from there', async () => {
    const h = harness([session('s')]);
    h.files.set('claude:s', ['a', 'b', 'c']);
    const watcher = createTranscriptWatcher(h.ports);
    await watcher.pass();
    h.files.set('claude:s', ['rewritten now']);
    await watcher.pass();
    h.files.get('claude:s')!.push('next');
    await watcher.pass();
    expect(h.appended).toEqual(['s:next']);
  });

  it('reports the time it first began as the reach, the same after a restart', async () => {
    const h = harness([], { now: 42_000 });
    const first = createTranscriptWatcher(h.ports);
    first.start();
    await first.pass();
    const later = { ...h.ports, now: () => 99_000, ledger: fileWatcherLedger('/state/watch', memoryFiles(h.stored)) };
    const restarted = createTranscriptWatcher(later);
    restarted.start();
    restarted.reconnected();
    expect(h.reaches).toEqual([42_000, 42_000, 42_000]);
  });
});

describe('the watcher ledger', () => {
  it('keeps each cursor in files of its own, with its digest and the previous cursor, and holds none in memory', () => {
    const stored = new Map<string, string>();
    const writes: string[] = [];
    const ledger = fileWatcherLedger('/state/watch', memoryFiles(stored, writes));
    expect(ledger.cursor('claude:a')).toEqual({ state: 'none' });
    ledger.setCoveredSince(7);
    ledger.setCursor('claude:a', 'cursor-a');
    ledger.setCursor('claude:b', 'cursor-b');
    ledger.setCursor('claude:a', 'cursor-a2');
    expect(new Set(writes.slice(1)).size).toBe(2);
    expect(ledger.cursor('claude:a')).toEqual({ state: 'saved', cursor: 'cursor-a2' });
    const again = fileWatcherLedger('/state/watch', memoryFiles(stored));
    expect([again.coveredSince(), again.cursor('claude:b')]).toEqual([7, { state: 'saved', cursor: 'cursor-b' }]);
  });

  it('reads the previous cursor when the current one is empty, cut short or altered, and says lost when neither can be read', () => {
    const stored = new Map<string, string>();
    const ledger = fileWatcherLedger('/state/watch', memoryFiles(stored));
    ledger.setCursor('claude:a', 'first');
    ledger.setCursor('claude:a', 'second');
    const current = [...stored.keys()].find(path => path.endsWith('.cursor'))!;
    const previous = [...stored.keys()].find(path => path.endsWith('.previous'))!;
    for (const damaged of ['', stored.get(current)!.slice(0, 10), stored.get(current)!.replace('second', 'secoxd')]) {
      stored.set(current, damaged);
      expect(ledger.cursor('claude:a')).toEqual({ state: 'saved', cursor: 'first' });
    }
    stored.delete(current);
    expect(ledger.cursor('claude:a')).toEqual({ state: 'saved', cursor: 'first' });
    stored.set(previous, '');
    expect(ledger.cursor('claude:a')).toEqual({ state: 'lost' });
  });
});

describe('a lost cursor', () => {
  it('reads the transcript again from its start, never from its end, so nothing is skipped', async () => {
    const h = harness([session('s')]);
    h.files.set('claude:s', ['a', 'b']);
    const watcher = createTranscriptWatcher(h.ports);
    await watcher.pass();
    h.files.get('claude:s')!.push('c');
    for (const path of h.stored.keys()) if (path.endsWith('.cursor') || path.endsWith('.previous')) h.stored.set(path, '');
    await watcher.pass();
    expect(h.appended).toEqual(['s:a', 's:b', 's:c']);
  });
});

describe('coverage', () => {
  it('claims nothing until every session\'s start is recorded, so a crash before a first cursor overstates nothing', async () => {
    let now = 1_000;
    const h = harness([session('old-a'), session('old-b')]);
    h.ports.now = () => now;
    h.files.set('claude:old-a', ['a1']); h.files.set('claude:old-b', ['b1']);
    // The first run crashes while it records where old-b starts.
    const follow = h.ports.follow;
    h.ports.follow = async (watched, read) => { if (watched.nativeSessionId === 'old-b') throw new Error('killed'); return follow(watched, read); };
    await createTranscriptWatcher(h.ports).pass();
    expect(h.reaches).toEqual([]);
    expect(h.ports.ledger.coveredSince()).toBeUndefined();
    // Written while no watcher runs, before the restart.
    now = 2_000;
    h.files.get('claude:old-b')!.push('b2');
    now = 3_000;
    h.ports.follow = follow;
    const restarted = createTranscriptWatcher(h.ports);
    await restarted.pass();
    // Coverage starts at the restart: b2, written before it, is not claimed.
    expect(h.reaches).toEqual([3_000]);
    now = 4_000;
    h.files.get('claude:old-b')!.push('b3');
    await restarted.pass();
    expect(h.appended).toEqual(['old-b:b3']);
  });

  it('records where an older session first seen late starts, and moves coverage to then when it was written to meanwhile', async () => {
    let now = 1_000;
    const sessions: WatchedSession[] = [];
    const h = harness(sessions);
    h.ports.now = () => now;
    const watcher = createTranscriptWatcher(h.ports, { listMs: 0 });
    await watcher.pass();
    expect(h.reaches).toEqual([1_000]);
    now = 5_000;
    // Created before coverage began, and written to at 4 s, after it began.
    sessions.push({ ...session('late', 0), updatedAt: 4_000 });
    h.files.set('claude:late', ['l1', 'l2']);
    await watcher.pass();
    expect(h.reaches).toEqual([1_000, 5_000]);
    expect(h.appended).toEqual([]);
    h.files.get('claude:late')!.push('l3');
    await watcher.pass();
    expect(h.appended).toEqual(['late:l3']);
  });
});
