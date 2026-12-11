import { describe, expect, it } from 'vitest';
import type { AgentTimelineItem, ProjectedTimelineEntry } from '@orchardworks/agent-remote-protocol';
import { contentLines, PLACELESS_TURNS, ReadCursors, readQuery, readSession, READ_BUDGET, SKIPPED_NOTE, type FetchReadPage, type ReadPage } from './session-reading.js';

/** A session's timeline as a Controller pages it: tail, before and after a cursor, one seq per entry. */
class FakeSession {
  epoch = 'e1';
  readonly entries: ProjectedTimelineEntry[] = [];
  readonly requests: Parameters<FetchReadPage>[0][] = [];
  private clock = Date.parse('2026-12-11T05:00:00Z');
  add(item: AgentTimelineItem, turnId = 't1', minutes = 1): this {
    this.clock += minutes * 60_000;
    const seq = (this.entries.at(-1)?.seqEnd ?? 0) + 1;
    this.entries.push({ providerId: 'claude', item, turnId, timestamp: new Date(this.clock).toISOString(), seqStart: seq, seqEnd: seq, sourceSeqRanges: [{ startSeq: seq, endSeq: seq }], collapsed: [], resources: [] } as ProjectedTimelineEntry);
    return this;
  }
  person(text: string, turnId: string) { return this.add({ type: 'user_message', text, messageId: `m-${text}` } as AgentTimelineItem, turnId); }
  agent(text: string, turnId = 't1') { return this.add({ type: 'assistant_message', text, messageId: `a-${this.entries.length}` } as AgentTimelineItem, turnId); }
  tool(name: string, output: string, turnId = 't1', status: 'completed' | 'failed' = 'completed') {
    return this.add({ type: 'tool_call', callId: `call-${this.entries.length + 1}`, name, detail: { type: 'other', description: name },
      result: { content: [{ type: 'text', text: output }] }, status, error: status === 'failed' ? 'it failed' : null } as AgentTimelineItem, turnId);
  }
  /** The message being written grows: its entry spans one more seq. */
  grow(text: string) {
    const last = this.entries.at(-1)!;
    this.entries[this.entries.length - 1] = { ...last, item: { ...last.item, text } as AgentTimelineItem, seqEnd: last.seqEnd + 1 };
  }
  readonly fetch: FetchReadPage = async request => {
    this.requests.push(request);
    const { direction, cursor, limit } = request;
    const page = (entries: ProjectedTimelineEntry[], flags: Partial<ReadPage> = {}): ReadPage => {
      const first = entries[0], last = entries.at(-1), end = this.entries.at(-1)?.seqEnd ?? 0;
      return { requestId: 'r', agentId: 'a', direction, epoch: this.epoch, reset: false, staleCursor: false, gap: false, window: { minSeq: 1, maxSeq: end, nextSeq: end + 1 },
        startCursor: first ? { epoch: this.epoch, seq: first.seqStart } : null, endCursor: last ? { epoch: this.epoch, seq: last.seqEnd } : null,
        hasOlder: !!first && first.seqStart > 1, hasNewer: !!last && last.seqEnd < end, entries, error: null, ...flags };
    };
    if (cursor && cursor.epoch !== this.epoch) return page([], { reset: true, staleCursor: true, error: 'Timeline cursor epoch was replaced.' });
    if (direction === 'tail') return page(this.entries.slice(-limit));
    if (direction === 'before') return page(this.entries.filter(entry => entry.seqStart < cursor!.seq).slice(-limit));
    return page(this.entries.filter(entry => entry.seqEnd > cursor!.seq).slice(0, limit));
  };
}

/** text, tool, text, tool, text: a coordinator that speaks between its tool calls, with tens of KB of tool output, as Claude records it. */
function coordinatorTurn(session = new FakeSession(), turn = 't1', output = 'x'.repeat(12_000)) {
  return session.person('One summary cost $250?', turn).agent('That number looks wrong. Let me check.', turn)
    .tool('mcp__agent_remote__board', output, turn).agent('Run 2 came before the fix shipped.', turn)
    .tool('Bash', output, turn).tool('Bash', output, turn, 'failed').agent('I opened a sub-session to audit the runs.', turn);
}
const words = (result: Record<string, unknown>) => (result.lines as Array<Record<string, unknown>>).map(line => line.person ?? line.agent ?? line.input ?? line.letter ?? `[${line.work}]`);

