import { readFileSync } from 'node:fs';
import { Value } from '@sinclair/typebox/value';
import { describe, expect, it } from 'vitest';
import { REMOTE_HOST_UPLINK_VERSION, decodeRemoteHostUplinkMessage } from './remote-host-uplink.js';
import { isDiagnosticsBundle, isEndProgramRequest, isEndProgramResult, HostActionEntry, MachineProgram, isEndProcessRequest, isEndProcessResult, isHostActionHistory, isHostMaintenanceRefusal, heavyLoad, isMachineStatus, isRestartAccepted, isRestartRequest, lowMemory } from './host-maintenance.js';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/host-maintenance.v1.json', import.meta.url), 'utf8'));

const endProgram = JSON.parse(readFileSync(new URL('./fixtures/host-maintenance-end-program.v1.json', import.meta.url), 'utf8'));

describe('ending a program: the wire', () => {
  it('accepts the frozen fixture for each record', () => {
    expect(isEndProgramRequest(endProgram.request)).toBe(true);
    expect(isEndProgramResult(endProgram.result)).toBe(true);
    expect(isHostMaintenanceRefusal(endProgram.refusal)).toBe(true);
    expect(Value.Check(MachineProgram, endProgram.program)).toBe(true);
    expect(Value.Check(MachineProgram, endProgram.programWithWarning)).toBe(true);
    expect(Value.Check(HostActionEntry, endProgram.historyEntry)).toBe(true);
  });
  it('names a group by its key and carries no pid, command, name or signal', () => {
    expect(isEndProgramRequest({ group: 'a3f9c2d10', signal: 'SIGKILL' })).toBe(false);
    expect(isEndProgramRequest({ pid: 4242 })).toBe(false);
    expect(isEndProgramRequest({ group: 'Google Chrome' })).toBe(false);
    expect(isEndProgramRequest({ group: '../etc' })).toBe(false);
    expect(isEndProgramRequest({})).toBe(false);
  });
  it('has a result whose counts add up to the processes it covered', () => {
    expect(isEndProgramResult({ ...endProgram.result, stopped: 4 })).toBe(false);
    expect(isEndProgramResult({ ...endProgram.result, command: 'x' })).toBe(false);
  });
  it('keeps a history note to the program name and counts, never a command line', () => {
    expect(Value.Check(HostActionEntry, { ...endProgram.historyEntry, note: { ...endProgram.historyEntry.note, command: 'chrome --token x' } })).toBe(false);
  });
  it('lets the uplink carry the route as a POST with a body and nothing else', () => {
    const request = (method: string, path: string, body?: string) => decodeRemoteHostUplinkMessage(JSON.stringify({ uplinkVersion: REMOTE_HOST_UPLINK_VERSION, type: 'rpc_request', requestId: 'r1', method, path, ...(body === undefined ? {} : { body }) }));
    expect(request('POST', '/remote/maintenance/end-program', '{"group":"a3f9c2d10"}').status).toBe('ok');
    expect(request('GET', '/remote/maintenance/end-program').status).toBe('rejected');
  });
});

describe('host maintenance wire', () => {
  it('accepts the frozen fixture for each record', () => {
    expect(isMachineStatus(fixture.status)).toBe(true);
    expect(isHostMaintenanceRefusal(fixture.refusal)).toBe(true);
    expect(isRestartRequest(fixture.restartRequest)).toBe(true);
    expect(isRestartAccepted(fixture.restartAccepted)).toBe(true);
    expect(isEndProcessRequest(fixture.endProcessByPid)).toBe(true);
    expect(isEndProcessRequest(fixture.endProcessByAddress)).toBe(true);
    expect(isEndProcessResult(fixture.endProcessResult)).toBe(true);
    expect(isDiagnosticsBundle(fixture.bundle)).toBe(true);
    expect(isHostActionHistory(fixture.history)).toBe(true);
  });
  it('carries no field it was not written for, so a command or secret cannot ride in a record', () => {
    expect(isMachineStatus({ ...fixture.status, env: { TOKEN: 'x' } })).toBe(false);
    expect(isMachineStatus({ ...fixture.status, others: { ...fixture.status.others, names: ['ssh'] } })).toBe(false);
    // The rows and the remainder must add up to the meters.
    expect(isMachineStatus({ ...fixture.status, others: { ...fixture.status.others, rss: fixture.status.others.rss + 1 } })).toBe(false);
    expect(isMachineStatus({ ...fixture.status, others: { ...fixture.status.others, cpu: 0.1 } })).toBe(false);
    expect(isMachineStatus({ ...fixture.status, processes: [{ ...fixture.status.processes[0], command: 'claude --api-key x' }] })).toBe(false);
    expect(isEndProcessRequest({ pid: 5151, signal: 'SIGKILL' })).toBe(false);
    expect(isEndProcessRequest({ command: 'rm -rf /' })).toBe(false);
    expect(isEndProcessRequest({ pid: 5151, address: 'local/claude/x' })).toBe(false);
    expect(isHostActionHistory({ entries: [{ ...fixture.history.entries[0], command: 'ls' }] })).toBe(false);
  });
  it('bounds what a status, a bundle and a history can hold', () => {
    expect(isMachineStatus({ ...fixture.status, memory: { total: 10, used: 11, free: 0 } })).toBe(false);
    expect(isMachineStatus({ ...fixture.status, processes: [...fixture.status.processes].reverse() })).toBe(false);
    expect(isDiagnosticsBundle({ ...fixture.bundle, bytes: 6 * 1024 * 1024 })).toBe(false);
    expect(isDiagnosticsBundle({ ...fixture.bundle, filename: '../x.zip' })).toBe(false);
    expect(isHostActionHistory({ entries: Array.from({ length: 51 }, () => fixture.history.entries[0]) })).toBe(false);
  });
  it('warns of low memory under ten per cent free', () => {
    expect(heavyLoad({ cpus: 10, load: [30, 10.01, 10.01] })).toBe(true);
    expect(heavyLoad({ cpus: 10, load: [30, 10.01, 10] })).toBe(false);
    expect(heavyLoad({ cpus: 10, load: [30, 10, 12] })).toBe(false);
    expect(heavyLoad({ cpus: 10 })).toBe(false);
    expect(lowMemory({ memory: { total: 100, used: 91, free: 9 } })).toBe(true);
    expect(lowMemory({ memory: { total: 100, used: 90, free: 10 } })).toBe(false);
  });
  it('lets the uplink carry the four routes with the right method and body', () => {
    const request = (method: string, path: string, body?: string) => decodeRemoteHostUplinkMessage(JSON.stringify({ uplinkVersion: REMOTE_HOST_UPLINK_VERSION, type: 'rpc_request', requestId: 'r1', method, path, ...(body === undefined ? {} : { body }) }));
    expect(request('GET', '/remote/maintenance/status').status).toBe('ok');
    expect(request('GET', '/remote/maintenance/status?record=1').status).toBe('ok');
    expect(request('GET', '/remote/maintenance/history').status).toBe('ok');
    for (const action of ['restart', 'end-process', 'diagnostics']) {
      expect(request('POST', `/remote/maintenance/${action}`, '{}').status).toBe('ok');
      expect(request('GET', `/remote/maintenance/${action}`).status).toBe('rejected');
    }
    expect(request('POST', '/remote/maintenance/shell', '{}').status).toBe('rejected');
    expect(request('POST', '/remote/maintenance/status', '{}').status).toBe('rejected');
  });
});
