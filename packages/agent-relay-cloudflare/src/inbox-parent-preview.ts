/** Private, offline comparison. The input is a rejoined snapshot. Never log the returned boards. */
import type { HostedRelayState } from '@orchardworks/agent-relay-core';
import type { Board, BoardArchivedItem } from '@orchardworks/agent-remote-protocol';
import { readInboxRecovery } from './inbox-recovery.js';

type Group = ReturnType<typeof readInboxRecovery>['backup']['groups'][number];
type Edge = { child: number; parent: number; childOn: 'previous' | 'current' };
type Preview =
  | { status: 'review'; reason: string; edges?: Edge[] }
  | { status: 'no-crossing' | 'separate' }
  | { status: 'preview'; edges: Edge[]; previous: Board; current: Board };

const entries = (board?: Board) => [...board?.items ?? [], ...board?.archive ?? []];
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const review = (reason: string): Preview => ({ status: 'review', reason });

// Optional earlier evidence must identify the same seat before the split. Preserve complete
// records from that snapshot separately from the current seat, including identical numbers.
function priorFamily(group: Group, former: Group['teams'][number], children: BoardArchivedItem[]): Board | undefined {
  const [seat] = group.teams, source = seat?.inbox?.board;
  if (!source || group.teams.length !== 1 || seat.id !== former.id || seat.revision >= former.revision
      || seat.createdAt !== former.createdAt || seat.inbox?.botId !== group.botId || (group.archive ?? '[]') !== JSON.stringify(source.archive ?? [])) return;
  const rows = entries(source);
  if (new Set(rows.map(row => row.key)).size !== rows.length
      || !children.every(child => source.archive?.some(row => same(row, child)))) return;
  const parents = new Set(children.map(child => child.parent));
  for (const key of parents) {
    const parent = rows.find(row => row.key === key);
    if (!parent || parent.parent !== undefined || (parent.status !== 'done' && parent.status !== 'cancelled')) return;
  }
  return { next: source.next, items: source.items.filter(row => parents.has(row.key)),
    archive: source.archive!.filter(row => parents.has(row.key) || children.some(child => child.key === row.key)) };
}

function compare(group: Group, snapshot: HostedRelayState, evidence?: Group[]): Preview {
  const teams = snapshot.tenants.find(t => t.namespace === group.namespace)?.broker.teams?.filter(t => t.inbox?.botId === group.botId) ?? [];
  const live = teams.filter(t => t.status !== 'archived');
  if (group.teams.length !== 2 || live.length !== 1 || live[0]!.status !== 'active') return review('ambiguous succession');
  const current = live[0]!, board = current.inbox?.board;
  const successor = group.teams.find(t => t.id === current.id);
  const former = group.teams.find(t => t.id !== current.id);
  const retired = teams.find(t => t.id === former?.id && t.status === 'archived');
  const before = former?.inbox?.board, after = successor?.inbox?.board;
  if (!former || !successor || !before || !after || !board || !retired || retired.revision <= former.revision
      || retired.createdAt !== former.createdAt || current.createdAt !== successor.createdAt
      || current.revision <= successor.revision || group.teams.some(t => t.inbox?.botId !== group.botId)) return review('missing handoff evidence');
  const archive = [...before.archive ?? [], ...after.archive ?? []];
  if ((group.archive ?? '[]') !== JSON.stringify(archive)) return review('raw archive differs');
  const left = entries(before), right = entries(after), now = entries(board);
  const oldKeys = new Set(left.map(row => row.key)), newKeys = new Set(right.map(row => row.key));
  const currentRows = new Map(now.map(row => [row.key, row]));
  if (oldKeys.size !== left.length || newKeys.size !== right.length || currentRows.size !== now.length) return review('duplicate key');
  if (entries(retired.inbox?.board).length) {
    return same(retired.inbox?.board, before) && right.every(row => same(currentRows.get(row.key), row))
      && left.every(row => !currentRows.has(row.key) || newKeys.has(row.key)) ? { status: 'separate' } : review('changed history');
  }
  if (left.some(row => row.key >= before.next) || right.some(row => row.key >= after.next)
      || board.next < Math.max(before.next, after.next)) return review('inconsistent counters');
  if (left.some(row => newKeys.has(row.key))) return review('overlapping keys');
  // The legacy archive was stored once per bot. A higher counter alone cannot prove ownership.
  if (before.archive?.some(row => row.key < after.next) || after.archive?.some(row => row.key < before.next))
    return review('ambiguous archive owner');
  const edges: Edge[] = [];
  for (const [rows, opposite, childOn] of [[left, newKeys, 'previous'], [right, oldKeys, 'current']] as const) {
    for (const row of rows) if (row.parent !== undefined && opposite.has(row.parent)) edges.push({ child: row.key, parent: row.parent, childOn });
  }
  if (!edges.length) return { status: 'no-crossing' };
  const move = new Map<number, BoardArchivedItem>();
  for (const edge of edges) {
    for (const key of [edge.child, edge.parent]) {
      const original = (oldKeys.has(key) ? left : right).find(row => row.key === key);
      if (!same(currentRows.get(key), original)) return review('endpoint missing or edited');
    }
    const key = edge.childOn === 'previous' ? edge.child : edge.parent;
    const archived = before.archive?.find(row => row.key === key);
    if (!archived || !board.archive?.some(row => same(row, archived))) return { status: 'review', reason: 'live work requires review', edges };
    move.set(key, archived);
  }
  // Avoid detaching any other edge or making previously unresolved references resolve.
  if (now.some(row => row.parent !== undefined && move.has(row.parent) && !move.has(row.key))
      || [...move.values()].some(row => row.parent !== undefined && oldKeys.has(row.parent) && !move.has(row.parent)))
    return { status: 'review', reason: 'connected work', edges };
  const previous: Board = { ...retired.inbox?.board, next: before.next, items: [], archive: board.archive!.filter(row => move.has(row.key)) };
  if (evidence) {
    const matches = evidence.filter(row => row.namespace === group.namespace && row.botId === group.botId);
    const family = matches.length === 1 && edges.every(edge => edge.childOn === 'previous')
      ? priorFamily(matches[0]!, former, previous.archive!) : undefined;
    if (!family) return review('unverified historical parent');
    Object.assign(previous, family, { next: Math.max(previous.next, family.next) });
  }
  const remaining: Board = { ...board, archive: board.archive!.filter(row => !move.has(row.key)) };
  if (!remaining.archive!.length) delete remaining.archive;
  return structuredClone({ status: 'preview', edges, previous, current: remaining });
}

/** Group order follows the verified receipt. SQL access is limited to readInboxRecovery's SELECTs. */
export function previewInboxParents(sql: SqlStorage, digest: string, snapshot: HostedRelayState, earlierDigest?: string): Preview[] {
  const { backup } = readInboxRecovery(sql, digest);
  const evidence = earlierDigest === undefined ? undefined : readInboxRecovery(sql, earlierDigest).backup.groups;
  return backup.groups.map(group => compare(group, snapshot, evidence));
}
