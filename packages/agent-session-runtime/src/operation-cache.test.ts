import { AgentRuntimeError } from '@orchardworks/agent-provider-sdk';
import { describe, expect, it, vi } from 'vitest';

import { createOperationCache, OperationCacheError, type OperationDescriptor } from './operation-cache.js';

const operationId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
function descriptor(id = operationId, parameters: unknown = { text: 'hello' }): OperationDescriptor {
  return { operationId: id, scope: 'relay.example|host-one|installation-one', kind: 'send_message', target: 'codex:thread-one', parameters };
}

describe('operation cache', () => {
  it('executes concurrent duplicates once and returns the retained result', async () => {
    const cache = createOperationCache();
    let executions = 0;
    const dispatch = async () => {
      executions += 1;
      await new Promise((resolve) => setTimeout(resolve, 10));
      return { accepted: true };
    };
    await expect(Promise.all([
      cache.execute(descriptor(), { dispatch }),
      cache.execute(descriptor(), { dispatch }),
    ])).resolves.toEqual([{ accepted: true }, { accepted: true }]);
    expect(executions).toBe(1);
    await cache.close();
  });

  it('rejects the same identity when its canonical intent changes', async () => {
    const cache = createOperationCache();
    await cache.execute(descriptor(), { dispatch: async () => ({ accepted: true }) });
    await expect(cache.execute(descriptor(operationId, { text: 'different' }), {
      dispatch: async () => ({ accepted: false }),
    })).rejects.toMatchObject({ code: 'operation_conflict' });
    await cache.close();
  });

  it('checks a completed duplicate before running fresh-request validation', async () => {
    const cache = createOperationCache();
    await cache.execute(descriptor(), { validate: () => undefined, dispatch: async () => ({ accepted: true }) });
    await expect(cache.execute(descriptor(), {
      validate: () => { throw new Error('The approval is no longer pending.'); },
      dispatch: async () => ({ accepted: false }),
    })).resolves.toEqual({ accepted: true });
    await cache.close();
  });

  it('expires a synchronous validation rejection and admits fresh work', async () => {
    let now = 1_000;
    const cache = createOperationCache({ maxEntries: 1, ttlMs: 10, now: () => now, cleanupIntervalMs: 10_000 });
    await expect(cache.execute(descriptor(), {
      validate: () => { throw Object.assign(new Error('The interaction is stale.'), { code: 'stale_interaction' }); },
      dispatch: async () => ({ accepted: false }),
    })).rejects.toMatchObject({ code: 'stale_interaction' });

    now += 11;
    await expect(cache.execute(descriptor('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'), {
      dispatch: async () => ({ accepted: true }),
    })).resolves.toEqual({ accepted: true });
    await cache.close();
  });

  it('retains unknown outcomes without dispatching a duplicate', async () => {
    const cache = createOperationCache();
    let executions = 0;
    const dispatch = async () => { executions += 1; throw new Error('reply lost'); };
    await expect(cache.execute(descriptor(), { dispatch })).rejects.toMatchObject({ code: 'operation_outcome_unknown' });
    await expect(cache.execute(descriptor(), { dispatch })).rejects.toMatchObject({ code: 'operation_outcome_unknown' });
    expect(executions).toBe(1);
    await cache.close();
  });

  it('pins in-flight records while expiring settled records automatically', async () => {
    let now = 1_000;
    const cache = createOperationCache({ ttlMs: 100, now: () => now, cleanupIntervalMs: 10_000 });
    let release!: () => void;
    const blocked = cache.execute(descriptor(), { dispatch: () => new Promise<{ accepted: true }>((resolve) => { release = () => resolve({ accepted: true }); }) });
    await Promise.resolve();
    now += 101;
    const duplicate = cache.execute(descriptor(), { dispatch: async () => ({ accepted: false }) });
    release();
    await expect(Promise.all([blocked, duplicate])).resolves.toEqual([{ accepted: true }, { accepted: true }]);
    now += 101;
    await expect(cache.execute(descriptor(), { dispatch: async () => ({ accepted: 'new' }) })).resolves.toEqual({ accepted: 'new' });
    await cache.close();
  });

  it('rejects new work at count or byte capacity without disturbing reads of retained results', async () => {
    const byCount = createOperationCache({ maxEntries: 1 });
    await byCount.execute(descriptor(), { dispatch: async () => ({ accepted: true }) });
    await expect(byCount.execute(descriptor('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'), {
      dispatch: async () => ({ accepted: false }),
    })).rejects.toMatchObject({ code: 'operation_capacity_exceeded' });
    await expect(byCount.execute(descriptor(), { dispatch: async () => ({ accepted: false }) })).resolves.toEqual({ accepted: true });
    await byCount.close();

    const byBytes = createOperationCache({ maxBytes: 512 });
    await expect(byBytes.execute(descriptor(), {
      maximumResultBytes: 1_024,
      dispatch: async () => ({ accepted: true }),
    })).rejects.toMatchObject({ code: 'operation_capacity_exceeded' });
    await byBytes.close();
  });

  it('clears its cleanup timer and documents Host restart as a new cache lifetime', async () => {
    vi.useFakeTimers();
    try {
      const first = createOperationCache({ cleanupIntervalMs: 50 });
      await first.execute(descriptor(), { dispatch: async () => ({ generation: 1 }) });
      await first.close();
      expect(vi.getTimerCount()).toBe(0);

      const restarted = createOperationCache({ cleanupIntervalMs: 50 });
      await expect(restarted.execute(descriptor(), { dispatch: async () => ({ generation: 2 }) }))
        .resolves.toEqual({ generation: 2 });
      await restarted.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects malformed operation identities before dispatch', async () => {
    const cache = createOperationCache();
    let dispatched = false;
    await expect(cache.execute(descriptor('request-one'), {
      dispatch: async () => { dispatched = true; return {}; },
    })).rejects.toBeInstanceOf(OperationCacheError);
    expect(dispatched).toBe(false);
    await cache.close();
  });
});


it('retains a classified file limit without replaying an uncertain mutation', async () => {
  const cache = createOperationCache();
  const dispatch = vi.fn(async () => { throw new AgentRuntimeError('native_file_limit', 'private details'); });
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(cache.execute(descriptor(), { dispatch })).rejects.toMatchObject({
        code: 'native_file_limit', message: expect.stringContaining('may have reached'),
      });
    }
    expect(dispatch).toHaveBeenCalledTimes(1);
  } finally { await cache.close(); }
});

