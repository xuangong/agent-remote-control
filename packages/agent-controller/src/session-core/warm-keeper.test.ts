import { decodeRemoteHostUplinkMessage } from '@orchardworks/agent-remote-protocol';
import { describe, expect, it } from 'vitest';
import { createWarmKeeper, parseWarmMembers, type WarmKeeperPorts, type WarmMember } from './warm-keeper.js';

const member = (name: string): WarmMember => ({ key: `claude:${name}`, agentId: `agent-${name}`, providerId: 'claude', nativeSessionId: name });
const names = (...list: string[]) => list.map(member);

/** A Controller stand-in: attaching a member makes it resident after its own gate resolves. */
function harness(over: Partial<WarmKeeperPorts> = {}) {
  let time = 1_000_000;
  const resident = new Set<string>(), busy = new Set<string>(), exempt: string[][] = [], released: string[] = [], releasedNow: string[] = [], incidents: unknown[] = [];
  const gates = new Map<string, { resolve(): void; reject(error: Error): void }>();
  const attached: string[] = [];
  let pressure: { freeShare?: number; overloaded: boolean; hold?: boolean } = { freeShare: 0.6, overloaded: false };
  const ports: WarmKeeperPorts = {
    now: () => time, usable: () => true,
    resident: m => resident.has(m.key), busy: m => busy.has(m.key),
    attach: m => { attached.push(m.key); return new Promise<void>((resolve, reject) => { gates.set(m.key, { resolve: () => { resident.add(m.key); resolve(); }, reject }); }); },
    exempt: keys => { exempt.push([...keys]); }, release: m => { released.push(m.key); resident.delete(m.key); },
    releaseNow: m => { releasedNow.push(m.key); resident.delete(m.key); },
    pressure: () => pressure, incident: event => { incidents.push(event); }, schedule: () => () => {}, ...over,
  };
  const keeper = createWarmKeeper(ports);
  const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
  return { keeper, resident, busy, exempt, released, releasedNow, incidents, attached, gates, flush,
    advance: (ms: number) => { time += ms; }, setPressure: (value: typeof pressure) => { pressure = value; },
    finish: async (name: string) => { gates.get(`claude:${name}`)!.resolve(); await flush(); },
    fail: async (name: string) => { gates.get(`claude:${name}`)!.reject(new Error('resume failed')); await flush(); } };
}

describe('parseWarmMembers', () => {
  it('reads provider and native session from the key and drops malformed entries', () => {
    expect(parseWarmMembers([{ sessionKey: 'claude:abc:def', agentId: 'x' }, { sessionKey: 'nocolon', agentId: 'y' }])).toEqual([
      { key: 'claude:abc:def', agentId: 'x', providerId: 'claude', nativeSessionId: 'abc:def' }]);
  });
});

describe('warm keeper after a restart', () => {
  it('resumes the ranked members in order, two at a time, the next one starting as soon as one is ready', async () => {
    const h = harness();
    h.keeper.update({ members: names('a', 'b', 'c', 'd'), limit: 8 });
    await h.flush();
    expect(h.attached).toEqual(['claude:a', 'claude:b']);
    await h.finish('a');
    expect(h.attached).toEqual(['claude:a', 'claude:b', 'claude:c']);
    await h.finish('b'); await h.finish('c');
    expect(h.attached).toEqual(['claude:a', 'claude:b', 'claude:c', 'claude:d']);
  });
  it('exempts the admitted members from idle release before they are resident', async () => {
    const h = harness();
    h.keeper.update({ members: names('a', 'b', 'c'), limit: 2 });
    await h.flush();
    expect(h.exempt.at(-1)).toEqual(['claude:a', 'claude:b']);
  });
  it('keeps the budget: no more members than the limit are started', async () => {
    const h = harness();
    h.keeper.update({ members: names('a', 'b', 'c'), limit: 1 });
    await h.flush();
    await h.finish('a');
    expect(h.attached).toEqual(['claude:a']);
  });
  it('does nothing while the Controller is not usable and starts when it becomes so', async () => {
    let usable = false;
    const h = harness({ usable: () => usable });
    h.keeper.update({ members: names('a'), limit: 8 });
    await h.flush();
    expect(h.attached).toEqual([]);
    usable = true; h.keeper.tick(); await h.flush();
    expect(h.attached).toEqual(['claude:a']);
  });
});

