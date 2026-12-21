import { mkdir, readFile, rename, rmdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { AgentTurnCounter } from '@orchardworks/agent-provider-sdk';
import { TeamRuntime } from './team.js';
import { botsHarness } from './test-utils/bots-harness.js';
import { recoverUsage, reportIdentity } from './turn-counters.js';

const first = { id: 'a', tokens: 1234, parts: { input: 900, cachedInput: 100, cacheCreation: 200, output: 34 } };
const second = { id: 'b', tokens: 1801, parts: { input: 1400, cachedInput: 100, cacheCreation: 200, output: 101 } };
const owner = { providerId: 'codex', nativeSessionId: 'worker', title: 'Chief' };
const create = { action: 'create_sub_session' as const, owner, name: 'Check', operationId: 'a', prompt: 'Check.', goal: { objective: 'Verify.' } };

it.each(['verified', 'missing', 'rollback', 'reset', 'write', 'known'])('recovers a legacy worker independently of other seats (%s)', async mode => {
  const sent: number[] = [], notices: string[] = [];
  let history: AgentTurnCounter[] | undefined = [first];
  let runtime = TeamRuntime;
  const h = await botsHarness({ tasks: true, runtime: () => runtime, turnCounters: async () => history, intercept: async (call, forward) => {
    if (call.action === 'sub_turn_end') sent.push(call.tokens!);
    if (call.action === 'sub_update' && call.notice === 'blocked') notices.push(call.currentStep!);
    return forward(call);
  } });
  try {
    await h.host(create);
    await h.runtime.tick();
    const ref = h.ref('codex', h.created[0]!.id), seat = h.runtime.workerSeat(ref)!;
    const file = join(h.teamDirectory, 'seats.json'), proof = join(h.teamDirectory, 'usage-reconciliation.json');
    const records = async () => JSON.parse(await readFile(file, 'utf8'));
    const worker = (rows: any[]) => rows.find(r => r.seat.teamId === seat.teamId && r.seat.member.id === seat.memberId);
    const send = (turn: AgentTurnCounter) => h.runtime.reportTurn({ action: 'sub_turn_end', ...seat,
      reportId: reportIdentity(seat.teamId, seat.memberId, 'codex', ref.nativeSessionId, turn.id),
      outcome: 'finished', tokens: turn.tokens, usage: { model: 'gpt-5', ...turn.parts }, text: 'Same text' },
      { id: turn.id, session: ref.nativeSessionId, cumulative: { tokens: turn.tokens, parts: turn.parts } });
    // A historical, ID-less terminal already settled on the Relay.
    await h.host({ action: 'sub_turn_end', ...seat, outcome: 'finished', tokens: first.tokens, usage: { model: 'gpt-5', ...first.parts }, text: 'Same text' });
    await h.runtime.tick();
    await h.runtime.close();
    const old = await records(), original = worker(old);
    delete original.usageSession;
    if (mode === 'known') original.reportedTurns = [reportIdentity(seat.teamId, seat.memberId, 'codex', ref.nativeSessionId, first.id)];
    const binding = [ref.controllerId, original.seat.member.hostId, seat.teamId, seat.memberId, 'codex', ref.nativeSessionId];
    const attest = () => writeFile(proof, JSON.stringify({ version: 1, seats: [{ binding, turns: [{ ...first, chainTokens: 1234, unattendedTokens: 1234 }] }] }));
    await writeFile(file, JSON.stringify(old));
    const deliveries = structuredClone(h.sessions.get(ref.nativeSessionId)!.deliveries);
    if (mode !== 'missing' && mode !== 'known') await attest();
    await h.restart();
    if (mode === 'missing') {
      await h.host({ action: 'send_to_sub_session', owner, subSessionId: 'Check', operationId: 'msg', title: 'More', text: 'Preserve me' });
      await h.host({ ...create, name: 'Other', operationId: 'other', prompt: 'Independent.' });
      await h.runtime.tick();
      await vi.waitFor(() => expect(notices).toHaveLength(1), { interval: 2, timeout: 200 });
      expect(h.sessions.get(h.created[1]!.id)!.deliveries).toHaveLength(1);
      expect(h.sessions.get(ref.nativeSessionId)!.deliveries).toEqual(deliveries);
      expect(worker(await records()).counter).toBeUndefined();
      await attest();
      const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 31_000);
      try { await h.runtime.tick(); } finally { clock.mockRestore(); }
    }
    if (mode === 'rollback') {
      // A newer terminal arrived before reconciliation. Keep the FIFO and replay both after reopening.
      history = [first, second];
      await send(first); await send(second);
      const peer = process.env.ARC_ACCOUNTING_PEER;
      if (peer) {
        runtime = (await import(/* @vite-ignore */ join(peer, 'packages/agent-controller/src/team.ts'))).TeamRuntime;
        expect(runtime).not.toBe(TeamRuntime);
      }
      await h.restart();
      expect(h.runtime).toBeInstanceOf(runtime);
    }
    if (mode === 'write') {
      await rename(file, file + '.old');
      await mkdir(file);
      await h.runtime.tick();
      await vi.waitFor(() => expect(notices).toHaveLength(1), { interval: 2, timeout: 200 });
      expect(sent).toEqual([]);
      await rmdir(file);
      await rename(file + '.old', file);
      await h.restart();
    }
    await h.runtime.tick();
    await vi.waitFor(async () => expect(worker(await records()).counter?.tokens).toBe(mode === 'rollback' ? 1801 : 1234), { interval: 2, timeout: 250 });
    await h.runtime.tick();
    if (mode === 'missing') expect(h.sessions.get(ref.nativeSessionId)!.deliveries.filter(item => item.text.includes('Preserve me'))).toHaveLength(1);
    expect(h.runtime.workerSeat(ref)).toEqual(seat);
    expect(worker(await records()).seat).toEqual(original.seat);
    if (mode === 'reset') {
      history = [first, { ...second, tokens: 20, parts: { input: 10, output: 10, cacheCreation: 0, cachedInput: 0 } }];
      await send(history[1]!); await h.runtime.tick();
      await vi.waitFor(() => expect(notices).toHaveLength(1), { interval: 2, timeout: 200 });
      expect(sent).toEqual([]);
      expect(worker(await records()).counter.tokens).toBe(1234);
      history = [first, second]; await h.restart(); await h.runtime.tick();
      await vi.waitFor(async () => expect(worker(await records()).counter.tokens).toBe(1801), { interval: 2, timeout: 250 });
      await h.runtime.tick();
    }
    await Promise.all([send(first), send(second), send(second)]);
    runtime = TeamRuntime;
    await h.restart(); await h.runtime.tick(); await send(first);
    expect(sent).toEqual([567]);
    expect(h.broker.unattended.usageOf().today).toMatchObject({ tokens: 1801, turns: 2 });
    expect(h.broker.unattended.usageOf().today.usd).toBeCloseTo((1600 * 1.25 + 100 * 0.125 + 101 * 10) / 1e6, 10);
    expect(h.broker.chains.list().find(c => c.cause === 'goal')).toMatchObject({ turns: 2, usage: { tokens: 1801 } });
  } finally { await h.close(); }
});

