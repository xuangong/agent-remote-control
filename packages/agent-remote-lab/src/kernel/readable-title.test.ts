import { expect, it } from 'vitest';
import { readableTitle } from './readable-title.js';

it('drops a title that is a framed input and keeps what a person or an agent named', () => {
  expect(readableTitle('[Message from Reviewer · m1] ready', 'Atlas')).toBe('Atlas');
  expect(readableTitle('[Your standing instructions · v19] You are an assistant', 'Atlas')).toBe('Atlas');
  expect(readableTitle('Fix the flaky tests', 'Atlas')).toBe('Fix the flaky tests');
  expect(readableTitle(undefined, 'Atlas')).toBe('Atlas');
  expect(readableTitle('')).toBe('');
});
