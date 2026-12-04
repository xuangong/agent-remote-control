import { describe, expect, it } from 'vitest';
import { createRestart, type RestartPorts } from './restart.js';

function setup(overrides: Partial<RestartPorts> = {}) {
  const events: string[] = []; const recorded: Array<{ id: string; outcome: string; note: { code: string } }> = [];
  let clock = 0, draining = false;
  const queued: Array<{ at: number; run: () => void }> = [];
  const ports: RestartPorts = {
    supervisor: { kind: 'launchd' },
    beginDrain: () => { if (draining) return false; draining = true; events.push('drain'); return true; },
    cancelDrain: () => { draining = false; events.push('cancel-drain'); },
    exit: () => { events.push('exit'); },
    record: async entry => { const id = `act-${recorded.length}`; recorded.push({ id, ...entry }); events.push(`record:${entry.outcome}`); return id; },
    update: async (id, patch) => { const entry = recorded.find(item => item.id === id)!; Object.assign(entry, patch); events.push(`update:${patch.outcome}`); },
    startedAt: 1_000, delayMs: 250,
    later: (ms, run) => { queued.push({ at: clock + ms, run }); },
    ...overrides,
  };
  const advance = async (ms: number) => { clock += ms; const due = queued.filter(entry => entry.at <= clock); queued.splice(0, queued.length, ...queued.filter(entry => entry.at > clock)); for (const item of due) item.run(); for (let turn = 0; turn < 5; turn++) await Promise.resolve(); };
  return { restart: createRestart(ports), events, recorded, advance };
}
const request = { operationId: 'restart-op-0001' };

describe('restart the Controller', () => {
  it('drains, answers 202 first and exits only after the delay, leaving the service manager to start it again', async () => {
    const t = setup();
    await expect(t.restart.request(request)).resolves.toEqual({ status: 202, body: { operationId: 'restart-op-0001', supervisor: 'launchd', startedAt: 1_000 } });
    expect(t.events).toEqual(['drain', 'record:accepted']);
    await t.advance(100); expect(t.events).not.toContain('exit');
    await t.advance(200); expect(t.events).toEqual(['drain', 'record:accepted', 'exit']);
  });
  it('refuses with a reason when it runs in the foreground, and starts nothing', async () => {
    const t = setup({ supervisor: undefined });
    const answer = await t.restart.request(request);
    expect(answer).toMatchObject({ status: 409, body: { code: 'unsupervised' } });
    expect((answer.body as { error: string }).error).toMatch(/foreground/);
    await t.advance(1000);
    expect(t.events).toEqual(['record:refused']);
  });
  it('asks a Windows Controller to start a replacement that waits for it, before it exits', async () => {
    const order: string[] = [];
    const t = setup({ supervisor: { kind: 'windows', relaunchAfterExit: async () => { order.push('relaunch'); } }, exit: () => { order.push('exit'); } });
    await t.restart.request(request); await t.advance(300);
    expect(order).toEqual(['relaunch', 'exit']);
  });
  it('treats a repeat of the same operation as the same restart and refuses a different one while it is pending', async () => {
    const t = setup();
    const first = await t.restart.request(request);
    await expect(t.restart.request(request)).resolves.toEqual(first);
    await expect(t.restart.request({ operationId: 'restart-op-0002' })).resolves.toMatchObject({ status: 409, body: { code: 'restart_pending' } });
    await t.advance(300);
    expect(t.events.filter(event => event === 'exit')).toHaveLength(1);
  });
  it('returns to normal work and records the failure when the replacement cannot be arranged', async () => {
    const t = setup({ supervisor: { kind: 'windows', relaunchAfterExit: async () => { throw new Error('spawn failed'); } } });
    await t.restart.request(request); await t.advance(300);
    expect(t.events).toEqual(['drain', 'record:accepted', 'cancel-drain', 'update:failed']);
    expect(t.recorded[0]!.outcome).toBe('failed');
    expect(t.events).not.toContain('exit');
    await expect(t.restart.request({ operationId: 'restart-op-0003' })).resolves.toMatchObject({ status: 202 });
  });
  it('is refused as pending when the Controller is already stopping', async () => {
    const t = setup({ beginDrain: () => false });
    await expect(t.restart.request(request)).resolves.toMatchObject({ status: 409, body: { code: 'restart_pending' } });
  });
});
