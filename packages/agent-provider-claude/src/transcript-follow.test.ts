import { describe, expect, it } from 'vitest';
import type { ProviderObservation } from '@orchardworks/agent-provider-sdk';
import { vi } from 'vitest';
import { ClaudeAgentProvider } from './provider.js';
import { followClaudeTranscript, FOLLOW_FINGERPRINT_BYTES, FOLLOW_RECENT_NODES } from './transcript-follow.js';
import { growingFile, rereadTranscript, SESSION, TranscriptBuilder, withoutTime } from './test-utils/transcript-lines.js';

/** Follows a file while it grows by `sizes`-byte steps (cycled), calling the follow until it has nothing more at each step. */
async function followGrowing(text: string, sizes: number[], maxBytes?: number) {
  const bytes = Buffer.from(text);
  const grown = growingFile();
  const observations: ProviderObservation[] = [];
  let cursor = (await followClaudeTranscript(grown.file, SESSION)).cursor;
  let resets = 0, calls = 1;
  for (let end = 0, step = 0; end < bytes.length;) {
    end = Math.min(bytes.length, end + sizes[step++ % sizes.length]!);
    grown.set(bytes.subarray(0, end));
    for (;;) {
      const result = await followClaudeTranscript(grown.file, SESSION, { cursor, ...(maxBytes ? { maxBytes } : {}) });
      calls++; cursor = result.cursor; observations.push(...result.observations);
      if (result.reset) resets++;
      if (!result.more) break;
    }
  }
  return { observations, resets, calls, cursor, reads: grown.reads, grown };
}

function conversation(): TranscriptBuilder {
  const builder = new TranscriptBuilder();
  builder.noise();
  for (let n = 1; n <= 6; n++) builder.turn(n);
  builder.parallelTools(7);
  builder.turn(8);
  return builder;
}

