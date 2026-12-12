import { describe, expect, it, vi } from 'vitest';
import { journalObservation } from '@orchardworks/agent-provider-sdk/testing';
import type { AgentNativeTimelinePage, ProviderObservation, ProviderStreamItem } from '@orchardworks/agent-provider-sdk';

import type { ClaudeCatalog, ClaudeTimelineMessage } from './catalog.js';
import { Channel } from './channel.js';
import { ClaudeAgentProvider } from './provider.js';

const SESSION = '22222222-2222-4222-8222-222222222222';
const envelope = { session_id: SESSION, parent_tool_use_id: null, parent_agent_id: null };
const user = (uuid: string, text: string): ClaudeTimelineMessage => ({ ...envelope, type: 'user', uuid, message: { role: 'user', content: text }, turnId: uuid }) as ClaudeTimelineMessage;
const assistant = (uuid: string, id: string, content: unknown[], turnId: string): ClaudeTimelineMessage =>
  ({ ...envelope, type: 'assistant', uuid, message: { id, model: 'claude-sonnet-4-5', role: 'assistant', content }, turnId }) as ClaudeTimelineMessage;
const toolResult = (uuid: string, toolUseId: string, output: string, turnId: string): ClaudeTimelineMessage =>
  ({ ...envelope, type: 'user', uuid, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content: output }] }, turnId }) as ClaudeTimelineMessage;

/** A conversation of `turns` turns: thinking, text, one tool with its result, and every fifth turn two parallel tools whose results come in reverse order. */
function conversation(turns: number): ClaudeTimelineMessage[] {
  const rows: ClaudeTimelineMessage[] = [];
  for (let n = 1; n <= turns; n++) {
    const turn = `u${n}`;
    rows.push(user(turn, `Question ${n}`));
    rows.push(assistant(`a${n}-1`, `msg-${n}-1`, [{ type: 'thinking', thinking: `Thought ${n}` }, { type: 'text', text: `Working on ${n}.` }], turn));
    if (n % 5 === 0) {
      rows.push(assistant(`a${n}-2`, `msg-${n}-2`, [{ type: 'tool_use', id: `tool-${n}-a`, name: 'Bash', input: { command: 'echo a' } }, { type: 'tool_use', id: `tool-${n}-b`, name: 'Bash', input: { command: 'echo b' } }], turn));
      rows.push(toolResult(`r${n}-b`, `tool-${n}-b`, 'b', turn), toolResult(`r${n}-a`, `tool-${n}-a`, 'a', turn));
    } else {
      rows.push(assistant(`a${n}-2`, `msg-${n}-2`, [{ type: 'tool_use', id: `tool-${n}`, name: 'Bash', input: { command: 'pwd' } }], turn));
      rows.push(toolResult(`r${n}`, `tool-${n}`, '/workspace', turn));
    }
    rows.push(assistant(`a${n}-3`, `msg-${n}-3`, [{ type: 'text', text: `Done ${n}.` }], turn));
  }
  return rows;
}

function fakeCatalog(rows: ClaudeTimelineMessage[]) {
  const calls = { info: 0, timelineMessages: 0 };
  const catalog: ClaudeCatalog = { list: async () => [], info: async () => { calls.info++; return { cwd: process.cwd() } as never; },
    messages: async () => rows, timelineMessages: async () => { calls.timelineMessages++; return rows; }, childStates: async () => [] };
  return { catalog, calls };
}

/** What a resumed session shows before its history boundary, as the journal reads it. */
async function reread(rows: ClaudeTimelineMessage[]): Promise<ProviderObservation[]> {
  const provider = new ClaudeAgentProvider({ catalog: fakeCatalog(rows).catalog, query: () => {
    const events = new Channel<any>();
    return { [Symbol.asyncIterator]: () => events[Symbol.asyncIterator](), initializationResult: async () => ({}), close: () => events.close(),
      interrupt: async () => {}, setPermissionMode: async () => {} } as never;
  } });
  const session = await provider.resumeSession({ providerId: 'claude', sessionId: SESSION, opaque: '{}' });
  const history: ProviderStreamItem[] = [];
  try {
    for await (const item of session.observe()) { if (item.type === 'history_boundary') break; history.push(item); }
  } finally { await session.dispose(); await provider.dispose(); }
  return history.filter(journalObservation);
}

/** A provider that cannot start Claude Code: any query it is asked for fails the test. */
function readerWithoutProcess(rows: ClaudeTimelineMessage[]) {
  const { catalog, calls } = fakeCatalog(rows);
  const query = vi.fn(() => { throw new Error('No Claude Code process may start to read a timeline.'); });
  return { provider: new ClaudeAgentProvider({ catalog, query: query as never }), query, calls };
}

