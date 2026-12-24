// Compare a quiescent, independently pinned account before and after an isolated probe.
// Relay and Controller use different seat hashes. Join by Team and member, then check the FIFO.
import { createHash } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import { inventoryObservation, localObservation } from '../team-owner-observation.mjs';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const id = value => typeof value === 'string' && value.length > 0;
const count = value => Number.isSafeInteger(value) && value >= 0;
const cost = value => Number.isFinite(value) && value >= 0;
const member = row => digest([row.teamId, row.memberId]);
function check(ok) {
  if (!ok) throw Error('Unconfirmed chain or unattended accounting');
}
function index(rows, key) {
  const result = new Map(rows.map(row => [key(row), row]));
  check(result.size === rows.length);
  return result;
}
const sorted = rows => [...rows].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);

export function ledgerBaseline(view, local) {
  const relay = inventoryObservation(view), controller = localObservation(local);
  check(hash(view.host) && hash(view.installation) && id(local.hostId) && digest([local.hostId]) === view.host
    && view.hostId === local.hostId && same(relay.members, controller.members)
    && !relay.isolated.length && !controller.isolated.length && local.claiming === 0 && local.creating === 0
    && local.work?.running === 0 && local.work.restartReports === 0 && local.work.interruptedReplies === 0);
  const chains = index(view.chains, row => row.id);
  const days = index(view.ledger, row => JSON.stringify([row.day, row.bot]));
  for (const { id: key, bot, turns, usage } of chains.values())
    check(id(key) && id(bot) && count(turns) && count(usage.tokens)
      && ['costUsd', 'estimatedUsd'].every(field => !Object.hasOwn(usage, field) || cost(usage[field])));
  for (const { day, bot, usage } of days.values())
    check(id(bot) && /^\d{4}-\d\d-\d\d$/.test(day) && new Date(day).toISOString().slice(0, 10) === day
      && cost(usage.usd) && count(usage.tokens) && count(usage.turns) && count(usage.runs)
      && (!Object.hasOwn(usage, 'unpriced') || count(usage.unpriced)));
  const seats = index(local.seats, member);
  const streams = index(local.chains, row => row.key);
  const receipts = new Map(), keys = new Set(), localKeys = new Set();
  for (const seat of view.seats) {
    const row = seats.get(member(seat));
    check(hash(seat.key) && hash(row.key) && !keys.has(seat.key) && !localKeys.has(row.key)
      && row.usagePending === false && row.sending === false && row.reports === 0 && row.heldReports === 0
      && Array.isArray(row.routineReceipts) && row.routineReceipts.every(r => r.stage === 'cleanup')
      && Array.isArray(seat.routineReceipts) && seat.routineReceipts.every(r => r.stage === 'cleanup')
      && (!seat.chain || chains.has(seat.chain)));
    keys.add(seat.key);
    localKeys.add(row.key);
    const stream = streams.get(row.key);
    if (seat.receipt !== undefined || stream) {
      const receipt = seat.receipt;
      check(stream?.pending === 0 && stream.sending === false && count(stream.acknowledged) && stream.acknowledged > 0
        && hash(receipt?.id) && receipt.id === stream.lastAck && receipt.sequence === stream.acknowledged
        && chains.has(receipt.chain));
      streams.delete(row.key);
    }
    receipts.set(member(seat), [seat.key, row.key, seat.chain, seat.receipt, seat.queued]);
  }
  check(!streams.size);
  return digest(['arc-accounting-v1', view.host, view.installation, sorted(chains), sorted(days), sorted(receipts)]);
}

export function accountingEvidence(request, baseline, before, after, local) {
  check(request.stage === 'verify' && hash(baseline));
  for (const view of [before, after]) {
    check(view.host === request.host && view.installation === request.installation && view.online === true
      && view.generation === request.generation + 2 && view.revision === request.targetCommit
      && view.phase === 'open' && view.fenced === false && view.seats.every(row => row.held === false)
      && ledgerBaseline(view, local) === baseline);
  }
  check(id(before.connection) && before.connection === after.connection);
  return Buffer.from(JSON.stringify({ domain: 'arc-accounting-receipt-v1', request, baseline,
    connection: digest([before.connection]), controller: localObservation(local).progress,
    before: inventoryObservation(before).progress, after: inventoryObservation(after).progress }));
}
