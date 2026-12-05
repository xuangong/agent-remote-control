import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isEndProgramResult } from '@orchardworks/agent-remote-protocol';
import type { ProcessRow } from '../host-processes.js';
import { createEndProgram, type EndProgramPorts } from './end-program.js';
import { programKey } from './program-groups.js';

const CONTROLLER = 500;
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const row = (pid: number, command: string, extra: Partial<ProcessRow> = {}): ProcessRow => ({ pid, ppid: 1, cpu: 0, memory: 10, command, owner: '501', started: 1000 + pid, ...extra });
const GROUP = programKey('Google Chrome', 'other');

/** A machine of processes with a signal port: a process may ignore the polite signal, be protected from any signal, or be replaced by another that reuses its pid. */
function machine(initial: ProcessRow[], behaviour: { ignoreTerm?: number[]; denied?: number[]; ignoreKill?: number[] } = {}) {
  let table = [row(CONTROLLER, '/usr/local/bin/node', { ppid: 400 }), row(400, '/bin/zsh', { ppid: 300 }), ...initial];
  const signals: Array<[number, 'SIGTERM' | 'SIGKILL']> = [];
  const recorded: Array<Parameters<EndProgramPorts['record']>[0]> = [];
  const ports: EndProgramPorts = {
    platform: 'darwin', controllerPid: CONTROLLER, sample: () => table, trackedPids: async () => [], table: async () => table,
    signal: async (pid, force) => {
      if (!table.some(item => item.pid === pid)) return 'gone';
      signals.push([pid, force ? 'SIGKILL' : 'SIGTERM']);
      if (behaviour.denied?.includes(pid)) return 'denied';
      if (!(force ? behaviour.ignoreKill : behaviour.ignoreTerm)?.includes(pid)) table = table.filter(item => item.pid !== pid);
      return 'sent';
    },
    sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
    record: async entry => { recorded.push(entry); }, graceMs: 3000, pollMs: 250, forceWaitMs: 1000,
  };
  return { ports, signals, recorded, replace: (pid: number, next: ProcessRow) => { table = table.map(item => item.pid === pid ? next : item); }, remove: (pid: number) => { table = table.filter(item => item.pid !== pid); } };
}
/** Runs the request while the fake clock advances, so the grace and the polls run without a real wait. */
async function run(ports: EndProgramPorts, group = GROUP) {
  const answer = createEndProgram(ports).request({ group });
  await vi.advanceTimersByTimeAsync(10_000);
  return answer;
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('ending a program', () => {
  it('asks every process of the group to stop and leaves a bystander alone', async () => {
    const world = machine([row(900, CHROME), row(901, CHROME), row(950, '/usr/bin/bystander')]);
    const { status, body } = await run(world.ports);
    expect(status).toBe(200);
    expect(world.signals).toEqual([[900, 'SIGTERM'], [901, 'SIGTERM']]);
    expect(body).toEqual({ name: 'Google Chrome', processes: 2, stopped: 2, forced: 0, gone: 0, refused: 0, survived: 0 });
    expect(isEndProgramResult(body)).toBe(true);
  });

  it('sends the forced signal only to what is still there once the grace has passed, and not before', async () => {
    const world = machine([row(900, CHROME), row(901, CHROME)], { ignoreTerm: [901] });
    const answer = createEndProgram(world.ports).request({ group: GROUP });
    await vi.advanceTimersByTimeAsync(2750);
    expect(world.signals).toEqual([[900, 'SIGTERM'], [901, 'SIGTERM']]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(world.signals).toEqual([[900, 'SIGTERM'], [901, 'SIGTERM'], [901, 'SIGKILL']]);
    expect((await answer).body).toMatchObject({ processes: 2, stopped: 1, forced: 1, survived: 0 });
  });

  it('waits no longer than the grace for a process that stops on its own early', async () => {
    const world = machine([row(900, CHROME)]);
    await run(world.ports);
    expect(world.signals).toEqual([[900, 'SIGTERM']]);
  });

  it('reports a process that outlives the forced signal, and records the action as failed', async () => {
    const world = machine([row(900, CHROME)], { ignoreTerm: [900], ignoreKill: [900] });
    const { body } = await run(world.ports);
    expect(body).toMatchObject({ forced: 0, survived: 1 });
    expect(world.recorded[0]!.outcome).toBe('failed');
  });

  it('counts a process the platform does not let this user signal as refused', async () => {
    const world = machine([row(900, CHROME), row(901, CHROME)], { denied: [901] });
    const { body } = await run(world.ports);
    expect(body).toMatchObject({ processes: 2, stopped: 1, refused: 1, survived: 0 });
  });
});

describe('the identity of each process, checked right before it is signalled', () => {
  it('does not signal a pid that was reused by another program after the sample', async () => {
    const world = machine([row(900, CHROME), row(901, CHROME)]);
    world.replace(901, row(901, '/usr/bin/innocent', { started: 999_999 }));
    const sampled = world.ports.sample;
    world.ports.sample = () => [...sampled()!.filter(item => item.pid !== 901), row(901, CHROME)];
    const { body } = await run(world.ports);
    expect(world.signals).toEqual([[900, 'SIGTERM']]);
    expect(body).toMatchObject({ processes: 2, stopped: 1, gone: 1 });
  });
  it('does not signal a pid whose executable is the same but which started later', async () => {
    const world = machine([row(900, CHROME)]);
    world.replace(900, row(900, CHROME, { started: 5_000_000 }));
    const sampled = [row(900, CHROME)];
    world.ports.sample = () => [row(CONTROLLER, 'node', { ppid: 400 }), row(400, 'zsh', { ppid: 300 }), ...sampled];
    const { body } = await run(world.ports);
    expect(world.signals).toEqual([]);
    expect(body).toMatchObject({ gone: 1, stopped: 0 });
  });
  it('counts a process that ended before the check as gone', async () => {
    const world = machine([row(900, CHROME), row(901, CHROME)]);
    const sampled = world.ports.sample()!;
    world.remove(900);
    world.ports.sample = () => sampled;
    expect((await run(world.ports)).body).toMatchObject({ processes: 2, gone: 1, stopped: 1 });
  });
  it('checks again before the forced signal: a pid reused during the grace is never killed', async () => {
    const world = machine([row(900, CHROME)], { ignoreTerm: [900] });
    const answer = createEndProgram(world.ports).request({ group: GROUP });
    await vi.advanceTimersByTimeAsync(1000);
    world.replace(900, row(900, '/usr/bin/innocent', { started: 777_777 }));
    await vi.advanceTimersByTimeAsync(9000);
    expect(world.signals).toEqual([[900, 'SIGTERM']]);
    expect((await answer).body).toMatchObject({ processes: 1, stopped: 1 });
  });
  it('reads the table once more right before the forced signal, so a pid reused after the last poll is not killed', async () => {
    const world = machine([row(900, CHROME)], { ignoreTerm: [900] });
    let reads = 0;
    const read = world.ports.table;
    // One read before the polite signal, twelve polls through the grace, then the read before the forced signal.
    world.ports.table = async () => { reads += 1; if (reads === 14) world.replace(900, row(900, '/usr/bin/innocent', { started: 777_777 })); return read(); };
    const answer = createEndProgram(world.ports).request({ group: GROUP });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(world.signals).toEqual([[900, 'SIGTERM']]);
    expect((await answer).body).toMatchObject({ processes: 1, stopped: 1, forced: 0 });
  });
  it('refuses to signal a process whose start time is unknown, which it could not tell from a successor', async () => {
    const world = machine([row(900, CHROME, { started: undefined })]);
    const { body } = await run(world.ports);
    expect(world.signals).toEqual([]);
    expect(body).toMatchObject({ processes: 1, refused: 1 });
    expect(world.recorded[0]!.outcome).toBe('refused');
  });
});

describe('what it refuses before any signal', () => {
  const refused = async (world: ReturnType<typeof machine>, group = GROUP) => { const answer = await run(world.ports, group); expect(world.signals).toEqual([]); return answer; };
  it('refuses a group of the system', async () => {
    const world = machine([row(88, '/System/Library/PrivateFrameworks/SkyLight.framework/Resources/WindowServer')]);
    expect(await refused(world, programKey('WindowServer', 'other'))).toMatchObject({ status: 409, body: { code: 'program_protected' } });
  });
  it('refuses a program the Controller started: its own helpers', async () => {
    const world = machine([row(600, '/usr/bin/helper', { ppid: CONTROLLER })]);
    expect(await refused(world, programKey('helper', 'helper'))).toMatchObject({ status: 409, body: { code: 'program_controller' } });
  });
  it('refuses a program that holds a process above the Controller', async () => {
    const world = machine([row(300, '/Applications/Terminal.app/Contents/MacOS/Terminal')]);
    expect(await refused(world, programKey('Terminal', 'other'))).toMatchObject({ body: { code: 'program_controller' } });
  });
  it('refuses a group with a process of another user', async () => {
    const world = machine([row(900, CHROME), row(901, CHROME, { owner: '0' })]);
    expect(await refused(world)).toMatchObject({ body: { code: 'program_other_user' } });
  });
  it('does not know a group that is not in the sample, and says so before a sample exists', async () => {
    expect(await refused(machine([row(900, CHROME)]), 'a00000000')).toMatchObject({ status: 409, body: { code: 'program_not_found' } });
    const world = machine([]);
    world.ports.sample = () => undefined;
    expect(await refused(world)).toMatchObject({ body: { code: 'program_not_found' } });
  });
  it('allows a connection program, and ends it', async () => {
    const world = machine([row(900, '/Applications/GlobalProtect.app/Contents/MacOS/GlobalProtect')]);
    expect((await run(world.ports, programKey('GlobalProtect', 'other'))).status).toBe(200);
  });
});

describe('the history note', () => {
  it('names the program and holds the counts, and no command line or path', async () => {
    const world = machine([row(900, CHROME), row(901, CHROME)], { ignoreTerm: [901] });
    await run(world.ports);
    expect(world.recorded).toEqual([{ outcome: 'completed', note: { code: 'program_ended', program: 'Google Chrome', count: 2, stopped: 1, forced: 1, gone: 0, refused: 0, survived: 0 } }]);
    expect(JSON.stringify(world.recorded)).not.toContain('/Applications');
  });
  it('records a refusal with its code and the program name', async () => {
    const world = machine([row(88, '/usr/libexec/trustd')]);
    await run(world.ports, programKey('trustd', 'other'));
    expect(world.recorded).toEqual([{ outcome: 'refused', note: { code: 'program_protected', program: 'trustd' } }]);
  });
});
