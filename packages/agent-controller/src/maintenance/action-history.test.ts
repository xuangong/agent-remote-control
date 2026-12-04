import { describe, expect, it } from 'vitest';
import { isHostActionHistory } from '@orchardworks/agent-remote-protocol';
import { createActionHistory, type ActionHistoryPorts } from './action-history.js';

function ports(initial?: string) {
  let stored = initial, clock = 1_000, next = 0;
  const log: string[] = [];
  const p: ActionHistoryPorts = {
    read: async () => stored, write: async text => { stored = text; }, now: () => clock, id: () => `act-test${String(++next).padStart(4, '0')}`,
    log: line => { log.push(line); },
  };
  return { p, log, stored: () => stored, tick: (ms: number) => { clock += ms; } };
}

describe('action history', () => {
  it('records each action as a public entry, newest first, and writes it to the Controller log', async () => {
    const t = ports(); const history = createActionHistory(t.p);
    await history.record({ action: 'status', outcome: 'completed', note: { code: 'status_read' } });
    t.tick(5);
    await history.record({ action: 'end_process', outcome: 'refused', note: { code: 'end_not_owned', pid: 77 } });
    const { entries } = await history.list();
    expect(isHostActionHistory({ entries })).toBe(true);
    expect(entries.map(entry => entry.action)).toEqual(['end_process', 'status']);
    expect(t.log).toHaveLength(2);
    expect(JSON.parse(t.log[0]!)).toMatchObject({ event: 'host_maintenance', action: 'status', outcome: 'completed' });
  });
  it('keeps the newest fifty and survives a restart of the Controller', async () => {
    const t = ports(); let history = createActionHistory(t.p);
    for (let index = 0; index < 55; index++) await history.record({ action: 'status', outcome: 'completed', note: { code: 'end_not_owned', pid: index + 1 } });
    history = createActionHistory({ ...t.p, read: async () => t.stored() });
    const { entries } = await history.list();
    expect(entries).toHaveLength(50);
    expect(entries[0]!.note).toEqual({ code: 'end_not_owned', pid: 55 });
  });
  it('settles a restart that was accepted once the Controller is running again', async () => {
    const t = ports(); let history = createActionHistory(t.p);
    const entry = await history.record({ action: 'restart', outcome: 'accepted', note: { code: 'restart_started', supervisor: 'launchd' } });
    history = createActionHistory({ ...t.p, read: async () => t.stored() });
    await history.settleRestarts('0.3.30');
    const [settled] = (await history.list()).entries;
    expect(settled).toMatchObject({ id: entry.id, outcome: 'completed' });
    expect(settled!.note).toEqual({ code: 'restart_back', version: '0.3.30' });
  });
  it('starts empty from a missing or unreadable file, and never carries a stored field the public entry lacks', async () => {
    for (const stored of [undefined, 'not json', JSON.stringify({ entries: [{ id: 'act-xxxxxxxx', action: 'restart', at: 1, outcome: 'completed', note: { code: 'restart_back' }, command: 'rm -rf /' }] }),
      JSON.stringify({ entries: [{ id: 'act-xxxxxxxx', action: 'restart', at: 1, outcome: 'completed', summary: 'Restarted; back online.' }] }),
      JSON.stringify({ entries: [{ id: 'act-xxxxxxxx', action: 'restart', at: 1, outcome: 'completed', note: { code: 'restart_back', text: 'free prose' } }] })]) {
      const history = createActionHistory(ports(stored).p);
      expect((await history.list()).entries).toEqual([]);
    }
  });
  it('stores a note as a code and its parameters only, and writes that code to the log', async () => {
    const t = ports(); const history = createActionHistory(t.p);
    const entry = await history.record({ action: 'end_process', outcome: 'completed', note: { code: 'end_done', pid: 12, provider: 'claude', session: 'abcd1234', ended: 'terminated' } });
    expect(Object.keys(entry).sort()).toEqual(['action', 'at', 'id', 'note', 'outcome']);
    expect(JSON.parse(t.log[0]!)).toMatchObject({ note: { code: 'end_done', pid: 12 } });
    expect(isHostActionHistory({ entries: [entry] })).toBe(true);
  });
});
