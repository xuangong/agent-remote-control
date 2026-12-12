import type { AgentNativeTimelineFollow, ProviderObservation } from '@orchardworks/agent-provider-sdk';
import { describe, expect, it } from 'vitest';

import { createTranscriptWatcher, fileWatcherLedger, type TranscriptWatcherPorts, type WatchedSession } from './transcript-watcher.js';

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
  const ledger = fileWatcherLedger('/state/watch', { read: path => stored.get(path), write: (path, text) => { stored.set(path, text); } });
  const ports: TranscriptWatcherPorts = {
    // A session's update time moves as its transcript grows or changes.
    sessions: async () => sessions.map(entry => ({ ...entry, updatedAt: JSON.stringify(t.files.get(`${entry.providerId}:${entry.nativeSessionId}`) ?? []).length })),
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
    const h = harness([session('fresh', 5_000)], { now: 1_000 });
    h.files.set('claude:fresh', ['f1', 'f2', 'f3', 'f4', 'f5']);
    await createTranscriptWatcher(h.ports).pass();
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
    h.ports.ledger = fileWatcherLedger('/state/watch', { read: path => h.stored.get(path), write: (path, text) => { h.stored.set(path, text); } });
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
    createTranscriptWatcher(h.ports).start();
    const later = { ...h.ports, now: () => 99_000, ledger: fileWatcherLedger('/state/watch', { read: path => h.stored.get(path), write: (path, text) => { h.stored.set(path, text); } }) };
    const restarted = createTranscriptWatcher(later);
    restarted.start();
    restarted.reconnected();
    expect(h.reaches).toEqual([42_000, 42_000, 42_000]);
  });
});

describe('the watcher ledger', () => {
  it('keeps each cursor in a file of its own, writes only that file when it moves, and holds none in memory', () => {
    const stored = new Map<string, string>();
    const writes: string[] = [];
    const io = { read: (path: string) => stored.get(path), write: (path: string, text: string) => { writes.push(path); stored.set(path, text); } };
    const ledger = fileWatcherLedger('/state/watch', io);
    ledger.setCoveredSince(7);
    ledger.setCursor('claude:a', 'cursor-a');
    ledger.setCursor('claude:b', 'cursor-b');
    ledger.setCursor('claude:a', 'cursor-a2');
    expect(new Set(writes.slice(1)).size).toBe(2);
    expect(writes.slice(1).every(path => path.startsWith('/state/watch/') && path.endsWith('.cursor'))).toBe(true);
    stored.set(writes[1]!, 'changed on disk');
    expect(ledger.cursor('claude:a')).toBe('changed on disk');
    const again = fileWatcherLedger('/state/watch', io);
    expect([again.coveredSince(), again.cursor('claude:b')]).toEqual([7, 'cursor-b']);
  });
});