describe('contentLines', () => {
  it('keeps every message in order and folds the steps between two messages into one work line with its seq range', () => {
    const session = coordinatorTurn();
    expect(contentLines(session.entries)).toEqual([
      { seq: 1, at: '2026-12-11T05:01:00Z', turn: 't1', person: 'One summary cost $250?' },
      { seq: 2, at: '2026-12-11T05:02:00Z', agent: 'That number looks wrong. Let me check.' },
      { seq: '3-3', at: '2026-12-11T05:03:00Z', work: 'mcp__agent_remote__board' },
      { seq: 4, at: '2026-12-11T05:04:00Z', agent: 'Run 2 came before the fix shipped.' },
      { seq: '5-6', at: '2026-12-11T05:05:00Z', work: 'Bash ×2', failed: 1 },
      { seq: 7, at: '2026-12-11T05:07:00Z', agent: 'I opened a sub-session to audit the runs.' },
    ]);
  });

  it('names a turn once, where it starts', () => {
    const session = coordinatorTurn();
    coordinatorTurn(session, 't2');
    expect(contentLines(session.entries).filter(line => line.turn).map(line => [line.seq, line.turn])).toEqual([[1, 't1'], [8, 't2']]);
  });
});

describe('readSession', () => {
  it('returns content only by default: the words of the turn and no tool output', async () => {
    const session = coordinatorTurn();
    const result = await readSession(session.fetch, {});
    expect(words(result)).toEqual(['One summary cost $250?', 'That number looks wrong. Let me check.', '[mcp__agent_remote__board]', 'Run 2 came before the fix shipped.', '[Bash ×2]', 'I opened a sub-session to audit the runs.']);
    expect(JSON.stringify(result)).not.toContain('xxxx');
    expect(JSON.stringify(result).length).toBeLessThan(1500);
    const full = await readSession(session.fetch, { view: 'full' });
    expect((full.entries as unknown[]).length).toBe(7);
    expect(JSON.stringify(full).length).toBeGreaterThan(36_000);
  });

  it('gives a reader only what it has not read yet, then nothing, and the recent page again when asked', async () => {
    const session = coordinatorTurn(), cursors = new ReadCursors();
    const read = (query = {}, key = 'coordinator') => readSession(session.fetch, query, cursors, key);
    expect(words(await read())).toHaveLength(6);
    expect(await read()).toEqual({ epoch: 'e1', unread: true, lines: [], note: 'Nothing new since your last read.' });
    session.agent('Still auditing run 6.', 't1');
    expect(words(await read())).toEqual(['Still auditing run 6.']);
    // Another reader keeps its own place.
    expect(words(await read({}, 'other reader'))).toHaveLength(7);
    // unread false reads the recent page again.
    expect(words(await read({ unread: false }))).toHaveLength(7);
  });

  it('after the place is lost (a restart or a move), gives the last turns only, says earlier content was skipped and how to read it', async () => {
    const session = new FakeSession();
    for (let turn = 1; turn <= 8; turn++) session.person(`ask ${turn}`, `t${turn}`).agent(`answer ${turn}`, `t${turn}`);
    const cursors = new ReadCursors();
    await readSession(session.fetch, {}, cursors, 'coordinator');
    session.person('ask 9', 't9').agent('answer 9', 't9');
    // The Controller restarted: its places are gone.
    const lost = await readSession(session.fetch, {}, new ReadCursors(), 'coordinator');
    expect(words(lost)).toEqual(['ask 7', 'answer 7', 'ask 8', 'answer 8', 'ask 9', 'answer 9']);
    expect(PLACELESS_TURNS).toBe(3);
    expect(lost.skipped).toBe(SKIPPED_NOTE);
    expect(SKIPPED_NOTE).toMatch(/earlier content was skipped/);
    expect(SKIPPED_NOTE).toMatch(/before .*since.*detail/);
    // The older cursor reads what was skipped.
    const earlier = await readSession(session.fetch, { before: lost.older as { epoch: string; seq: number } });
    expect(words(earlier).at(-1)).toBe('answer 6');
    // A short session loses nothing and says nothing.
    const short = coordinatorTurn();
    expect((await readSession(short.fetch, {}, new ReadCursors(), 'reader')).skipped).toBeUndefined();
  });

  it('returns a message again while it is still being written', async () => {
    const session = coordinatorTurn(), cursors = new ReadCursors();
    session.agent('Run 6 cost');
    await readSession(session.fetch, {}, cursors, 'reader');
    session.grow('Run 6 cost $18.8, counted twice.');
    expect(words(await readSession(session.fetch, {}, cursors, 'reader'))).toEqual(['Run 6 cost $18.8, counted twice.']);
  });

  it('catches up through several pages after the cursor, in order', async () => {
    const session = new FakeSession(), cursors = new ReadCursors();
    session.agent('start');
    await readSession(session.fetch, {}, cursors, 'reader');
    for (let index = 0; index < 120; index++) session.agent(`report ${index}`);
    const result = await readSession(session.fetch, {}, cursors, 'reader');
    expect(words(result)).toEqual(Array.from({ length: 120 }, (_, index) => `report ${index}`));
    expect(session.requests.filter(request => request.direction === 'after')).toHaveLength(3);
  });

  it('reads the recent page again when the session was replaced since the last read', async () => {
    const session = coordinatorTurn(), cursors = new ReadCursors();
    await readSession(session.fetch, {}, cursors, 'reader');
    session.epoch = 'e2';
    const result = await readSession(session.fetch, {}, cursors, 'reader');
    expect(result).toMatchObject({ epoch: 'e2', reset: true });
    expect(words(result)).toHaveLength(6);
  });

  it('keeps a time range, going back past the recent page for since', async () => {
    const session = new FakeSession();
    for (let index = 0; index < 60; index++) session.agent(`report ${index}`);
    // report n was written at 05:(n+1):00.
    const since = await readSession(session.fetch, readQuery({ since: '2026-12-11T05:11:00Z', until: '2026-12-11T05:15:00Z' }));
    expect(words(since)).toEqual(['report 10', 'report 11', 'report 12', 'report 13', 'report 14']);
  });

  it('a read up to a time leaves the reader\'s place where it was', async () => {
    const session = coordinatorTurn(), cursors = new ReadCursors();
    await readSession(session.fetch, readQuery({ until: '2026-12-11T05:03:00Z' }), cursors, 'reader');
    expect(words(await readSession(session.fetch, {}, cursors, 'reader'))).toHaveLength(6);
  });

  it('reads steps whole on request: by seq or range, by turn, by tool name or call id', async () => {
    const session = coordinatorTurn();
    coordinatorTurn(session, 't2', 'second turn output');
    const seqs = async (detail: Record<string, unknown>) => ((await readSession(session.fetch, readQuery({ detail }))).entries as ProjectedTimelineEntry[]).map(entry => entry.seqStart);
    expect(await seqs({ seq: 3 })).toEqual([3]);
    expect(await seqs({ seq: 5, to_seq: 6 })).toEqual([5, 6]);
    expect(await seqs({ turn: 't2' })).toEqual([8, 9, 10, 11, 12, 13, 14]);
    expect(await seqs({ tool: 'Bash' })).toEqual([5, 6, 12, 13]);
    expect(await seqs({ tool: 'call-10' })).toEqual([10]);
    const missing = await readSession(session.fetch, readQuery({ detail: { tool: 'Nothing' } }));
    expect(missing).toMatchObject({ entries: [], note: 'No step of the recent pages matches.' });
  });

  it('serves within the read budget, from the oldest, and continues from there on the next read', async () => {
    const session = new FakeSession(), cursors = new ReadCursors();
    session.agent('start');
    await readSession(session.fetch, {}, cursors, 'reader');
    for (let index = 0; index < 10; index++) session.agent(`${index} ${'long words '.repeat(800)}`);
    const first = await readSession(session.fetch, {}, cursors, 'reader');
    expect(first.more).toBe(true);
    expect(JSON.stringify(first.lines).length).toBeLessThanOrEqual(READ_BUDGET);
    const second = await readSession(session.fetch, {}, cursors, 'reader');
    const served = [...words(first), ...words(second)].map(text => Number(String(text).split(' ')[0]));
    expect(served).toEqual(Array.from({ length: 10 }, (_, index) => index));
  });

  it('refuses a time that is none and a detail that names nothing', () => {
    expect(() => readQuery({ since: 'yesterday-ish' })).toThrow(/ISO time/);
    expect(() => readQuery({ detail: {} })).toThrow(/seq, a turn or a tool/);
  });
});
