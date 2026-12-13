import { expect, it } from 'vitest';
import { arrivedSince } from './arrived-since.js';

const entries = (...seqs: number[]) => seqs.map(seqStart => ({ seqStart }));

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