describe('followClaudeTranscript equals the reread of the resumed session', () => {
  it('for a transcript written in chunks of any size, with parallel tools whose results come in reverse order', async () => {
    const text = conversation().text();
    const expected = withoutTime(await rereadTranscript(text));
    expect(expected.length).toBeGreaterThan(40);
    for (const sizes of [[1_000_000], [4096], [997, 131, 5003], [211], [37, 4000, 3]]) {
      const followed = await followGrowing(text, sizes);
      expect(followed.resets, `resets for ${sizes}`).toBe(0);
      expect(withoutTime(followed.observations), `sizes ${sizes}`).toEqual(expected);
    }
  });

  it('with a size bound smaller than the transcript, calling again while more is left', async () => {
    const text = conversation().text();
    const followed = await followGrowing(text, [1_000_000], 700);
    expect(followed.calls).toBeGreaterThan(10);
    expect(withoutTime(followed.observations)).toEqual(withoutTime(await rereadTranscript(text)));
  });

  it('with a tool result written in a later call than its tool use', async () => {
    const builder = new TranscriptBuilder();
    builder.prompt('List the files');
    const use = builder.assistant('msg-1', [{ type: 'tool_use', id: 'tool-1', name: 'Bash', input: { command: 'ls' } }]);
    const before = builder.text().length;
    builder.tip = use;
    builder.result('tool-1', 'a.txt');
    builder.assistant('msg-2', [{ type: 'text', text: 'There is one file.' }]);
    const text = builder.text();
    const followed = await followGrowing(text, [before, text.length]);
    const result = followed.observations.find(observation => observation.itemIdentity?.key === 'tool:tool-1' && observation.event.type === 'timeline' && observation.event.item.type === 'tool_call' && observation.event.item.status === 'completed');
    expect(result && result.event.type === 'timeline' && result.event.item.type === 'tool_call' && result.event.item.name).toBe('Bash');
    expect(withoutTime(followed.observations)).toEqual(withoutTime(await rereadTranscript(text)));
  });

  it('with input folded into a running turn, after the row it followed', async () => {
    const builder = new TranscriptBuilder();
    builder.prompt('Start the work');
    builder.assistant('msg-1', [{ type: 'tool_use', id: 'tool-1', name: 'Bash', input: { command: 'sleep 1' } }]);
    builder.result('tool-1', 'done');
    builder.attachment({ type: 'queued_command', prompt: 'Also check the logs', commandMode: 'prompt', source_uuid: '99999999-9999-4999-8999-999999999999' });
    builder.assistant('msg-2', [{ type: 'text', text: 'Checking the logs too.' }]);
    const text = builder.text();
    const expected = withoutTime(await rereadTranscript(text));
    expect(expected.some(observation => observation.itemIdentity?.key === 'user:99999999-9999-4999-8999-999999999999')).toBe(true);
    for (const sizes of [[1_000_000], [300], [97]]) expect(withoutTime((await followGrowing(text, sizes)).observations), `sizes ${sizes}`).toEqual(expected);
  });

  it('with several messages of one id whose blocks are separate rows, counting blocks across calls', async () => {
    const builder = new TranscriptBuilder();
    builder.prompt('Explain');
    for (let block = 0; block < 4; block++) builder.assistant('msg-long', [{ type: block % 2 ? 'text' : 'thinking', ...(block % 2 ? { text: `Part ${block}` } : { thinking: `Idea ${block}` }) }]);
    builder.assistant('msg-next', [{ type: 'text', text: 'Last.' }]);
    const text = builder.text();
    const followed = await followGrowing(text, [250]);
    expect(withoutTime(followed.observations)).toEqual(withoutTime(await rereadTranscript(text)));
    expect(followed.observations.some(observation => observation.itemIdentity?.key === 'assistant:msg-long:3')).toBe(true);
  });

  it('with only the turns written after a cursor made at the end of a running turn', async () => {
    const builder = new TranscriptBuilder();
    builder.prompt('Before the follow started');
    builder.assistant('msg-0', [{ type: 'tool_use', id: 'tool-0', name: 'Bash', input: { command: 'ls' } }]);
    const sofar = Buffer.from(builder.text());
    builder.result('tool-0', 'files');
    builder.assistant('msg-0b', [{ type: 'text', text: 'Finished the first turn.' }]);
    builder.turn(1);
    builder.turn(2);
    const all = Buffer.from(builder.text());
    const grown = growingFile(sofar);
    let { cursor } = await followClaudeTranscript(grown.file, SESSION);
    grown.set(all);
    const observations: ProviderObservation[] = [];
    for (let more = true; more;) { const result = await followClaudeTranscript(grown.file, SESSION, { cursor }); cursor = result.cursor; observations.push(...result.observations); more = result.more === true; }
    const expected = await rereadTranscript(all.toString('utf8'));
    const first = expected.findIndex(observation => observation.itemIdentity?.key === `user:${builder.lines.map(line => JSON.parse(line)).find(row => row.message?.content === 'Question 1').uuid}`);
    expect(first).toBeGreaterThan(0);
    expect(withoutTime(observations)).toEqual(withoutTime(expected.slice(first)));
  });

  it('from the beginning of a session created after the follow began, without a cursor', async () => {
    const text = conversation().text();
    const grown = growingFile(Buffer.from(text));
    const observations: ProviderObservation[] = [];
    let cursor: string | undefined;
    for (let more = true; more;) {
      const result: Awaited<ReturnType<typeof followClaudeTranscript>> = await followClaudeTranscript(grown.file, SESSION, { ...(cursor ? { cursor } : { fromStart: true as const }), maxBytes: 5000 });
      cursor = result.cursor; observations.push(...result.observations); more = result.more === true;
    }
    expect(withoutTime(observations)).toEqual(withoutTime(await rereadTranscript(text)));
  });
});

