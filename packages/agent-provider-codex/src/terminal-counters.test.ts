import { expect, it } from 'vitest';
import { adjacentCounters, terminalCounters } from './terminal-counters.js';

const log = (rows: object[]) => rows.map(row => JSON.stringify(row)).join('\n') + '\n';
const header = { type: 'session_meta', payload: { id: 's' } };
const event = (type: string, fields: object) => ({ type: 'event_msg', payload: { type, ...fields } });
const turn = (turn_id: string, input_tokens: number, output_tokens: number) => [
  event('task_started', { turn_id }),
  event('token_count', { info: { total_token_usage: { input_tokens, cached_input_tokens: 100, cache_write_input_tokens: 200,
    output_tokens, total_tokens: input_tokens + output_tokens } } }),
  event('task_complete', { turn_id }),
];
const first = turn('a', 1200, 34), next = turn('b', 1700, 101);
it('reads complete session totals without counting cached or reasoning tokens twice', () => {
  expect(terminalCounters(log([header, ...first, ...next]), 's')).toEqual([
    { id: 'a', tokens: 1234, parts: { input: 900, cachedInput: 100, cacheCreation: 200, output: 34 } },
    { id: 'b', tokens: 1801, parts: { input: 1400, cachedInput: 100, cacheCreation: 200, output: 101 } },
  ]);
});
it('refuses partial, foreign, duplicated, rewritten or regressing history', () => {
  for (const rows of [[header, ...first, ...first], [header, ...first, ...next.slice(0, 2)], [header, ...first, ...turn('b', 500, 10)],
    [header, first[0]!, first[2]!], [header, ...first, { type: 'compacted' }], [header, ...first, ...next.slice(1)]])
    expect(terminalCounters(log(rows), 's')).toBeUndefined();
  expect(terminalCounters(log([header, ...first]), 'other')).toBeUndefined();
  expect(terminalCounters(log([header, ...first]).trim(), 's')).toBeUndefined();
});

it('requires adjacent terminal evidence for the first live turn after reconnect', () => {
  const pair = (rows: object[], truncated = true) => adjacentCounters(JSON.stringify(header), log(rows), 's', 'b', truncated);
  expect(pair([{ type: 'compacted' }, ...first, ...next, event('task_started', { turn_id: 'c' })])?.map(t => t.tokens)).toEqual([1234, 1801]);
  expect(pair(next)).toBeUndefined();
  expect(pair(next, false)?.map(t => t.tokens)).toEqual([1801]);
  expect(pair([...first, { type: 'compacted' }, ...next])).toBeUndefined();
  expect(pair([...first, ...next, ...next])).toBeUndefined();
  expect(pair([...first, ...next, event('thread_rolled_back', {})])).toBeUndefined();
});
