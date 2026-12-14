import { describe, expect, it } from 'vitest';
import type { NativeSessionRef, TeamHostCall } from '@orchardworks/agent-remote-protocol';
import { WorkInFlight } from './work-in-flight.js';
import { BotTools } from '../bot-tools.js';

// What a restart of the Controller ends for bots' main sessions (sub-session results R9): the record that outlives a run, and the reports a new run
// sends once the bots are known. The file is a string in memory; the Relay is a stub that records the calls.
const ref = (nativeSessionId: string): NativeSessionRef => ({ controllerId: 'local', providerId: 'claude', nativeSessionId });
const memory = (text?: string) => { const store = { text, writes: 0, read: async () => store.text, write: async (next: string) => { store.text = next; store.writes++; } }; return store; };
const RESTART = Date.UTC(2026, 11, 10, 11, 0);

describe('the record of work a restart would end', () => {
  it('turns what the earlier run left running into reports of this restart, which stay until they are done', async () => {
    const store = memory();
    const first = new WorkInFlight(store, RESTART - 60_000);
    await first.ready;
    await first.turnStarted(ref('chief'));
    await first.turnStarted(ref('tracker'));
    await first.turnEnded(ref('tracker'), 2);
    await first.turnStarted(ref('scribe'));
    await first.turnEnded(ref('scribe'));
    const second = new WorkInFlight(store, RESTART);
    await second.ready;
    expect(second.pending()).toEqual([{ ref: ref('chief'), at: RESTART, turn: true, background: 0 }, { ref: ref('tracker'), at: RESTART, turn: false, background: 2 }]);
    await second.done(second.pending()[0]!);
    // A report not done yet survives another restart with its own time; what ran meanwhile is reported for the later one.
    await second.turnStarted(ref('scribe'));
    const third = new WorkInFlight(store, RESTART + 60_000);
    await third.ready;
    expect(third.pending()).toEqual([{ ref: ref('tracker'), at: RESTART, turn: false, background: 2 }, { ref: ref('scribe'), at: RESTART + 60_000, turn: true, background: 0 }]);
  });

  it('forgets background work that ended, and keeps a turn that runs while it does', async () => {
    const store = memory();
    const run = new WorkInFlight(store, RESTART);
    await run.turnEnded(ref('chief'), 1);
    await run.turnStarted(ref('chief'));
    await run.backgroundEnded(ref('chief'));
    const next = new WorkInFlight(store, RESTART + 1);
    await next.ready;
    expect(next.pending()).toEqual([{ ref: ref('chief'), at: RESTART + 1, turn: true, background: 0 }]);
    await next.turnEnded(ref('chief'));
    await next.done(next.pending()[0]!);
    const last = new WorkInFlight(store, RESTART + 2);
    await last.ready;
    expect(last.pending()).toEqual([]);
  });

  it('reads a damaged file as nothing, and writes nothing for a session that ran nothing', async () => {
    const store = memory('{not json');
    const run = new WorkInFlight(store, RESTART);
    await run.ready;
    expect(run.pending()).toEqual([]);
    await run.turnEnded(ref('chief'));
    await run.backgroundEnded(ref('chief'));
    expect(store.writes).toBe(0);
  });
});