describe('followClaudeTranscript reads only what was written after its cursor', () => {
  it('starts at the end of a transcript by looking at its size alone, and gives nothing', async () => {
    const grown = growingFile(Buffer.from(conversation().text()));
    const result = await followClaudeTranscript(grown.file, SESSION);
    expect(result).toMatchObject({ observations: [] });
    expect(grown.reads).toEqual([]);
  });

  it('never reads a byte before its cursor but the fingerprint of the bytes just before it, and reads the new bytes once', async () => {
    const text = conversation().text();
    const bytes = Buffer.from(text);
    const third = Math.floor(bytes.length / 3);
    const start = bytes.indexOf(10, third) + 1;
    const grown = growingFile(bytes.subarray(0, start));
    let { cursor } = await followClaudeTranscript(grown.file, SESSION);
    let offset = start;
    grown.reads.length = 0;
    for (const end of [start + 2_000, start + 5_000, bytes.length]) {
      grown.set(bytes.subarray(0, end));
      const result = await followClaudeTranscript(grown.file, SESSION, { cursor });
      expect(result.reset).toBeUndefined();
      cursor = result.cursor;
      for (const read of grown.reads) expect(read.offset).toBeGreaterThanOrEqual(offset - FOLLOW_FINGERPRINT_BYTES);
      const total = grown.reads.reduce((sum, read) => sum + read.got, 0);
      // The new bytes, the fingerprint, and at most the one unfinished line at the end that the next call reads again.
      expect(total).toBeGreaterThanOrEqual(end - offset);
      expect(total).toBeLessThanOrEqual(end - offset + FOLLOW_FINGERPRINT_BYTES + 1_000);
      offset = Number(JSON.parse(Buffer.from(cursor, 'base64url').toString()).o);
      grown.reads.length = 0;
    }
  });

  it('waits for the newline of an unfinished last line', async () => {
    const builder = new TranscriptBuilder();
    builder.prompt('Hello');
    const text = builder.text();
    const grown = growingFile(Buffer.alloc(0));
    const first = await followClaudeTranscript(grown.file, SESSION);
    grown.append(text.slice(0, text.length - 10));
    const waiting = await followClaudeTranscript(grown.file, SESSION, { cursor: first.cursor });
    expect(waiting).toMatchObject({ observations: [], cursor: first.cursor });
    expect(waiting.more).toBeUndefined();
    grown.append(text.slice(text.length - 10));
    expect((await followClaudeTranscript(grown.file, SESSION, { cursor: first.cursor })).observations).toHaveLength(1);
  });

  it('carries a cursor of bounded size however long the transcript is', async () => {
    const builder = new TranscriptBuilder();
    for (let n = 1; n <= 60; n++) builder.turn(n);
    const followed = await followGrowing(builder.text(), [1_000_000]);
    const state = JSON.parse(Buffer.from(followed.cursor, 'base64url').toString());
    expect(state.n.length).toBeLessThanOrEqual(FOLLOW_RECENT_NODES);
    expect(followed.cursor.length).toBeLessThan(25_000);
  });
});

