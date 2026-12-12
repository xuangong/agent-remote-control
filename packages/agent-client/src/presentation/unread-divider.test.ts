import { expect, it } from 'vitest';
import type { ProjectedTimelineEntry } from '@orchardworks/agent-remote-protocol';
import { foldTurns, withRemarksShown } from './turns.js';
import { firstUnreadEntry, type UnreadWindow } from './unread-divider.js';

/** A conversation as rows: `you:` the owner's message, `bot:` an assistant message, `tool:` a command; each at its minute. */
type Row = `${'you' | 'bot' | 'tool'}@${number}`;
const minute = (at: number) => Date.parse('2026-12-12T10:00:00.000Z') + at * 60_000;
function entries(rows: readonly Row[]): ProjectedTimelineEntry[] {
  return rows.map((row, index) => {
    const [who, at] = row.split('@') as ['you' | 'bot' | 'tool', string];
    const item = who === 'you' ? { type: 'user_message', text: `ask ${index}` } : who === 'bot' ? { type: 'assistant_message', text: `say ${index}` }
      : { type: 'tool_call', callId: `c${index}`, name: 'Bash', status: 'completed', detail: { type: 'shell', command: 'ls' }, error: null };
    return { providerId: 'codex', itemKey: `r${index}`, item, timestamp: new Date(minute(Number(at))).toISOString(), seqStart: index + 1, seqEnd: index + 1,
      sourceSeqRanges: [], collapsed: [], resources: [] } as unknown as ProjectedTimelineEntry;
  });
}
const window = (after: number, until: number): UnreadWindow => ({ after: minute(after), until: minute(until) });

// [case, rows, read position and latest at opening (minutes), the row the divider stands before]
const vectors: Array<[string, Row[], UnreadWindow | undefined, string | undefined]> = [
  ['everything read: no divider', ['you@1', 'bot@2', 'you@3', 'bot@4'], window(4, 4), undefined],
  ['two replies after the read position: before the first', ['you@1', 'bot@2', 'bot@3', 'bot@4'], window(2, 4), 'r2'],
  ['a whole turn unread: before its first reply', ['you@1', 'bot@2', 'you@3', 'bot@4', 'bot@5'], window(2, 5), 'r3'],
  ['your own message read every reply before it, from any device', ['you@1', 'bot@2', 'you@3', 'bot@4'], window(1, 4), 'r3'],
  ['your own message after the last reply: nothing unread', ['you@1', 'bot@2', 'you@3'], window(1, 3), undefined],
  ['a re-dated reply before your latest message stays read', ['you@1', 'bot@9', 'you@3', 'tool@4'], window(2, 9), undefined],
  ['work is not a message: the divider stands before the words', ['you@1', 'bot@2', 'you@3', 'tool@4', 'bot@5'], window(2, 5), 'r4'],
  ['a reply that arrived after opening starts no divider', ['you@1', 'bot@2', 'bot@6'], window(2, 4), undefined],
  ['a reply after opening leaves the divider where it was', ['you@1', 'bot@3', 'bot@6'], window(2, 4), 'r1'],
  ['no read position kept: no divider', ['you@1', 'bot@2'], undefined, undefined],
  ['a window without your message: the first reply after the position', ['bot@1', 'bot@2', 'bot@3'], window(1, 3), 'r1'],
];

it.each(vectors)('the "New messages" divider: %s', (_case, rows, unread, expected) => {
  const turns = foldTurns(entries(rows), null, 'idle').map(withRemarksShown);
  expect(firstUnreadEntry(turns, unread)?.itemKey).toBe(expected);
});
