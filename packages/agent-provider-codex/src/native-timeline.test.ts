import { describe, expect, it } from 'vitest';
import type { AgentNativeTimelineFollow, ProviderObservation } from '@orchardworks/agent-provider-sdk';

import { CodexAppServerProvider } from './provider.js';
import { createScriptedAppServer } from './test-utils/scripted-app-server.js';

const THREAD = 'root';

/** A turn of a user message, reasoning, a command, a file change and an answer. */
const turn = (n: number, status = 'completed') => ({ id: `t${n}`, status, startedAt: 1000 + n, completedAt: 1000 + n, items: [
  { type: 'userMessage', id: `u${n}`, content: [{ type: 'text', text: `Question ${n}` }], startedAtMs: 1 },
  { type: 'reasoning', id: `r${n}`, summary: [`Think ${n}`, 'More'], content: [], startedAtMs: 2 },
  { type: 'commandExecution', id: `c${n}`, command: 'pwd', cwd: '/workspace', status: 'completed', aggregatedOutput: '/workspace\n', exitCode: 0, startedAtMs: 3 },
  { type: 'fileChange', id: `f${n}`, changes: [{ path: '/workspace/a.ts', kind: { type: 'add' }, diff: 'a\n' }], status: 'completed', startedAtMs: 4 },
  { type: 'agentMessage', id: `m${n}`, text: `Answer ${n}`, startedAtMs: 5 },
] });

/** An app-server holding the turns of `native.turns`, which a test grows; it lists them as the native one does, in either direction. */
function appServer(initial: number) {
  const native = { turns: Array.from({ length: initial }, (_, index) => turn(index + 1)) };
  const requests: Array<{ method: string; params: Record<string, any> }> = [];
  const connect = () => {
    const scripted = createScriptedAppServer({
      'initialize': () => ({ userAgent: 'codex' }),
      'thread/resume': () => ({ thread: { id: THREAD, status: { type: 'idle' }, turns: [] } }),
      'thread/read': () => ({ thread: { id: THREAD, status: { type: 'idle' }, cwd: '/workspace' } }),
      'thread/turns/list': value => {
        const params = value as { limit: number; cursor?: string; sortDirection?: string; itemsView?: string };
        const ordered = params.sortDirection === 'asc' ? [...native.turns] : [...native.turns].reverse();
        const offset = Number(params.cursor ?? 0);
        const data = ordered.slice(offset, offset + params.limit).map(entry => params.itemsView === 'notLoaded' ? { ...entry, items: [], itemsView: 'notLoaded' } : entry);
        return { data, nextCursor: offset + params.limit < ordered.length ? String(offset + params.limit) : null };
      },
    });
    const push = scripted.requests.push.bind(scripted.requests);
    scripted.requests.push = (...items) => { requests.push(...items as never[]); return push(...items); };
    return scripted.child;
  };
  return { native, requests, provider: new CodexAppServerProvider({ spawn: connect }) };
}

const withoutTime = (observations: ProviderObservation[]) => observations.map(({ occurredAt: _occurredAt, ...rest }) => rest);

/** What a resumed session shows of a thread of `count` turns: the newest page before its history boundary, then each older page it reads. */
async function reread(count: number): Promise<ProviderObservation[]> {
  const { provider } = appServer(count);
  const session = await provider.resumeSession({ providerId: 'codex', sessionId: THREAD, opaque: '{}' });
  try {
    const newest: ProviderObservation[] = [];
    for await (const item of session.observe()) { if (item.type === 'history_boundary') break; if (item.type === 'observation') newest.push(item); }
    const reader = session as unknown as { readTimelineHistory(cursor: string): Promise<{ observations: ProviderObservation[]; nextCursor?: string }> };
    const older: ProviderObservation[][] = [];
    for (let cursor: string | undefined = '10'; cursor && count > 10;) { const page = await reader.readTimelineHistory(cursor); older.unshift(page.observations); cursor = page.nextCursor; }
    return [...older.flat(), ...newest];
  } finally { await session.dispose(); }
}

/** Calls the follow until it has nothing more; returns what it gave and the last answer. */
async function drain(provider: CodexAppServerProvider, options: { cursor?: string; fromStart?: true }) {
  const observations: ProviderObservation[] = [];
  let answer: AgentNativeTimelineFollow = { observations, cursor: options.cursor ?? '' };
  let calls = 0;
  for (let step: { cursor?: string; fromStart?: true } = options; ; step = { cursor: answer.cursor }) {
    answer = await provider.followNativeTimeline(THREAD, step); calls++;
    observations.push(...answer.observations);
    if (!answer.more) return { observations, answer, calls };
  }
}
const decodeState = (cursor: string) => JSON.parse(Buffer.from(cursor, 'base64url').toString()) as { t: string | null; a?: string };

