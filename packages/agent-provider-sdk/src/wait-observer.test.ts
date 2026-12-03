import { afterEach, describe, expect, it } from 'vitest';
import { installWaitObserver, observeWait } from './wait-observer.js';

afterEach(() => installWaitObserver(undefined));

describe('wait observation', () => {
  it('returns the wait itself when no observer is installed', () => {
    const wait = Promise.resolve(1);
    expect(observeWait('release', wait)).toBe(wait);
  });
  it('hands the observer the label and options, and settles as the observed wait settles', async () => {
    const seen: unknown[] = [];
    installWaitObserver((label, wait, options) => { seen.push([label, options]); return wait; });
    await expect(observeWait('process_exit', Promise.resolve('x'), { ref: 'ab12', deadlineMs: 5 })).resolves.toBe('x');
    await expect(observeWait('resume', Promise.reject(new Error('refused')))).rejects.toThrow('refused');
    expect(seen).toEqual([['process_exit', { ref: 'ab12', deadlineMs: 5 }], ['resume', {}]]);
  });
  it('keeps the wait unchanged when the observer throws', async () => {
    installWaitObserver(() => { throw new Error('observer broke'); });
    await expect(observeWait('release', Promise.resolve(3))).resolves.toBe(3);
  });
});
