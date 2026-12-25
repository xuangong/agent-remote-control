// A replacement discards an identity. It cannot reconcile an update or move a Team.
import { isDeepStrictEqual } from 'node:util';

export const source = '0.3.66 2665e0eb0b77c5f0004239a3bc93febf0a6ac82a';
export const target = '0.3.70 026c37aad45cad3fca4551730e123f56c697a15b';
export function requireCheck(ok, message) {
  if (!ok) throw new Error(message);
}

const pending = '0.3.67 51c093529481d750064ed492051c4589663a3739';
const binding = (row, release, installation) => row?.installation === installation
  && row.version + ' ' + row.revision === release && typeof row.operation?.id === 'string'
  && /^[A-Za-z0-9_-]{8,128}$/.test(row.operation.id)
  && Number.isSafeInteger(row.operation.requestedAt) && row.operation.requestedAt > 0;

// Retirement leaves these exact Relay records attached to the original Host forever.
// An open phase does not establish that an independent maintenance window has ended.
export function checkMaintenance(id, view, installation) {
  const fields = ['hostId', 'generation', 'phase', 'fenced', 'seats', 'ledger', 'chains'];
  const legacy = view?.generation === 6;
  if (legacy) {
    const { completedUpdate: prior, pendingUpdate: next } = view;
    requireCheck(typeof installation === 'string' && /^[a-f0-9]{64}$/.test(installation)
      && view.revision === source.split(' ')[1] && binding(prior, source, installation) && binding(next, pending, installation)
      && prior.operation.id !== next.operation.id && prior.operation.requestedAt < next.operation.requestedAt,
    'The maintenance pin or original update bindings do not match.');
    fields.push('revision', 'completedUpdate', 'pendingUpdate');
  }
  requireCheck(view?.hostId === id && (legacy || view.generation === 0) && view.phase === 'open' && view.fenced === false
    && Array.isArray(view.seats) && Array.isArray(view.ledger) && (!('chains' in view) || Array.isArray(view.chains))
    && Object.keys(view).every(k => fields.includes(k)),
  'Unknown or restricted maintenance inventory. Preserve all records for independent owner review.');
  requireCheck(legacy || (!view.seats.length && !view.ledger.length && !view.chains?.length),
    'Unsupported Team maintenance inventory.');
  const report = reviewSeats(view.seats);
  requireCheck(report.review.rows === 0, 'Independent Team review required. Counts are retained rows and seat keys, not processes. '
    + JSON.stringify(report) + ' Reconcile activity and isolate unknown effects without replay. Interruption consent cannot settle them.');
  return report;
}

// One native session can occur in several Teams. Inspect every member before
// counting distinct keys. Never let an idle row mask a conflicting observation.
function reviewSeats(seats) {
  const groups = new Map();
  function add(group, seat) {
    const entry = groups.get(group) ?? { rows: 0, keys: new Set() };
    entry.rows++;
    if (typeof seat.key === 'string' && /^[a-f0-9]{64}$/.test(seat.key)) entry.keys.add(seat.key);
    else entry.incomplete = true;
    groups.set(group, entry);
  }
  const identifier = value => typeof value === 'string' && value.length > 0;
  for (const seat of seats) {
    requireCheck(seat && ['runningRoutines', 'routineReceipts', 'routineReviews', 'unresolved'].every(k => Array.isArray(seat[k]))
      && seat.unresolved.every(identifier) && (!('queued' in seat) || Array.isArray(seat.queued) && seat.queued.every(identifier)),
    'Incomplete Team maintenance evidence.');
    add('all', seat);
    if (seat.queued?.length) add('queued', seat);
    // Like inventoryObservation, distinguish settled turns awaiting cleanup
    // from a start or terminal receipt. Keep every receipt in the inventory.
    const pendingRoutine = seat.routineReceipts.some(r => r?.stage !== 'cleanup'
      || !identifier(r.chain) || !identifier(r.messageId));
    const reasons = {
      held: seat.held !== false,
      busy: seat.activity === 'busy',
      unknownActivity: !['idle', 'busy'].includes(seat.activity),
      uncertainCreation: !['ready', 'abandoned'].includes(seat.creation),
      working: seat.task === 'working' || seat.goal === 'active' || seat.waiting !== false || seat.background !== 0,
      routine: !!(pendingRoutine || seat.runningRoutines.length || seat.routineReviews.length),
      unresolved: seat.unresolved.length > 0,
    };
    const flags = Object.keys(reasons).filter(k => reasons[k]);
    for (const flag of flags) add(flag, seat);
    if (flags.length) add('review', seat);
    else if (seat.creation === 'abandoned' || seat.routineReceipts.length) add('retained', seat);
  }
  const counts = { review: { rows: 0, keys: 0 } };
  for (const [name, group] of groups) counts[name] = { rows: group.rows, keys: group.incomplete ? null : group.keys.size };
  return counts;
}

export function replaceMac(mode, ports) {
  const record = ports.read();
  if (mode === 'check') {
    if (record) return ports.review(record);
    return ports.inspect();
  }
  requireCheck(mode === 'apply' || mode === 'resume', 'Choose --apply or --resume.');
  requireCheck(mode === 'apply' ? !record : !!record, 'Review the existing journal first. Never start another replacement.');
  let current = record;
  const advance = phase => {
    current = { ...current, phase };
    ports.save(current);
  };
  if (mode === 'apply') {
    const initial = ports.inspect();
    ports.cache();
    ports.verify();
    ports.confirmLoss(initial);
    ports.verify();
    requireCheck(isDeepStrictEqual(ports.inspect(), initial), 'The original registration or installation changed.');
    current = { ...initial };
    advance('uninstalling');
    ports.uninstall();
    ports.empty(current);
    advance('removed');
  } else {
    ports.review(current);
    if (current.phase === 'complete' || current.phase === 'pairing') {
      // An invitation may have been consumed. Only observe, never resend.
      const host = ports.registered(current);
      if (current.phase !== 'complete') advance('complete');
      return host;
    }
    requireCheck(['uninstalling', 'removed', 'installing', 'installed'].includes(current.phase), 'Unknown journal phase.');
    ports.confirmRecovery(current);
    if (current.phase === 'uninstalling') {
      ports.empty(current);
      advance('removed');
    }
  }
  if (current.phase === 'removed' || current.phase === 'installing') {
    ports.verify();
    if (current.phase === 'removed' || !ports.commandExists()) {
      ports.empty(current);
      advance('installing');
      ports.install();
    }
    ports.installed(current);
    advance('installed');
  }
  requireCheck(current.phase === 'installed', 'Unexpected installation phase.');
  ports.installed(current);
  ports.confirmPair(current);
  ports.installed(current);
  advance('pairing');
  ports.pair(current);
  const host = ports.registered(current);
  advance('complete');
  return host;
}