describe('Codex followNativeTimeline', () => {
  it('starts at the newest finished turn by reading only a page of two turns without their items, and gives nothing', async () => {
    const { provider, requests } = appServer(23);
    const start = await provider.followNativeTimeline(THREAD);
    expect(start.observations).toEqual([]);
    expect(decodeState(start.cursor).t).toBe('t23');
    const lists = requests.filter(request => request.method === 'thread/turns/list');
    expect(lists).toHaveLength(1);
    expect(lists[0]!.params).toMatchObject({ limit: 2, itemsView: 'notLoaded', sortDirection: 'desc' });
  });

  it('gives the turns written after the cursor, equal to the reread of the resumed session, however they arrive', async () => {
    const full = await reread(14);
    for (const groups of [[1, 1, 1, 1, 1, 1], [3, 3], [6]]) {
      const { provider, native } = appServer(8);
      let { cursor } = await provider.followNativeTimeline(THREAD);
      const observations: ProviderObservation[] = [];
      let written = 8;
      for (const group of groups) {
        for (let n = 0; n < group; n++) native.turns.push(turn(++written));
        const result = await drain(provider, { cursor });
        observations.push(...result.observations); cursor = result.answer.cursor;
      }
      expect(withoutTime(observations), `groups ${groups}`).toEqual(withoutTime(full.slice(8 * 5)));
      expect(observations.every(observation => observation.delivery === 'history')).toBe(true);
    }
  });

  it('reads only the newest turns until the one the cursor names: one page of two turns for one new turn', async () => {
    const { provider, native, requests } = appServer(40);
    const { cursor } = await provider.followNativeTimeline(THREAD);
    native.turns.push(turn(41));
    requests.length = 0;
    const result = await provider.followNativeTimeline(THREAD, { cursor });
    expect(result.observations).toHaveLength(5);
    const lists = requests.filter(request => request.method === 'thread/turns/list');
    expect(lists).toHaveLength(1);
    expect(lists[0]!.params).toMatchObject({ limit: 2, sortDirection: 'desc', itemsView: 'full' });
    expect(lists[0]!.params.cursor).toBeUndefined();
    const idle = await provider.followNativeTimeline(THREAD, { cursor: result.cursor });
    expect(idle.observations).toEqual([]);
    expect(idle.cursor).toBe(result.cursor);
  });

  it('gives a turn only when it is no longer in progress, and the turns after it with it', async () => {
    const { provider, native } = appServer(3);
    const { cursor } = await provider.followNativeTimeline(THREAD);
    native.turns.push(turn(4), turn(5, 'inProgress'));
    const first = await provider.followNativeTimeline(THREAD, { cursor });
    expect(new Set(first.observations.map(({ event }) => event.type === 'timeline' ? event.turnId : undefined))).toEqual(new Set(['t4']));
    native.turns[4] = turn(5);
    const second = await provider.followNativeTimeline(THREAD, { cursor: first.cursor });
    expect(new Set(second.observations.map(({ event }) => event.type === 'timeline' ? event.turnId : undefined))).toEqual(new Set(['t5']));
    // A thread whose newest turn runs starts at the turn before it, so the running turn is given whole when it ends.
    const running = appServer(2);
    running.native.turns.push(turn(3, 'inProgress'));
    const start = await running.provider.followNativeTimeline(THREAD);
    expect(decodeState(start.cursor).t).toBe('t2');
    running.native.turns[2] = turn(3);
    expect((await running.provider.followNativeTimeline(THREAD, { cursor: start.cursor })).observations).toHaveLength(5);
  });

  it('follows a thread from its first turn in ascending pages of ten, then on as it grows', async () => {
    const { provider, native } = appServer(23);
    const caught = await drain(provider, { fromStart: true });
    expect(caught.calls).toBe(3);
    expect(withoutTime(caught.observations)).toEqual(withoutTime(await reread(23)));
    native.turns.push(turn(24));
    const next = await drain(provider, { cursor: caught.answer.cursor });
    expect(next.observations).toHaveLength(5);
    expect(next.calls).toBe(1);
  });

  it('answers reset when the turn the cursor names is gone, and follows on from the end', async () => {
    const { provider, native } = appServer(25);
    const { cursor } = await provider.followNativeTimeline(THREAD);
    native.turns.splice(0, native.turns.length, ...Array.from({ length: 30 }, (_, index) => turn(100 + index)));
    const result = await provider.followNativeTimeline(THREAD, { cursor });
    expect(result).toMatchObject({ reset: true, observations: [] });
    expect(decodeState(result.cursor).t).toBe('t129');
    const foreign = await provider.followNativeTimeline(THREAD, { cursor: 'not-a-cursor' });
    expect(foreign).toMatchObject({ reset: true, observations: [] });
  });

  it('never resumes the thread, starts a turn or loads the thread to follow it', async () => {
    const { provider, native, requests } = appServer(12);
    const { cursor } = await provider.followNativeTimeline(THREAD);
    native.turns.push(turn(13));
    await provider.followNativeTimeline(THREAD, { cursor });
    await drain(appServer(23).provider, { fromStart: true });
    expect([...new Set(requests.map(request => request.method))].sort()).toEqual(['initialize', 'thread/read', 'thread/turns/list']);
    expect(requests.filter(request => request.method === 'thread/read').every(request => request.params.includeTurns === false)).toBe(true);
  });

  it('refuses a bad size and a thread the server does not hold', async () => {
    const { provider } = appServer(2);
    await expect(provider.followNativeTimeline(THREAD, { maxBytes: 0 })).rejects.toThrow(/size/);
    await expect(new CodexAppServerProvider({ spawn: () => createScriptedAppServer({ 'initialize': () => ({}), 'thread/read': () => ({ thread: { id: 'other' } }) }).child }).followNativeTimeline(THREAD)).rejects.toThrow(/unavailable/);
  });
});
