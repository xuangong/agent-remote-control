import { expect, it } from 'vitest';
import { shownReplyAt } from './shared-feeds.js';

const entry = (type: 'user_message' | 'assistant_message' | 'reasoning', text: string, timestamp: string) => ({ timestamp, item: { type, text } as never });

// [case, the conversation's rows, the read position it reaches]
const reaches: Array<[string, ReturnType<typeof entry>[], number | undefined]> = [
  ['its latest reply, at the millisecond the Host dates it', [entry('user_message', 'Ping', '2026-12-12T22:34:25.000Z'), entry('assistant_message', 'PONG', '2026-12-12T22:34:27.921Z')], Date.parse('2026-12-12T22:34:27.921Z')],
  ['the reply before the owner\'s own later message', [entry('assistant_message', 'PONG', '2026-12-12T22:34:27.921Z'), entry('user_message', 'Again', '2026-12-12T22:35:00.000Z')], Date.parse('2026-12-12T22:34:27.921Z')],
  ['a reply with words, past an empty one and thinking', [entry('assistant_message', 'Done.', '2026-12-12T22:30:00.000Z'), entry('assistant_message', '  ', '2026-12-12T22:31:00.000Z'), entry('reasoning', 'hm', '2026-12-12T22:32:00.000Z')], Date.parse('2026-12-12T22:30:00.000Z')],
  ['nothing, with no reply on screen', [entry('user_message', 'Hello', '2026-12-12T22:30:00.000Z')], undefined],
  ['nothing, with an undated reply', [entry('assistant_message', 'Hi', 'now')], undefined],
];
it.each(reaches)('a conversation on screen is read up to %s', (_case, entries, at) => {
  expect(shownReplyAt(entries)).toBe(at);
});