describe('warm keeper set changes', () => {
  it('replaces the set: a member that left is no longer exempt and a new one starts', async () => {
    const h = harness();
    h.keeper.update({ members: names('a'), limit: 8 });
    await h.flush(); await h.finish('a');
    h.keeper.update({ members: names('b'), limit: 8 });
    await h.flush();
    expect(h.exempt.at(-1)).toEqual(['claude:b']);
    expect(h.attached).toEqual(['claude:a', 'claude:b']);
  });
  it('turning warming off exempts nothing and starts nothing', async () => {
    const h = harness();
    h.keeper.update({ members: names('a'), limit: 0 });
    await h.flush();
    expect(h.attached).toEqual([]);
    expect(h.exempt.at(-1)).toEqual([]);
    expect(h.keeper.view()).toMatchObject({ enabled: false, limit: 0, warm: 0 });
  });
});

describe('warm keeper after a native exit', () => {
  it('resumes the member again with backoff and counts it as warm only while resident', async () => {
    const h = harness();
    h.keeper.update({ members: names('a'), limit: 8 });
    await h.flush(); await h.finish('a');
    expect(h.keeper.view().warm).toBe(1);
    h.resident.delete('claude:a');
    h.keeper.tick(); await h.flush();
    expect(h.attached).toEqual(['claude:a']);
    expect(h.keeper.view().warm).toBe(0);
    h.advance(4_999); h.keeper.tick(); await h.flush();
    expect(h.attached).toEqual(['claude:a']);
    h.advance(1); h.keeper.tick(); await h.flush();
    expect(h.attached).toEqual(['claude:a', 'claude:a']);
  });
  it('backs off longer after each failure and stops at the cap with one incident', async () => {
    const h = harness();
    h.keeper.update({ members: names('a'), limit: 8 });
    await h.flush();
    const waits = [5_000, 10_000, 20_000, 40_000];
    await h.fail('a');
    for (const wait of waits) {
      const before = h.attached.length;
      h.advance(wait - 1); h.keeper.tick(); await h.flush();
      expect(h.attached).toHaveLength(before);
      h.advance(1); h.keeper.tick(); await h.flush();
      expect(h.attached).toHaveLength(before + 1);
      await h.fail('a');
    }
    expect(h.incidents).toEqual([{ code: 'warm_resume_failed', providerId: 'claude', nativeSessionId: 'a', failures: 5 }]);
    const total = h.attached.length;
    h.advance(3_600_000); h.keeper.tick(); await h.flush();
    expect(h.attached).toHaveLength(total);
    expect(h.keeper.view().capped).toBe(1);
  });
  it('forgets a capped member when the Relay drops it from the set, so it can be tried again later', async () => {
    const h = harness();
    h.keeper.update({ members: names('a'), limit: 8 });
    await h.flush();
    for (let i = 0; i < 5; i++) { await h.fail('a'); h.advance(700_000); h.keeper.tick(); await h.flush(); }
    h.keeper.update({ members: [], limit: 8 });
    h.keeper.update({ members: names('a'), limit: 8 });
    await h.flush();
    expect(h.keeper.view().capped).toBe(0);
  });
  it('says a member is given up on only while it is capped, so the page can say it cannot be opened and stop when it can', async () => {
    const h = harness();
    h.keeper.update({ members: names('a'), limit: 8 });
    await h.flush();
    expect(h.keeper.capped('claude:a')).toBe(false);
    for (let i = 0; i < 5; i++) { await h.fail('a'); h.advance(700_000); h.keeper.tick(); await h.flush(); }
    expect(h.keeper.capped('claude:a')).toBe(true);
    expect(h.keeper.capped('claude:other')).toBe(false);
    h.keeper.update({ members: [], limit: 8 });
    expect(h.keeper.capped('claude:a')).toBe(false);
  });
  describe('owner commands (K6)', () => {
    it('retries a capped member at once and forgets its failures, and does a command of one id only once', async () => {
      const h = harness();
      h.keeper.update({ members: names('a'), limit: 8 });
      await h.flush();
      for (let i = 0; i < 5; i++) { await h.fail('a'); h.advance(700_000); h.keeper.tick(); await h.flush(); }
      expect(h.keeper.capped('claude:a')).toBe(true);
      const before = h.attached.length;
      expect(h.keeper.command({ id: 'c1', action: 'retry', member: member('a') })).toBe(true);
      await h.flush();
      expect(h.keeper.capped('claude:a')).toBe(false);
      expect(h.attached).toHaveLength(before + 1);
      expect(h.keeper.command({ id: 'c1', action: 'retry', member: member('a') })).toBe(false);
    });
    it('does nothing for a command a later Relay adds, read as unsupported (protocol.md, Enumerated values)', async () => {
      const h = harness();
      h.keeper.update({ members: names('a'), limit: 8 });
      await h.flush(); await h.fail('a');
      const before = h.attached.length;
      const decoded = decodeRemoteHostUplinkMessage(JSON.stringify({ uplinkVersion: 2, type: 'journal_shown', sessionKeys: [],
        warm: { members: [], limit: 8, commands: [{ id: 'later', action: 'hibernate', sessionKey: 'claude:a', agentId: 'agent-a' }] } }));
      if (decoded.status !== 'ok' || decoded.value.type !== 'journal_shown') throw new Error('The Relay frame did not decode.');
      const [command] = decoded.value.warm!.commands!;
      expect(h.keeper.command({ id: command!.id, action: command!.action, member: member('a') })).toBe(false);
      await h.flush();
      expect(h.attached).toHaveLength(before);
    });
    it('prepares a member waiting for its backoff without waiting for it', async () => {
      const h = harness();
      h.keeper.update({ members: names('a'), limit: 8 });
      await h.flush(); await h.fail('a');
      const before = h.attached.length;
      h.keeper.command({ id: 'p1', action: 'prepare', member: member('a') }); await h.flush();
      expect(h.attached).toHaveLength(before + 1);
    });
    it('releases a resident member now, and counts it as no exit', async () => {
      const h = harness();
      h.keeper.update({ members: names('a'), limit: 8 });
      await h.flush(); await h.finish('a');
      expect(h.keeper.command({ id: 'r1', action: 'release', member: member('a') })).toBe(true);
      // The owner's release closes the runtime now, not after the idle grace, so a page that shows the bot does not keep it.
      expect(h.releasedNow).toEqual(['claude:a']);
      expect(h.released).toEqual([]);
      h.advance(10_000); h.keeper.tick(); await h.flush();
      expect(h.keeper.capped('claude:a')).toBe(false);
    });
    it('does not release a member with a running turn or a pending interaction', async () => {
      const h = harness();
      h.keeper.update({ members: names('a'), limit: 8 });
      await h.flush(); await h.finish('a');
      h.busy.add('claude:a');
      expect(h.keeper.command({ id: 'r1', action: 'release', member: member('a') })).toBe(false);
      expect(h.releasedNow).toEqual([]);
      expect(h.resident.has('claude:a')).toBe(true);
    });
  });
  it('resets the failure count once a member stayed resident for two minutes', async () => {
    const h = harness();
    h.keeper.update({ members: names('a'), limit: 8 });
    await h.flush(); await h.fail('a');
    h.advance(5_000); h.keeper.tick(); await h.flush(); await h.finish('a');
    h.advance(120_000); h.keeper.tick(); await h.flush();
    h.resident.delete('claude:a');
    h.keeper.tick(); await h.flush();
    h.advance(5_000); h.keeper.tick(); await h.flush();
    expect(h.attached.at(-1)).toBe('claude:a');
    expect(h.attached).toHaveLength(3);
  });
});

