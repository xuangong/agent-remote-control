import type { ProjectedTimelineEntry } from '@orchardworks/agent-remote-protocol';
import { describe, expect, it } from 'vitest';

import { timelineEntryKey } from './timeline-entry-key.js';
import { absorbWindow } from './window-absorption.js';

const row = (seq: number, text: string, extra: Partial<ProjectedTimelineEntry> = {}): ProjectedTimelineEntry => ({
  providerId: 'claude', item: { type: 'assistant_message', messageId: `m${seq}`, text }, timestamp: '2026-11-18T00:00:00.000Z',
  seqStart: seq, seqEnd: seq, sourceSeqRanges: [{ startSeq: seq, endSeq: seq }], collapsed: [], resources: [], ...extra,
});

describe('a row read without item keys (smart reading off)', () => {
  it('is identified by provider, position and native identity, not by the epoch it was read in', () => {
    expect(timelineEntryKey(row(7, 'hello'))).toBe('claude:7:m7');
  });

  it('keeps its key and its object when a replacement epoch brings the same rows, so a reader keeps their line', () => {
    const held = [row(1, 'a'), row(2, 'b'), row(3, 'c')];
    const window = [row(1, 'a'), row(2, 'b'), row(3, 'c'), row(4, 'd')];
    const absorbed = absorbWindow(held, window);
    expect(absorbed.map(timelineEntryKey)).toEqual(['claude:1:m1', 'claude:2:m2', 'claude:3:m3', 'claude:4:m4']);
    expect(absorbed.slice(0, 3)).toEqual(held);
    absorbed.slice(0, 3).forEach((kept, index) => expect(kept).toBe(held[index]));
  });

  it('takes the new content when the same position and identity now hold other text', () => {
    const held = [row(1, 'before')];
    const [taken] = absorbWindow(held, [row(1, 'after')]);
    expect(taken?.item).toMatchObject({ text: 'after' });
  });
});

describe('a long reply rebuilt from history', () => {
  const reply = (seq: number, turnId = 'turn') => row(seq, '', { providerId: 'codex', turnId,
    item: { type: 'assistant_message', messageId: 'long', text: Array.from({ length: 150 }, (_, i) => i + 1).join('\n') } });

  it('keeps the reading key while adopting the replacement sequences, including a second replacement', () => {
    const live = { ...reply(7), seqEnd: 306, sourceSeqRanges: [{ startSeq: 7, endSeq: 306 }] };
    const original = timelineEntryKey(live);
    const replacement = absorbWindow([live], [reply(4)]);
    expect(replacement.map(timelineEntryKey)).toEqual([original]);
    expect(JSON.parse(JSON.stringify(replacement))).toEqual([reply(4)]);
    expect(absorbWindow(replacement, [reply(3)]).map(timelineEntryKey)).toEqual([original]);
  });

  it('does not conflate split messages, reused ids or an explicit key with a retained reading key', () => {
    const moved = absorbWindow([reply(7)], [reply(4)]);
    for (const offered of [[reply(2), reply(3)], [reply(4, 'other')], [reply(3), row(5, 'explicit', { itemKey: timelineEntryKey(reply(7)) })]]) {
      expect(absorbWindow(moved, offered).map(timelineEntryKey)).toEqual(offered.map(timelineEntryKey));
    }
    expect(absorbWindow([reply(2), reply(3)], [reply(4)]).map(timelineEntryKey)).toEqual([timelineEntryKey(reply(4))]);
  });
});
