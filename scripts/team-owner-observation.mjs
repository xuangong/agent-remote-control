// Metadata for the independent recovery journal. Never confer signing, release or retry authority.
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const identifier = value => typeof value === 'string' && value.length > 0;
const count = value => Number.isSafeInteger(value) && value >= 0;
function check(ok) {
  if (!ok) throw new Error('invalid-inventory');
}
function member(row) {
  check(identifier(row?.teamId) && identifier(row.memberId));
  return hash([row.teamId, row.memberId]);
}

export function localObservation(local) {
  check(Array.isArray(local.seats) && Array.isArray(local.chains));
  const members = local.seats.map(member).sort();
  check(new Set(members).size === members.length);
  const isolated = [];
  for (const row of local.seats) {
    check(count(row.reports) && count(row.heldReports) && row.unsaved === false);
    if (row.unresolved || row.unsettled !== false || !row.live || row.live.active !== false ||
        row.live.pending !== 0 || row.live.background !== 0 || row.live.children !== 0 ||
        row.live.goal === 'active' || row.goalApplied === 'active' ||
        row.routineReceipts?.some(receipt => ['start', 'terminal'].includes(receipt.stage)) || ['reserved','unknown'].includes(row.creation)) isolated.push(member(row));
  }
  check(local.chains.every(row => identifier(row?.key) && count(row.pending)));
  return { members, isolated: isolated.sort(), progress: hash([local.seats, local.chains, local.work]) };
}

// Retained messages never go into the external journal. Preserve their identity in the original store.
export function inventoryObservation(m) {
  check(Array.isArray(m.seats) && Array.isArray(m.chains) && Array.isArray(m.ledger));
  const members = m.seats.map(member).sort();
  check(new Set(members).size === members.length);
  const isolated = [];
  for (const row of m.seats) {
    check(Array.isArray(row.queued) && row.queued.every(identifier) &&
      Array.isArray(row.unresolved) && row.unresolved.every(identifier));
    if (row.unresolved.length || row.activity !== 'idle' || row.background !== 0 ||
        row.runningRoutines?.length || row.routineReceipts?.some(receipt => ['start', 'terminal'].includes(receipt.stage)) ||
        row.goal === 'active' || row.task === 'working' || ['reserved','unknown'].includes(row.creation))
      isolated.push(member(row));
  }
  return { members, isolated: isolated.sort(), progress: hash([m.seats, m.chains, m.ledger]) };
}

// Delivery and reporting can progress between observations. The binding and maintenance plan cannot.
export function stableScope({ maintenance, ...snapshot }) {
  const { seats, chains, ledger, ...hold } = maintenance;
  check(Array.isArray(seats));
  const bindings = seats.map(row => hash([member(row), row.key, row.role, row.held])).sort();
  return { ...snapshot, hold, bindings };
}

export function affectedMembers(before, after, local) {
  const first = inventoryObservation(before), last = inventoryObservation(after);
  if (local) check(isDeepStrictEqual(local.members, last.members) && Array.isArray(local.isolated) &&
    local.isolated.every(id => last.members.includes(id)) && digest(local.progress));
  return [...new Set([...first.isolated, ...last.isolated, ...(local?.isolated ?? [])])].sort();
}