describe('warm keeper under pressure', () => {
  it('releases the lowest-priority idle member and starts none, then recovers after the cooldown', async () => {
    const h = harness();
    h.keeper.update({ members: names('a', 'b', 'c'), limit: 8 });
    await h.flush(); await h.finish('a'); await h.finish('b'); await h.finish('c');
    h.setPressure({ freeShare: 0.1, overloaded: false });
    h.keeper.tick(); await h.flush();
    expect(h.released).toEqual(['claude:c']);
    expect(h.exempt.at(-1)).toEqual(['claude:a', 'claude:b']);
    h.setPressure({ freeShare: 0.5, overloaded: false });
    h.keeper.tick(); await h.flush();
    expect(h.attached).toHaveLength(3);
    h.advance(60_000); h.keeper.tick(); await h.flush();
    expect(h.attached.at(-1)).toBe('claude:c');
  });
  it('never releases a member with a running turn or a pending interaction', async () => {
    const h = harness();
    h.keeper.update({ members: names('a', 'b'), limit: 8 });
    await h.flush(); await h.finish('a'); await h.finish('b');
    h.busy.add('claude:b');
    h.setPressure({ overloaded: true });
    h.keeper.tick(); await h.flush();
    expect(h.released).toEqual(['claude:a']);
    h.keeper.tick(); await h.flush();
    expect(h.released).toEqual(['claude:a']);
  });
  it('a member released because the limit was lowered is not counted as an exit', async () => {
    const h = harness();
    h.keeper.update({ members: names('a', 'b'), limit: 8 });
    await h.flush(); await h.finish('a'); await h.finish('b');
    h.keeper.update({ members: names('a', 'b'), limit: 1 });
    await h.flush();
    expect(h.released).toEqual(['claude:b']);
    h.keeper.update({ members: names('a', 'b'), limit: 8 });
    await h.flush();
    expect(h.attached.at(-1)).toBe('claude:b');
    expect(h.keeper.view().capped).toBe(0);
  });
});