describe('a bot whose main-session work a restart ended', () => {
  async function controller(store: ReturnType<typeof memory>, at: number, options: { bots?: string[]; refuse?: boolean; running?: string[] } = {}) {
    const calls: TeamHostCall[] = [], work = new WorkInFlight(store, at);
    const bots = new BotTools({ tasks: () => true, work, running: session => options.running?.includes(session.nativeSessionId) === true, workerSeat: session => session.nativeSessionId === 'worker' ? { teamId: 't', memberId: 'm' } : undefined,
      request: async call => {
        calls.push(call);
        if (call.action === 'bot_enablement') return { bots: (options.bots ?? ['chief']).map(nativeSessionId => ({ providerId: 'claude', nativeSessionId, mission: '' })) };
        if (call.action === 'bot_restarted' && options.refuse) throw new Error('The Relay is away.');
        return {};
      } });
    await bots.refresh('local');
    return { bots, work, reported: async () => { await new Promise(resolve => setImmediate(resolve)); return calls.filter(call => call.action === 'bot_restarted'); } };
  }

  it('is reported once after a restart with what ended, and a sub-session\'s seat or a session that is no bot is not', async () => {
    const store = memory();
    const first = await controller(store, RESTART - 60_000, { bots: ['chief', 'worker', 'tracker'] });
    first.bots.turnStarted(ref('chief'));
    first.bots.turnStarted(ref('worker'));
    first.bots.turnStarted(ref('person'));
    first.bots.turnStarted(ref('tracker'));
    first.bots.turnEnded(ref('tracker'), { cause: { kind: 'framed' }, tokens: 0, background: 1 });
    await first.reported();
    const second = await controller(store, RESTART, { bots: ['chief', 'worker'] });
    expect(await second.reported()).toEqual([{ action: 'bot_restarted', owner: { providerId: 'claude', nativeSessionId: 'chief' }, at: RESTART, turn: true, background: 0 }]);
    await second.bots.refresh('local');
    expect(await second.reported()).toHaveLength(1);
    expect(second.work.pending()).toEqual([]);
  });

  it('sends a report the Relay refused again with the next read of the bots', async () => {
    const store = memory();
    const first = await controller(store, RESTART - 60_000);
    first.bots.turnStarted(ref('chief'));
    await first.reported();
    const second = await controller(store, RESTART, { refuse: true });
    expect(await second.reported()).toHaveLength(1);
    expect(second.work.pending()).toHaveLength(1);
    const third = await controller(store, RESTART + 60_000);
    expect(await third.reported()).toEqual([expect.objectContaining({ at: RESTART, turn: true })]);
  });

  it('reports the restart when a message that waited at the Relay starts a turn before the bots are read', async () => {
    const store = memory();
    const first = await controller(store, RESTART - 60_000);
    first.bots.turnStarted(ref('chief'));
    await first.reported();
    const calls: TeamHostCall[] = [], work = new WorkInFlight(store, RESTART);
    const bots = new BotTools({ tasks: () => true, work, running: session => session.nativeSessionId === 'chief', request: async call => {
      calls.push(call);
      return call.action === 'bot_enablement' ? { bots: [{ providerId: 'claude', nativeSessionId: 'chief', mission: '' }] } : {};
    } });
    bots.turnStarted(ref('chief'));
    await bots.refresh('local');
    await new Promise(resolve => setImmediate(resolve));
    expect(calls.filter(call => call.action === 'bot_restarted')).toEqual([{ action: 'bot_restarted', owner: { providerId: 'claude', nativeSessionId: 'chief' }, at: RESTART, turn: true, background: 0 }]);
    // The turn that started before the bots were read is recorded too: a restart while it runs is reported as well.
    const third = new WorkInFlight(store, RESTART + 60_000);
    await third.ready;
    expect(third.pending()).toEqual([{ ref: ref('chief'), at: RESTART + 60_000, turn: true, background: 0 }]);
  });

  it('counts a turn of a session that is no bot as started in this run, and records nothing of it', async () => {
    const store = memory();
    const { bots, work } = await controller(store, RESTART);
    const writes = store.writes;
    bots.turnStarted(ref('person'));
    await new Promise(resolve => setImmediate(resolve));
    expect(work.startedHere(ref('person'))).toBe(true);
    expect(store.writes).toBe(writes);
  });

  it('drops the report of a session whose turn runs though this run started none: its work outlived the restart', async () => {
    const store = memory();
    const first = await controller(store, RESTART - 60_000);
    first.bots.turnStarted(ref('chief'));
    await first.reported();
    const second = await controller(store, RESTART, { running: ['chief'] });
    expect(await second.reported()).toEqual([]);
    expect(second.work.pending()).toEqual([]);
  });
});