it('classifies control revoked during validation as not dispatched, including retry', async () => {
  const cache = createOperationCache();
  let finish!: () => void;
  const validation = new Promise<void>(resolve => { finish = resolve; });
  let owner = true;
  const dispatch = vi.fn(async () => ({ accepted: true }));
  try {
    const operation = cache.execute(descriptor(), { validate: () => validation,
      beforeDispatch: () => { if (!owner) throw Object.assign(new Error('Read only'), { code: 'session_read_only' }); }, dispatch });
    owner = false; finish();
    await expect(operation).rejects.toMatchObject({ code: 'session_read_only' });
    await expect(cache.execute(descriptor(), { dispatch })).rejects.toMatchObject({ code: 'session_read_only' });
    expect(dispatch).not.toHaveBeenCalled();
  } finally { await cache.close(); }
});


it('retains only adapter-confirmed dispatch rejection as rejected', async () => {
  const { AgentOperationRejectedError } = await import('@orchardworks/agent-provider-sdk');
  const cache = createOperationCache();
  const dispatch = vi.fn(async () => { throw new AgentOperationRejectedError('native_rejected', 'Rejected without side effects.'); });
  try {
    await expect(cache.execute(descriptor(), { dispatch })).rejects.toMatchObject({ code: 'native_rejected' });
    await expect(cache.execute(descriptor(), { dispatch })).rejects.toMatchObject({ code: 'native_rejected' });
    expect(dispatch).toHaveBeenCalledTimes(1);
  } finally { await cache.close(); }
}, 10000);

it('replays explicitly public validation reasons without dispatching again', async () => {
  const cache = createOperationCache();
  const validate = vi.fn(() => { throw new OperationCacheError('operation_rejected', 'The selected prompt is a mid-turn steer.'); });
  const dispatch = vi.fn(async () => ({}));
  try {
    for (let i = 0; i < 2; i++) await expect(cache.execute(descriptor(), { validate, dispatch })).rejects.toMatchObject({ code: 'operation_rejected', message: 'The selected prompt is a mid-turn steer.' });
    expect(validate).toHaveBeenCalledOnce(); expect(dispatch).not.toHaveBeenCalled();
  } finally { await cache.close(); }
});
it.each([new Error('private native details'), new OperationCacheError('operation_rejected', 'x'.repeat(1025))])('does not retain arbitrary or oversized validation text', async error => {
  const cache = createOperationCache();
  const work = { validate: () => { throw error; }, dispatch: async () => ({}) };
  try {
    await expect(cache.execute(descriptor(), work)).rejects.toThrow(error.message);
    await expect(cache.execute(descriptor(), work)).rejects.toThrow('The operation was rejected before dispatch.');
  } finally { await cache.close(); }
});

describe('a refusal written for the person', () => {
  it('reaches the person with its code and message on the first attempt and on a replay, and the dispatch runs once', async () => {
    const { AgentOperationRefusedError } = await import('@orchardworks/agent-provider-sdk');
    const cache = createOperationCache();
    const dispatch = vi.fn(async () => { throw new AgentOperationRefusedError('chain_approval_limit', 'This chain already holds the most standing approvals.'); });
    try {
      for (let attempt = 0; attempt < 2; attempt++) await expect(cache.execute(descriptor(), { dispatch })).rejects.toMatchObject({ code: 'chain_approval_limit', message: 'This chain already holds the most standing approvals.' });
      expect(dispatch).toHaveBeenCalledTimes(1);
    } finally { await cache.close(); }
  });
  it('bounds a long message, and keeps the generic words for a rejection nobody wrote for the person', async () => {
    const { AgentOperationRefusedError, AgentOperationRejectedError } = await import('@orchardworks/agent-provider-sdk');
    const cache = createOperationCache();
    try {
      const long = await cache.execute(descriptor('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'), { dispatch: async () => { throw new AgentOperationRefusedError('chain_unknown', 'x'.repeat(2000)); } }).catch(error => error as Error);
      expect(Buffer.byteLength(long.message)).toBeLessThanOrEqual(512);
      expect(long.message.startsWith('xxx')).toBe(true);
      await expect(cache.execute(descriptor('cccccccc-cccc-4ccc-8ccc-cccccccccccc'), { dispatch: async () => { throw new AgentOperationRejectedError('native_rejected', 'path /Users/me/secret'); } }))
        .rejects.toMatchObject({ code: 'native_rejected', message: 'The operation was rejected without side effects.' });
    } finally { await cache.close(); }
  });
});
