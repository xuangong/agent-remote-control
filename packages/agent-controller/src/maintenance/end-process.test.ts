import { describe, expect, it } from 'vitest';
import { createEndProcess, type EndProcessPorts } from './end-process.js';
import { ProcessSurvivedError } from './process-end.js';

const owned = { pid: 5151, providerId: 'claude', nativeSessionId: 'abc', address: 'local/claude/abc', alive: true };
function setup(overrides: Partial<EndProcessPorts> = {}) {
  const calls: string[] = [], recorded: Array<{ outcome: string; summary: string }> = [];
  const ports: EndProcessPorts = {
    tracked: async () => [owned],
    end: async pid => { calls.push(`end:${pid}`); return 'killed'; },
    release: async process => { calls.push(`release:${process.address}`); },
    record: async entry => { recorded.push(entry); },
    graceMs: 2000,
    ...overrides,
  };
  return { handler: createEndProcess(ports), calls, recorded };
}

describe('end a stuck session process', () => {
  it('ends an owned process by pid, then marks its session released', async () => {
    const t = setup();
    await expect(t.handler.request({ pid: 5151 })).resolves.toEqual({ status: 200, body: { pid: 5151, address: 'local/claude/abc', outcome: 'killed', released: true } });
    expect(t.calls).toEqual(['end:5151', 'release:local/claude/abc']);
    expect(t.recorded).toEqual([expect.objectContaining({ outcome: 'completed' })]);
  });
  it('finds the same process by its session address', async () => {
    const t = setup();
    await expect(t.handler.request({ address: 'local/claude/abc' })).resolves.toMatchObject({ status: 200, body: { pid: 5151 } });
  });
  it('refuses a pid the Controller does not own, and signals nothing', async () => {
    const t = setup();
    for (const pid of [1, 4242, 77, 5152]) {
      await expect(t.handler.request({ pid })).resolves.toMatchObject({ status: 409, body: { code: 'process_not_owned' } });
    }
    expect(t.calls).toEqual([]);
    expect(t.recorded.every(entry => entry.outcome === 'refused')).toBe(true);
  });
  it('refuses the Controller\'s own pid and a tracked entry whose process is no longer running', async () => {
    const own = setup({ tracked: async () => [{ ...owned, pid: process.pid, alive: true }] });
    await expect(own.handler.request({ pid: process.pid })).resolves.toMatchObject({ status: 409, body: { code: 'process_not_owned' } });
    const gone = setup({ tracked: async () => [{ ...owned, alive: false }] });
    await expect(gone.handler.request({ pid: 5151 })).resolves.toMatchObject({ status: 409, body: { code: 'session_not_running' } });
    expect(own.calls.concat(gone.calls)).toEqual([]);
  });
  it('refuses an address with no running native process', async () => {
    const t = setup();
    await expect(t.handler.request({ address: 'local/claude/other' })).resolves.toMatchObject({ status: 409, body: { code: 'session_not_running' } });
    await expect(t.handler.request({ address: 'not an address' })).resolves.toMatchObject({ status: 400, body: { code: 'invalid_target' } });
    expect(t.calls).toEqual([]);
  });
  it('reports a process that survived, records the failure and does not release the session', async () => {
    const t = setup({ end: async () => { throw new ProcessSurvivedError(5151); } });
    await expect(t.handler.request({ pid: 5151 })).resolves.toMatchObject({ status: 409, body: { code: 'process_survived' } });
    expect(t.calls).toEqual([]);
    expect(t.recorded).toEqual([expect.objectContaining({ outcome: 'failed' })]);
  });
  it('still reports the end when releasing the session fails, so the next open can recover it', async () => {
    const t = setup({ release: async () => { throw new Error('already released'); } });
    await expect(t.handler.request({ pid: 5151 })).resolves.toMatchObject({ status: 200, body: { released: true } });
  });
  it('never puts a command, path or environment in what it records', async () => {
    const t = setup();
    await t.handler.request({ pid: 5151 });
    expect(JSON.stringify(t.recorded)).not.toMatch(/--|\/Users|env/i);
  });
});