describe('warm keeper within the Host\'s resident budget', () => {
  it('keeps no more members than the Host\'s cap, whatever limit the Relay sent (K7)', async () => {
    const h = harness({ cap: () => 2 });
    h.keeper.update({ members: names('a', 'b', 'c'), limit: 8 });
    await h.flush(); await h.finish('a'); await h.finish('b');
    h.keeper.tick(); await h.flush();
    expect(h.attached).toEqual(['claude:a', 'claude:b']);
  });
  it('starts nothing while the budget holds, and starts again once it does not (W6)', async () => {
    const h = harness();
    h.setPressure({ freeShare: 0.6, overloaded: false, hold: true });
    h.keeper.update({ members: names('a'), limit: 8 });
    await h.flush();
    expect(h.attached).toEqual([]);
    h.setPressure({ freeShare: 0.6, overloaded: false });
    h.keeper.tick(); await h.flush();
    expect(h.attached).toEqual(['claude:a']);
  });
  it('yields a member to the budget without counting a failure, and keeps it shed while the budget holds', async () => {
    const h = harness();
    h.keeper.update({ members: names('a', 'b'), limit: 8 });
    await h.flush(); await h.finish('a'); await h.finish('b');
    h.setPressure({ freeShare: 0.6, overloaded: false, hold: true });
    expect(h.keeper.yield('claude:b')).toBe(true);
    expect(h.releasedNow).toEqual(['claude:b']);
    h.keeper.tick(); await h.flush();
    expect(h.exempt.at(-1)).toEqual(['claude:a']);
    h.setPressure({ freeShare: 0.6, overloaded: false });
    h.advance(60_000); h.keeper.tick(); await h.flush();
    expect(h.attached.at(-1)).toBe('claude:b');
    expect(h.keeper.view().capped).toBe(0);
  });
  it('never yields a member with a running turn or a pending interaction', async () => {
    const h = harness();
    h.keeper.update({ members: names('a'), limit: 8 });
    await h.flush(); await h.finish('a');
    h.busy.add('claude:a');
    expect(h.keeper.yield('claude:a')).toBe(false);
    expect(h.releasedNow).toEqual([]);
  });
});
