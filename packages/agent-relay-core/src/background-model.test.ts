import { describe, expect, it } from 'vitest';
import { backgroundOptions, referenceCostUsd, resolveBackgroundModel } from './background-model.js';

// The model policy of unattended work (component background-model): precedence, validation against the provider's list, and the reference cost of each option.
const list = ['claude-opus-4-1', 'claude-haiku-4-5', 'claude-sonnet-4-5', 'mystery-model'];

describe('the precedence of the background model', () => {
  it('takes the routine\'s own model before the bot\'s, the bot\'s before the account\'s, and the account\'s before the automatic choice', () => {
    expect(resolveBackgroundModel({ models: list, routine: 'claude-sonnet-4-5', bot: 'claude-opus-4-1', account: 'claude-haiku-4-5' })).toEqual({ model: 'claude-sonnet-4-5', source: 'routine' });
    expect(resolveBackgroundModel({ models: list, bot: 'claude-opus-4-1', account: 'claude-haiku-4-5' })).toEqual({ model: 'claude-opus-4-1', source: 'bot' });
    expect(resolveBackgroundModel({ models: list, account: 'claude-sonnet-4-5' })).toEqual({ model: 'claude-sonnet-4-5', source: 'account' });
    expect(resolveBackgroundModel({ models: list })).toEqual({ model: 'claude-haiku-4-5', source: 'automatic' });
  });

  it('chooses the automatic model by the price of a reference run, from any provider\'s list, never an unpriced one', () => {
    expect(resolveBackgroundModel({ models: ['gpt-5', 'gpt-5-mini', 'gpt-5-codex'] })).toEqual({ model: 'gpt-5-mini', source: 'automatic' });
    expect(resolveBackgroundModel({ models: ['mystery-model', 'gpt-5'] })).toEqual({ model: 'gpt-5', source: 'automatic' });
    expect(resolveBackgroundModel({ models: ['mystery-model'], prices: { prices: { 'mystery-model': { input: 0.1, cacheWrite: 0.1, cacheRead: 0.01, output: 0.2 } } } })).toEqual({ model: 'mystery-model', source: 'automatic' });
  });
});

describe('the fallback when nothing is priced', () => {
  it('uses the bot\'s own model (no model named) and says fallback and why', () => {
    expect(resolveBackgroundModel({ models: ['mystery-model', 'other-model'] })).toEqual({ source: 'fallback', flags: ['no priced model'] });
    expect(resolveBackgroundModel({ models: undefined })).toEqual({ source: 'fallback', flags: ['no model list'] });
    expect(resolveBackgroundModel({ models: [] })).toEqual({ source: 'fallback', flags: ['no model list'] });
  });
});

describe('a choice the provider no longer lists', () => {
  it('falls to the next rule and is flagged, never a failure', () => {
    expect(resolveBackgroundModel({ models: list, bot: 'gone-model', account: 'claude-sonnet-4-5' })).toEqual({ model: 'claude-sonnet-4-5', source: 'account', flags: ['bot model not listed'] });
    expect(resolveBackgroundModel({ models: list, account: 'gone-model' })).toEqual({ model: 'claude-haiku-4-5', source: 'automatic', flags: ['account model not listed'] });
    expect(resolveBackgroundModel({ models: list, routine: 'gone-a', bot: 'gone-b', account: 'gone-c' })).toEqual({ model: 'gone-a', source: 'routine' });
    expect(resolveBackgroundModel({ models: ['mystery-model'], account: 'gone-model' })).toEqual({ source: 'fallback', flags: ['account model not listed', 'no priced model'] });
  });

  it('cannot judge a choice while the provider\'s list is unknown, and uses it as given', () => {
    expect(resolveBackgroundModel({ models: undefined, bot: 'any-model' })).toEqual({ model: 'any-model', source: 'bot' });
  });
});

describe('the reference cost of the options', () => {
  it('prices a reference run of 20,000 input and 1,000 output tokens, and shows none for a model without a row', () => {
    expect(referenceCostUsd('claude-haiku-4-5')).toBeCloseTo(20_000 * 1 / 1e6 + 1_000 * 5 / 1e6, 9);
    expect(referenceCostUsd('mystery-model')).toBeUndefined();
    expect(backgroundOptions(['claude-haiku-4-5', 'mystery-model'])).toEqual([{ value: 'claude-haiku-4-5', usd: 0.025 }, { value: 'mystery-model' }]);
  });
});
