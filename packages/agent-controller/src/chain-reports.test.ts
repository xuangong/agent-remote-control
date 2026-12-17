import { mkdtemp, mkdir, rm, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { ChainReports } from './chain-reports.js';

const owner = { providerId: 'codex', nativeSessionId: 'main' };
const prior = { id: 'a', tokens: 84740, parts: { input: 21, cachedInput: 71413, cacheCreation: 12775, output: 531 } };
const current = { id: 'b', tokens: 137543, parts: { input: 33, cachedInput: 123380, cacheCreation: 13327, output: 803 } };
const call = { action: 'chain_turn', owner, cause: { kind: 'framed' }, tokens: current.tokens, usage: { model: 'gpt-5', ...current.parts } } as const;
const native = { session: owner.nativeSessionId, id: current.id, cumulative: current };

it.each(['ack', 'write', 'missing', 'reset'])('persists a main-session terminal before reporting it across %s', async mode => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const directory = await mkdtemp(join(tmpdir(), 'chain-reports-'));
  let verified = mode !== 'missing', reject = mode === 'ack';
  const counters = async () => verified ? [prior, current] : undefined;
  const sent = vi.fn(async (_report: unknown) => { if (reject) throw new Error('Missing ACK'); });
  const blocked = join(directory, 'chain-reports.json');
  let queue = new ChainReports(directory, sent, counters);
  try {
    await queue.restore();
    if (mode === 'write') await mkdir(blocked);
    await queue.enqueue(call, native);
    if (mode !== 'reset') {
      await vi.waitFor(() => expect(warn).toHaveBeenCalled(), { interval: 2, timeout: 250 });
      expect(sent).toHaveBeenCalledTimes(mode === 'ack' ? 1 : 0);
      expect(queue.blocked(owner)).toBe(true);
      if (mode === 'write') await rmdir(blocked);
      await queue.close();
      const peer = process.env.ARC_ACCOUNTING_PEER;
      const Peer = peer ? (await import(/* @vite-ignore */ join(peer, 'packages/agent-controller/src/chain-reports.ts'))).ChainReports : ChainReports;
      if (peer) expect(Peer).not.toBe(ChainReports);
      queue = new Peer(directory, sent, counters);
      await queue.restore();
      reject = false; verified = true;
      queue.retry();
    }
    await vi.waitFor(() => expect(queue.blocked(owner)).toBe(false), { interval: 2, timeout: 250 });
    expect(sent).toHaveBeenCalledTimes(mode === 'ack' ? 2 : 1);
    expect(sent.mock.calls[0]![0]).toMatchObject({ tokens: 52803, usage: { input: 12, cachedInput: 51967, cacheCreation: 552, output: 272 }, receipt: { sequence: 1 } });
    if (mode === 'ack') expect(sent.mock.calls[0]).toEqual(sent.mock.calls[1]);
    await queue.close();
    queue = new ChainReports(directory, sent, counters);
    await queue.restore();
    sent.mockClear();
    const next = { ...native, id: 'c', previous: current, cumulative: mode === 'reset' ? prior :
      { tokens: current.tokens + 1, parts: { ...current.parts, output: current.parts.output + 1 } } };
    await Promise.all([queue.enqueue(call, native), queue.enqueue(call, next), queue.enqueue(call, next)]);
    if (mode === 'reset') {
      await vi.waitFor(() => expect(warn).toHaveBeenCalled(), { interval: 2, timeout: 250 });
      expect(queue.blocked(owner)).toBe(true);
      expect(sent).not.toHaveBeenCalled();
    } else {
      await vi.waitFor(() => expect(queue.blocked(owner)).toBe(false), { interval: 2, timeout: 250 });
      expect(sent).toHaveBeenCalledTimes(1);
      expect(sent.mock.calls[0]![0]).toMatchObject({ tokens: 1, receipt: { sequence: 2 } });
    }
  } finally { await queue.close(); warn.mockRestore(); await rm(directory, { recursive: true, force: true }); }
});