it('does not infer acceptance from an account total or one ledger alone', async () => {
  const h = await botsHarness({ tasks: true });
  try {
    await h.host(create);
    const [record] = JSON.parse(await readFile(join(h.teamDirectory, 'seats.json'), 'utf8'));
    const { seat } = record, m = seat.member;
    const binding = ['controller', m.hostId, seat.teamId, m.id, m.providerId, m.nativeSessionId];
    const row = { ...first, chainTokens: 1234, unattendedTokens: 1234 };
    for (const turns of [[{ ...row, chainTokens: 0 }], [{ ...row, unattendedTokens: 0 }], [{ ...row, id: 'foreign' }],
      [{ ...row, parts: { ...row.parts, input: 0 } }], [{ tokens: 1234 }]]) {
      await writeFile(join(h.teamDirectory, 'usage-reconciliation.json'), JSON.stringify({ version: 1, seats: [{ binding, turns }] }));
      await expect(recoverUsage(h.teamDirectory, 'controller', seat, [first], [], [])).resolves.toBeUndefined();
    }
    const ids = [first, second].map(turn => reportIdentity(seat.teamId, m.id, m.providerId, m.nativeSessionId, turn.id));
    const restore = (saved: AgentTurnCounter) => recoverUsage(h.teamDirectory, 'controller', seat, [first, second], ids.slice(0, 1), ids.slice(1), saved);
    // A recovered result can be acknowledged separately while the local counter still identifies the first terminal.
    const turns = [row, { ...second, chainTokens: 567, unattendedTokens: 567 }];
    await writeFile(join(h.teamDirectory, 'usage-reconciliation.json'), JSON.stringify({ version: 1, seats: [{ binding, turns }] }));
    await expect(restore(first)).resolves.toMatchObject({ counter: { tokens: 1801 }, accepted: ids, tail: [] });
    await expect(restore(second)).resolves.toBeUndefined();
  } finally { await h.close(); }
});

