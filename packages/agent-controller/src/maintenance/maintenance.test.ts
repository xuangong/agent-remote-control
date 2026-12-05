import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { isDiagnosticsBundle, isHostActionHistory, isMachineStatus } from '@orchardworks/agent-remote-protocol';
import { createHostMaintenance, type HostMaintenancePorts } from './maintenance.js';

const fixture = JSON.parse(readFileSync(new URL('../../../agent-remote-protocol/src/fixtures/host-maintenance.v1.json', import.meta.url), 'utf8'));
const endProgram = JSON.parse(readFileSync(new URL('../../../agent-remote-protocol/src/fixtures/host-maintenance-end-program.v1.json', import.meta.url), 'utf8'));
const request = (method: 'GET' | 'POST', path: string, body?: unknown) => ({ method, path, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

function setup(overrides: Partial<HostMaintenancePorts> = {}) {
  const recorded: Array<{ action: string; outcome: string }> = [];
  const ports: HostMaintenancePorts = {
    status: async () => fixture.status,
    history: async () => fixture.history,
    record: async entry => { recorded.push(entry); return 'act-test0001'; },
    restart: { request: async () => ({ status: 202, body: fixture.restartAccepted }) },
    endProcess: { request: async () => ({ status: 200, body: fixture.endProcessResult }) },
    endProgram: { request: async () => ({ status: 200, body: endProgram.result }) },
    diagnostics: async () => ({ filename: 'host-diagnostics-20261204T101500Z.zip', zip: Buffer.from('zip'), shortened: [] }),
    ...overrides,
  };
  return { control: createHostMaintenance(ports).control, recorded };
}

describe('the maintenance routes of a Controller', () => {
  it('answers each fixed action with its public record', async () => {
    const t = setup();
    expect(isMachineStatus(JSON.parse((await t.control(request('GET', '/remote/maintenance/status')))!.body))).toBe(true);
    expect(isHostActionHistory(JSON.parse((await t.control(request('GET', '/remote/maintenance/history')))!.body))).toBe(true);
    expect((await t.control(request('POST', '/remote/maintenance/restart', fixture.restartRequest)))!.status).toBe(202);
    expect((await t.control(request('POST', '/remote/maintenance/end-process', fixture.endProcessByPid)))!.status).toBe(200);
    expect((await t.control(request('POST', '/remote/maintenance/end-program', endProgram.request)))!.status).toBe(200);
    const bundle = await t.control(request('POST', '/remote/maintenance/diagnostics', {}));
    expect(isDiagnosticsBundle(JSON.parse(bundle!.body))).toBe(true);
  });
  it('records a status read only when it asks to be recorded, and records a diagnostics bundle', async () => {
    const t = setup();
    await t.control(request('GET', '/remote/maintenance/status'));
    expect(t.recorded).toEqual([]);
    await t.control(request('GET', '/remote/maintenance/status?record=1'));
    await t.control(request('POST', '/remote/maintenance/diagnostics', {}));
    expect(t.recorded.map(entry => `${entry.action}:${entry.outcome}`)).toEqual(['status:completed', 'diagnostics:completed']);
  });
  it('refuses a body that is not exactly the fixed shape, and any other action name', async () => {
    const t = setup();
    expect((await t.control(request('POST', '/remote/maintenance/end-process', { pid: 1, command: 'rm' })))!.status).toBe(400);
    expect((await t.control(request('POST', '/remote/maintenance/restart', { operationId: 'short' })))!.status).toBe(400);
    const ended: unknown[] = [];
    const guarded = setup({ endProgram: { request: async body => { ended.push(body); return { status: 200, body: endProgram.result }; } } });
    for (const body of [{ group: 'a3f9c2d10', signal: 'SIGKILL' }, { pid: 4242 }, { group: 'Google Chrome' }, {}]) expect((await guarded.control(request('POST', '/remote/maintenance/end-program', body)))!.status).toBe(400);
    expect((await guarded.control(request('GET', '/remote/maintenance/end-program')))!.status).toBe(405);
    expect(ended).toEqual([]);
    expect((await t.control(request('POST', '/remote/maintenance/diagnostics', { out: '/etc/passwd' })))!.status).toBe(400);
    expect((await t.control(request('POST', '/remote/maintenance/exec', { command: 'ls' })))!.status).toBe(404);
    expect((await t.control(request('GET', '/remote/maintenance/restart')))!.status).toBe(405);
  });
  it('leaves every other path to the next handler', async () => {
    expect(await setup().control(request('GET', '/remote/host-status'))).toBeUndefined();
  });
  it('records a bundle that could not be built as a failure and answers 500 without the cause', async () => {
    const t = setup({ diagnostics: async () => { throw new Error('/Users/me/secret path'); } });
    const answer = await t.control(request('POST', '/remote/maintenance/diagnostics', {}));
    expect(answer!.status).toBe(500);
    expect(answer!.body).not.toContain('/Users');
    expect(t.recorded).toEqual([expect.objectContaining({ action: 'diagnostics', outcome: 'failed' })]);
  });
});