describe('followClaudeTranscript answers reset when an append cannot be followed', () => {
  const base = () => { const builder = new TranscriptBuilder(); builder.turn(1); builder.turn(2); return builder; };
  const followedTo = async (builder: TranscriptBuilder) => {
    const grown = growingFile(Buffer.alloc(0));
    let { cursor } = await followClaudeTranscript(grown.file, SESSION);
    grown.set(Buffer.from(builder.text()));
    const result = await followClaudeTranscript(grown.file, SESSION, { cursor });
    expect(result.reset).toBeUndefined();
    cursor = result.cursor;
    return { grown, cursor };
  };
  const expectReset = (result: Awaited<ReturnType<typeof followClaudeTranscript>>, size: number) => {
    expect(result).toMatchObject({ reset: true, observations: [] });
    expect(JSON.parse(Buffer.from(result.cursor, 'base64url').toString()).o).toBe(size);
  };

  it('on a truncated transcript', async () => {
    const { grown, cursor } = await followedTo(base());
    grown.set(Buffer.from(base().text().slice(0, 500)));
    expectReset(await followClaudeTranscript(grown.file, SESSION, { cursor }), grown.size);
  });

  it('on a transcript rewritten before the cursor', async () => {
    const builder = base();
    const { grown, cursor } = await followedTo(builder);
    const rewritten = Buffer.from(builder.text().replace(/Done 2/g, 'Done X'));
    const length = rewritten.length;
    builder.turn(3);
    grown.set(Buffer.concat([rewritten, Buffer.from(builder.lines.slice(-5).map(line => `${line}\n`).join(''))]));
    expect(length).toBe(Buffer.from(base().text()).length);
    expectReset(await followClaudeTranscript(grown.file, SESSION, { cursor }), grown.size);
  });

  it('on a branch switch: a row hanging from an earlier row of the conversation', async () => {
    const builder = base();
    const { grown, cursor } = await followedTo(builder);
    const earlier = JSON.parse(builder.lines[1]!).uuid as string;
    builder.tip = earlier;
    builder.prompt('Go another way');
    builder.assistant('msg-alt', [{ type: 'text', text: 'Another way.' }]);
    grown.set(Buffer.from(builder.text()));
    expectReset(await followClaudeTranscript(grown.file, SESSION, { cursor }), grown.size);
  });

  it('on a compaction boundary', async () => {
    const builder = base();
    const { grown, cursor } = await followedTo(builder);
    builder.raw({ type: 'system', subtype: 'compact_boundary', parentUuid: null, content: 'Conversation compacted', compactMetadata: { trigger: 'auto', preTokens: 10 } });
    grown.set(Buffer.from(builder.text()));
    expectReset(await followClaudeTranscript(grown.file, SESSION, { cursor }), grown.size);
  });

  it('on a cursor it did not make, and then follows on from the end', async () => {
    const grown = growingFile(Buffer.from(base().text()));
    const result = await followClaudeTranscript(grown.file, SESSION, { cursor: 'not-a-cursor' });
    expectReset(result, grown.size);
    const builder = base();
    builder.turn(3);
    grown.set(Buffer.from(builder.text()));
    const after = await followClaudeTranscript(grown.file, SESSION, { cursor: result.cursor });
    expect(after.reset).toBeUndefined();
  });
});

describe('Claude followNativeTimeline', () => {
  const providerOver = (file: ReturnType<typeof growingFile> | undefined) => {
    const query = vi.fn(() => { throw new Error('No Claude Code process may start to follow a transcript.'); });
    const info = vi.fn(async () => { throw new Error('No catalog process may run to follow a transcript.'); });
    return { provider: new ClaudeAgentProvider({ catalog: { list: async () => [], info, messages: async () => [], transcript: async () => file?.file }, query: query as never }), query, info };
  };

  it('follows the transcript file in place: no agent process and no catalog process, and the file is closed after each call', async () => {
    const builder = new TranscriptBuilder();
    builder.turn(1);
    const grown = growingFile(Buffer.from(builder.text()));
    const close = vi.spyOn(grown.file, 'close');
    const { provider, query, info } = providerOver(grown);
    const start = await provider.followNativeTimeline(SESSION);
    expect(start.observations).toEqual([]);
    builder.turn(2);
    grown.set(Buffer.from(builder.text()));
    const next = await provider.followNativeTimeline(SESSION, { cursor: start.cursor });
    expect(next.observations.length).toBeGreaterThan(0);
    expect(query).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(2);
  });

  it('refuses a session identity that is not one and a session without a transcript', async () => {
    await expect(providerOver(growingFile()).provider.followNativeTimeline('not-a-session')).rejects.toThrow(/identity/);
    await expect(providerOver(undefined).provider.followNativeTimeline(SESSION)).rejects.toThrow(/unavailable/);
  });
});
