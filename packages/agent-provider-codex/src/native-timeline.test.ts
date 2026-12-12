import { describe, expect, it } from 'vitest';
import type { AgentNativeTimelinePage, ProviderObservation } from '@orchardworks/agent-provider-sdk';

import { CodexAppServerProvider } from './provider.js';
import { createScriptedAppServer } from './test-utils/scripted-app-server.js';

const THREAD = 'root';
const TURNS = 23;

/** A turn of a user message, reasoning, a command, a file change and an answer. */
const turn = (n: number) => ({ id: `t${n}`, status: 'completed', startedAt: 1000 + n, completedAt: 1000 + n, items: [
  { type: 'userMessage', id: `u${n}`, content: [{ type: 'text', text: `Question ${n}` }], startedAtMs: 1 },
  { type: 'reasoning', id: `r${n}`, summary: [`Think ${n}`, 'More'], content: [], startedAtMs: 2 },
  { type: 'commandExecution', id: `c${n}`, command: 'pwd', cwd: '/workspace', status: 'completed', aggregatedOutput: '/workspace\n', exitCode: 0, startedAtMs: 3 },
  { type: 'fileChange', id: `f${n}`, changes: [{ path: '/workspace/a.ts', kind: { type: 'add' }, diff: 'a\n' }], status: 'completed', startedAtMs: 4 },
  { type: 'agentMessage', id: `m${n}`, text: `Answer ${n}`, startedAtMs: 5 },
] });

/** An app-server holding `count` turns that lists them ten at a time, newest first, as the native one does; each connection gets its own. */
function appServer(count = TURNS) {
  const turns = Array.from({ length: count }, (_, index) => turn(index + 1));
  const requests: Array<{ method: string; params: unknown }> = [];
  const connect = () => {
    const native = createScriptedAppServer({
      'initialize': () => ({ userAgent: 'codex' }),
      'thread/resume': () => ({ thread: { id: THREAD, status: { type: 'idle' }, turns: [] } }),
      'thread/read': () => ({ thread: { id: THREAD, status: { type: 'idle' }, cwd: '/workspace' } }),
      'thread/turns/list': value => {
        const params = value as { limit: number; cursor?: string };
        const offset = Number(params.cursor ?? 0);
        return { data: [...turns].reverse().slice(offset, offset + params.limit), nextCursor: offset + params.limit < turns.length ? String(offset + params.limit) : null };
      },
    });
    const record = native.requests;
    const push = record.push.bind(record);
    record.push = (...items) => { requests.push(...items); return push(...items); };
    return native.child;
  };
  return { requests, provider: new CodexAppServerProvider({ spawn: connect }) };
}

const withoutTime = (observations: ProviderObservation[]) => observations.map(({ occurredAt: _occurredAt, ...rest }) => rest);
async function readAllPages(provider: CodexAppServerProvider, limit?: number): Promise<AgentNativeTimelinePage[]> {
  const pages: AgentNativeTimelinePage[] = [];
  let cursor: string | undefined;
  do {
    const page = await provider.readNativeTimeline(THREAD, { ...(cursor ? { cursor } : {}), ...(limit ? { limit } : {}) });
    pages.push(page); cursor = page.olderCursor;
  } while (cursor);
  return pages;
}

/** What a resumed session shows of the thread: the newest page before its history boundary, then each older page it reads. */
async function reread(): Promise<ProviderObservation[]> {
  const { provider } = appServer();
  const session = await provider.resumeSession({ providerId: 'codex', sessionId: THREAD, opaque: '{}' });
  try {
    const newest: ProviderObservation[] = [];
    for await (const item of session.observe()) { if (item.type === 'history_boundary') break; if (item.type === 'observation') newest.push(item); }
    const reader = session as unknown as { readTimelineHistory(cursor: string): Promise<{ observations: ProviderObservation[]; nextCursor?: string }> };
    const older: ProviderObservation[][] = [];
    for (let cursor: string | undefined = '10'; cursor;) { const page = await reader.readTimelineHistory(cursor); older.unshift(page.observations); cursor = page.nextCursor; }
    return [...older.flat(), ...newest];
  } finally { await session.dispose(); }
}
const keyOf = (observation: ProviderObservation) => observation.itemIdentity?.key;

describe('Codex readNativeTimeline', () => {
  it('gives pages whose concatenation, oldest page first, equals the reread of the resumed session', async () => {
    const { provider } = appServer();
    const pages = await readAllPages(provider, 1);
    expect(pages).toHaveLength(3);
    const joined = pages.reverse().flatMap(page => page.observations);
    expect(withoutTime(joined)).toEqual(withoutTime(await reread()));
    expect(joined.every(observation => observation.delivery === 'history')).toBe(true);
    expect(joined).toHaveLength(TURNS * 5);
  });

  it('reads the newest turns first, whole turns only, and an older cursor leads to the turns before', async () => {
    const { provider } = appServer();
    const [newest, middle, oldest] = await readAllPages(provider, 1);
    const turnIds = (page: AgentNativeTimelinePage) => [...new Set(page.observations.flatMap(({ event }) => event.type === 'timeline' && event.turnId ? [event.turnId] : []))];
    expect(turnIds(newest!)).toEqual(Array.from({ length: 10 }, (_, index) => `t${14 + index}`));
    expect(turnIds(middle!)).toEqual(Array.from({ length: 10 }, (_, index) => `t${4 + index}`));
    expect(turnIds(oldest!)).toEqual(['t1', 't2', 't3']);
    expect(oldest!.olderCursor).toBeUndefined();
    // Oldest first inside a page.
    expect(keyOf(newest!.observations[0]!)).toBe('user:u14');
    expect(keyOf(newest!.observations.at(-1)!)).toBe('assistant:m23');
  });

  it('reads native pages until a page holds the limit of items, and defaults to 200', async () => {
    const { provider } = appServer();
    const [first, second] = await readAllPages(provider, 60);
    expect(new Set(first!.observations.map(keyOf)).size).toBe(100);
    expect(second!.olderCursor).toBeUndefined();
    const all = await provider.readNativeTimeline(THREAD);
    expect(new Set(all.observations.map(keyOf)).size).toBe(TURNS * 5);
    expect(all.olderCursor).toBeUndefined();
    const big = appServer(60);
    const defaulted = await big.provider.readNativeTimeline(THREAD);
    expect(new Set(defaulted.observations.map(keyOf)).size).toBe(200);
    expect(defaulted.olderCursor).toBeDefined();
  });

  it('never resumes the thread, starts a turn or loads the thread to read a timeline', async () => {
    const { provider, requests } = appServer();
    await readAllPages(provider, 1);
    const methods = new Set(requests.map(request => request.method));
    expect([...methods].sort()).toEqual(['initialize', 'thread/read', 'thread/turns/list']);
    expect(requests.filter(request => request.method === 'thread/read').every(request => (request.params as { includeTurns: boolean }).includeTurns === false)).toBe(true);
  });

  it('refuses a bad limit and a thread the server does not hold', async () => {
    const { provider } = appServer();
    await expect(provider.readNativeTimeline(THREAD, { limit: 0 })).rejects.toThrow(/limit/);
    await expect(new CodexAppServerProvider({ spawn: () => createScriptedAppServer({ 'initialize': () => ({}), 'thread/read': () => ({ thread: { id: 'other' } }) }).child }).readNativeTimeline(THREAD)).rejects.toThrow(/unavailable|metadata/);
  });
});
