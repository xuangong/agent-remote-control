import { expect, it } from 'vitest';
import { arrivedSince } from './arrived-since.js';

const entries = (...seqs: number[]) => seqs.map(seqStart => ({ seqStart, item: { type: 'assistant_message' } }));
const own = (seqStart: number) => ({ seqStart, item: { type: 'user_message' } });

it('counts the entries after the latest one the reader saw', () => {
  expect(arrivedSince(entries(10, 11, 12, 13), 11)).toBe(2);
});

it('does not count an older page loaded above the reader', () => {
  // The reader left at 30; a page of 24 older entries arrived at the top and nothing new below.
  const older = Array.from({ length: 24 }, (_, index) => index + 1);
  expect(arrivedSince(entries(...older, 25, 30), 30)).toBe(0);
  expect(arrivedSince(entries(...older, 25, 30, 31), 30)).toBe(1);
});

it('counts nothing while the latest seen entry is unknown', () => {
  expect(arrivedSince(entries(1, 2, 3), undefined)).toBe(0);
});

it('never counts the person\'s own messages', () => {
  // The reader saw 11; the person sent 12 from here or another device, and the reply 13 arrived.
  expect(arrivedSince([...entries(10, 11), own(12)], 11)).toBe(0);
  expect(arrivedSince([...entries(10, 11), own(12), ...entries(13)], 11)).toBe(1);
});
