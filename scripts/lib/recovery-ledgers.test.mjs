import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { accountingEvidence, ledgerBaseline } from './recovery-ledgers.mjs';

function sample() {
  const hostId = 'machine', host = createHash('sha256').update(JSON.stringify([hostId])).digest('hex');
  const seat = { teamId: 'team', memberId: 'member', routineReceipts: [] };
  const receipt = { id: 'd'.repeat(64), sequence: 2, chain: 'chain' };
  const request = { host, installation: 'a'.repeat(64), generation: 6, targetCommit: 'c'.repeat(40), stage: 'verify' };
  const view = { hostId, host, installation: request.installation, phase: 'open', fenced: false,
    online: true, generation: 8, revision: request.targetCommit, connection: 'new-connection',
    seats: [{ ...seat, key: 'b'.repeat(64), activity: 'idle', held: false, background: 0, receipt, queued: ['queued'], unresolved: [] }],
    ledger: [{ day: '2026-12-25', bot: 'bot', usage: { turns: 1, tokens: 5, runs: 1, usd: 0.1 } }],
    chains: [{ id: 'chain', turns: 2, bot: 'bot', usage: { tokens: 20 } }] };
  const key = 'f'.repeat(64);
  const local = { hostId, claiming: 0, creating: 0, work: { running: 0, restartReports: 0, interruptedReplies: 0 },
    seats: [{ ...seat, key, reports: 0, heldReports: 0, usagePending: false, sending: false, unsaved: false, unsettled: false,
      live: { active: false, pending: 0, background: 0, children: 0 } }],
    chains: [{ key, pending: 0, sending: false, acknowledged: 2, lastAck: receipt.id }] };
  const baseline = ledgerBaseline(view, local);
  const after = structuredClone(view);
  return { local, view, after, run: () => accountingEvidence(request, baseline, view, after, local) };
}

test('joins the distinct seat keys and preserves both usage stores, receipts and queue', () => {
  const result = JSON.parse(sample().run());
  assert.equal(result.domain, 'arc-accounting-receipt-v1');
  assert.equal(result.before, result.after);
  assert.equal(JSON.stringify(result).includes('queued'), false);
});
test('missing, inconsistent, duplicated and unsettled evidence cannot reconcile', () => {
  for (const change of [
    f => f.after.ledger.pop(), f => f.view.chains.pop(), f => f.after.ledger[0].usage.runs++,
    f => f.after.ledger.push(...f.after.ledger), f => f.after.chains[0].usage.tokens++,
    f => f.local.chains[0].lastAck = 'c'.repeat(64), f => f.local.chains[0].pending++,
    f => f.local.chains[0].acknowledged++, f => f.local.seats[0].usagePending = true,
    f => f.after.seats[0].queued.pop(), f => f.local.seats[0].key = 'e'.repeat(64),
    f => delete f.after.ledger, f => f.after.connection = 'changed',
    f => { f.view.ledger = []; f.after.ledger = []; },
  ]) {
    const f = sample();
    change(f);
    assert.throws(f.run);
  }
});