it.each(['verified', 'legacy', 'missing', 'foreign', 'queued', 'held', 'unknown'])('recovers only a bound completed assignment across an upgrade (%s)', async mode => {
  const terminal = { id: 'done', tokens: 5_465_517, parts: { input: 560, cachedInput: 5_363_736, cacheCreation: 86_953, output: 14_268 } };
  const completion = { input: '', text: 'Finished the audit.', model: 'gpt-5' };
  const calls: unknown[] = [];
  const h = await botsHarness({ tasks: true, turnCounters: async () => [{ ...terminal, ...(mode === 'missing' ? {} : { completion }) }],
    intercept: async (call, forward) => {
      if (mode === 'unknown' && call.action === 'read') throw new Error('No independent delivery receipt');
      const result = await forward(call);
      if (call.action === 'sub_turn_end') {
        calls.push(call);
        if (calls.length === 1) throw new Error('Lost acknowledgement');
      }
      return result;
    } });
  try {
    const { goal: _, ...ordinary } = create;
    await h.host({ ...ordinary, cause: { kind: 'person', messageId: 'request' } });
    await h.runtime.tick();
    const id = h.created[0]!.id, seat = h.runtime.workerSeat(h.ref('codex', id))!;
    const worker = h.sessions.get(id)!;
    completion.input = mode === 'foreign' ? 'Another assignment.' : worker.deliveries[0]!.text;
    const file = join(h.teamDirectory, 'seats.json');
    const rows = JSON.parse(await readFile(file, 'utf8'));
    const record = rows.find((row: any) => row.seat.member.id === seat.memberId);
    const reportId = reportIdentity(seat.teamId, seat.memberId, 'codex', id, terminal.id);
    if (mode !== 'verified' && mode !== 'unknown') delete record.usageSession;
    if (mode === 'unknown') {
      const receipt = record.receipts[Object.keys(record.receipts)[0]!];
      receipt.status = 'dispatching';
      delete receipt.acceptance;
    }
    if (mode === 'held') record.heldReports = [{ action: 'sub_turn_end', ...seat, reportId, outcome: 'finished', text: completion.text }];
    await h.runtime.close();
    await writeFile(file, JSON.stringify(rows));
    if (mode === 'queued') await h.host({ action: 'send_to_sub_session', owner, subSessionId: 'Check', operationId: 'next', title: 'More', text: 'Keep queued.' });
    await h.host({ action: 'chain_turn', owner, cause: { kind: 'person', messageId: 'request' }, tokens: 173_721 });
    const chain = () => h.broker.chains.list().find(c => c.cause === 'person')!;
    expect(chain().usage.tokens).toBe(173_721);
    await h.restart();
    await h.runtime.tick();
    if (['legacy', 'verified', 'held'].includes(mode))
      await vi.waitFor(() => expect(calls).toHaveLength(1), { interval: 2, timeout: 500 });
    await h.restart();
    await h.runtime.tick(); await h.runtime.tick(); await h.runtime.tick();
    expect(worker.deliveries).toHaveLength(1);
    const task = h.team(seat.teamId).task!;
    if (['foreign', 'missing', 'queued', 'unknown'].includes(mode)) {
      expect(calls).toEqual([]);
      expect(task.result).toBeUndefined();
    } else {
      expect(task.result).toMatchObject({ outcome: 'finished', text: completion.text });
      expect(h.sessions.get('worker')!.deliveries.filter(row => row.text.includes(completion.text))).toHaveLength(1);
      expect(calls[0]).toMatchObject({ reportId, recovery: { target: h.ref('codex', id) } });
      if (mode !== 'verified') expect(calls[0]).not.toHaveProperty('tokens');
      expect(calls).toHaveLength(2);
      expect(calls[1]).toEqual(calls[0]);
      await h.host(calls[0] as Parameters<typeof h.host>[0]);
      expect(h.team(seat.teamId).task!.result).toEqual(task.result);
    }
    expect(chain().usage.tokens).toBe(173_721 + (mode === 'verified' ? terminal.tokens : 0));
    expect(h.broker.unattended.usageOf().today.tokens).toBe(0);
    const stored = JSON.parse(await readFile(file, 'utf8')).find((row: any) => row.seat.member.id === seat.memberId);
    expect(stored.counter?.tokens).toBe(mode === 'verified' ? terminal.tokens : undefined);
    expect(stored.pendingUsageId).toBe(['held', 'legacy'].includes(mode) ? reportId : undefined);
  } finally { await h.close(); }
});