const withoutTime = (observations: ProviderObservation[]) => observations.map(({ occurredAt: _occurredAt, ...rest }) => rest);
async function readAllPages(provider: ClaudeAgentProvider, limit?: number): Promise<AgentNativeTimelinePage[]> {
  const pages: AgentNativeTimelinePage[] = [];
  let cursor: string | undefined;
  do {
    const page = await provider.readNativeTimeline(SESSION, { ...(cursor ? { cursor } : {}), ...(limit ? { limit } : {}) });
    pages.push(page); cursor = page.olderCursor;
  } while (cursor);
  return pages;
}
const keyOf = (observation: ProviderObservation) => observation.itemIdentity?.key;

describe('Claude readNativeTimeline', () => {
  it('gives pages whose concatenation, oldest page first, equals the reread of the resumed session', async () => {
    const rows = conversation(30);
    const { provider } = readerWithoutProcess(rows);
    const pages = await readAllPages(provider, 25);
    expect(pages.length).toBeGreaterThan(3);
    const joined = pages.reverse().flatMap(page => page.observations);
    expect(withoutTime(joined)).toEqual(withoutTime(await reread(rows)));
    expect(joined.every(observation => observation.delivery === 'history')).toBe(true);
  });

  it('reads the newest page first, with at most the limit of items, and no item split across pages', async () => {
    const rows = conversation(30);
    const { provider } = readerWithoutProcess(rows);
    const [newest, ...older] = await readAllPages(provider, 25);
    expect(keyOf(newest!.observations.at(-1)!)).toBe('assistant:msg-30-3:0');
    const pageKeys = [newest!, ...older].map(page => new Set(page.observations.map(keyOf)));
    for (const keys of pageKeys) expect(keys.size).toBeLessThanOrEqual(25 + 2);
    const seen = new Set<string | undefined>();
    for (const keys of pageKeys) { for (const key of keys) expect(seen.has(key), String(key)).toBe(false); keys.forEach(key => seen.add(key)); }
  });

  it('keeps parallel tools whose results come in reverse order whole in one page', async () => {
    const rows = conversation(10);
    const { provider } = readerWithoutProcess(rows);
    const pages = await readAllPages(provider, 3);
    const holding = pages.filter(page => page.observations.some(observation => keyOf(observation) === 'tool:tool-5-a'));
    expect(holding).toHaveLength(1);
    expect(holding[0]!.observations.filter(observation => ['tool:tool-5-a', 'tool:tool-5-b'].includes(keyOf(observation)!))).toHaveLength(4);
  });

  it('defaults to a page of 200 items and gives a short session as one page without a cursor', async () => {
    const small = readerWithoutProcess(conversation(3));
    const [only, ...rest] = await readAllPages(small.provider);
    expect(rest).toEqual([]);
    expect(only!.olderCursor).toBeUndefined();
    const large = readerWithoutProcess(conversation(120));
    const first = await large.provider.readNativeTimeline(SESSION);
    expect(new Set(first.observations.map(keyOf)).size).toBeLessThanOrEqual(200 + 2);
    expect(first.olderCursor).toBeDefined();
  });

  it('starts no Claude Code process and reads only through the catalog', async () => {
    const { provider, query, calls } = readerWithoutProcess(conversation(8));
    await readAllPages(provider, 10);
    expect(query).not.toHaveBeenCalled();
    expect(calls.timelineMessages).toBeGreaterThan(0);
  });

  it('refuses a foreign cursor, a bad limit, a rewritten transcript and an unknown session', async () => {
    const { provider } = readerWithoutProcess(conversation(12));
    const { olderCursor } = await provider.readNativeTimeline(SESSION, { limit: 5 });
    await expect(provider.readNativeTimeline(SESSION, { cursor: 'not-a-cursor' })).rejects.toThrow(/cursor/);
    await expect(provider.readNativeTimeline(SESSION, { limit: 0 })).rejects.toThrow(/limit/);
    await expect(provider.readNativeTimeline('not-a-session')).rejects.toThrow(/identity/);
    const rewritten = readerWithoutProcess(conversation(12).slice(2));
    await expect(rewritten.provider.readNativeTimeline(SESSION, { cursor: olderCursor! })).rejects.toThrow(/changed/);
    const missing = new ClaudeAgentProvider({ catalog: { list: async () => [], info: async () => undefined, messages: async () => [] } });
    await expect(missing.readNativeTimeline(SESSION)).rejects.toThrow(/unavailable/);
  });

  it('still reads the older pages after rows were appended to the transcript', async () => {
    const rows = conversation(12);
    const { provider } = readerWithoutProcess(rows);
    const { olderCursor } = await provider.readNativeTimeline(SESSION, { limit: 10 });
    rows.push(user('late', 'Later'));
    const older = await provider.readNativeTimeline(SESSION, { cursor: olderCursor!, limit: 10 });
    expect(older.observations.length).toBeGreaterThan(0);
  });
});
