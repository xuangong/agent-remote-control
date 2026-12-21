/** Transfer bot-owned state in the same draft that opens the successor. Claims stay with their original receipt address. */
import { addWorkUsage, REVIEW_LOG_KEPT, ROUTINE_RUNS_KEPT, BOARD_OPEN_LIMIT, boardItemOpen, FIRST_REPLY_KEPT, WORK_LOG_KEEP, type Board, type Routine, type TeamInbox } from '@orchardworks/agent-remote-protocol';
import { boardWatch, workFloor } from './work-signals.js';
import { BUSY_VIOLATIONS_KEPT, isBusyReminder } from './main-session-busy.js';
import { plain } from './drafts.js';
import { inboxMessageId, RECENT_KEEP } from './message-receipts.js';
import { assertTeamQueueCapacity, pendingTeamMessage, unresolvedTeamDelivery, savedTeamProblem, type SavedTeam } from './team-delivery.js';

function conflict(detail: string): never { throw new Error(`Inbox handoff conflict: ${detail}. Both inboxes were kept.`); }

function combine<T>(before: T[], after: T[], key: (value: T) => string | number, field: string): T[] {
  const result = new Map<string | number, T>();
  for (const entry of [...before, ...after]) {
    const id = key(entry);
    if (result.has(id) && JSON.stringify(result.get(id)) !== JSON.stringify(entry)) conflict(`${field} ${id}`);
    result.set(id, entry);
  }
  return [...result.values()];
}

// A parent can outlive its archived item. Joining boards must never make such a reference
// resolve to an unrelated item, in either direction.
function boardsConflict(before: Board, after: Board): boolean {
  const left = [...before.items, ...before.archive ?? []], right = [...after.items, ...after.archive ?? []];
  const keys = new Set(left.map(item => item.key)), other = new Set(right.map(item => item.key));
  return right.some(item => keys.has(item.key) || (item.parent !== undefined && keys.has(item.parent)))
    || left.some(item => item.parent !== undefined && other.has(item.parent));
}

// A stale counter must not let a later write fill a missing ancestor's number.
function nextBoardKey(board: Board): number {
  return Math.max(board.next, ...[...board.items, ...board.archive ?? []].map(item => Math.max(item.key, item.parent ?? 0) + 1));
}

function transferBoard(before: Board, after: Board): Board {
  const items = combine(before.items, after.items, item => item.key, 'board item');
  const archive = combine(before.archive ?? [], after.archive ?? [], item => item.key, 'archived item');
  for (const item of items) if (archive.some(entry => entry.key === item.key)) conflict(`live and archived item ${item.key}`);
  if (items.filter(item => boardItemOpen(item.status)).length > BOARD_OPEN_LIMIT) conflict('too many open items');
  const next = Math.max(nextBoardKey(before), nextBoardKey(after));
  // The successor's plan stays current. Keep the previous text and its complete change log on the retired Team.
  const plan = after.plan ?? before.plan;
  return { next, items, ...(archive.length ? { archive } : {}), ...(plan ? { plan } : {}) };
}

// A merged board starts a new check interval. Only open items can still suppress a signal.
function mergeBeat(merged: Routine, inherited: Routine, current: Routine, board: Board | undefined): void {
  const prior = inherited.beat, next = current.beat;
  if (!prior && !next) return;
  const open = new Set(board?.items.filter(item => boardItemOpen(item.status)).map(item => item.key));
  const judged = [...prior?.judged ?? [], ...(next?.judged ?? []).map(entry => ({ ...entry, run: entry.run + inherited.runCount }))]
    .filter(entry => open.has(entry.key));
  const beat: NonNullable<Routine['beat']> = { watch: boardWatch(board), step: 0 };
  if (judged.length) beat.judged = judged;
  // A result unseen on either side is still eligible. Wakes share the same batching window.
  if (prior?.checkedAt !== undefined && next?.checkedAt !== undefined) beat.checkedAt = Math.min(prior.checkedAt, next.checkedAt);
  if (prior?.wokeAt !== undefined || next?.wokeAt !== undefined) beat.wokeAt = Math.max(prior?.wokeAt ?? 0, next?.wokeAt ?? 0);
  merged.beat = beat;
  merged.schedule = { kind: 'quiet', minutes: workFloor(board?.items ?? []) };
}

// Each seat numbers its own system runs. Never infer system ownership from a reserved name alone.
function patrol(item: Routine): boolean {
  return item.by === 'system' && item.id === 'delegations' && !item.work && !item.review &&
    item.schedule.kind === 'every' && item.schedule.minutes === 30;
}

function schedules(before: Routine[], after: TeamInbox, retired: TeamInbox): Routine[] {
  let incoming = after.routines ?? [];
  for (const inherited of before) {
    if (inherited.by !== 'system') continue;
    const current = incoming.find(item => item.by === 'system' && item.id === inherited.id);
    // A mismatched identity must still pass through the ordinary conflict checks below.
    if (!current || (current.name !== inherited.name && !(patrol(current) && patrol(inherited))) || current.schedule.kind !== inherited.schedule.kind ||
      current.work !== inherited.work || current.review !== inherited.review || current.work && current.review) continue;
    incoming = incoming.filter(item => item !== current);
    const offset = inherited.runCount;
    const runs = [...inherited.runs, ...current.runs.map(run => ({ ...run, n: run.n + offset }))];
    // Keep every unsettled chain addressable once, even when the newer seat filled the history window.
    const overflow = runs.filter(run => run.state !== 'waiting' && run.state !== 'running').slice(0, Math.max(0, runs.length - ROUTINE_RUNS_KEPT));
    if (runs.length - overflow.length > ROUTINE_RUNS_KEPT) conflict('too many active ' + inherited.id + ' runs');
    const chains = runs.flatMap(run => run.chain ? [run.chain] : []);
    if (new Set(chains).size !== chains.length) conflict('duplicate ' + inherited.id + ' chain');
    const merged: Routine = { ...inherited, ...current, anchor: inherited.anchor, runCount: offset + current.runCount, runs: runs.filter(run => !overflow.includes(run)) };
    delete merged.usage;
    if (current.carry) merged.carry = { ...current.carry, run: offset + current.carry.run };
    if (merged.work) mergeBeat(merged, inherited, current, after.board);
    else if (merged.review && after.reviewLog) after.reviewLog = after.reviewLog.map(entry => ({ ...entry, run: entry.run + offset }));
    // A seat may have consumed the same schedule slot its peer still has pending.
    const due = [inherited.dueAt, current.dueAt].filter((at): at is number =>
      at !== undefined && !runs.some(run => run.trigger === 'schedule' && run.dueAt === at));
    if (due.length) merged.dueAt = Math.min(...due);
    else delete merged.dueAt;
    const usage = [...inherited.usage ?? [], ...current.usage ?? []];
    for (const row of usage) merged.usage = addWorkUsage(merged.usage, row.day, row);
    // Keep the former settings and any usage outside the combined window without duplicating daily charges.
    const archived = { ...inherited, runs: overflow };
    delete archived.usage;
    for (const row of usage) if (!merged.usage?.some(day => day.day === row.day)) archived.usage = addWorkUsage(archived.usage, row.day, row);
    (retired.routines ??= []).push(archived);
    before = before.map(item => item === inherited ? merged : item);
  }
  const all = combine(before, incoming, item => item.id, 'routine');
  // A person may have occupied the generated name on the other seat. Only the check can move.
  const check = all.find(patrol);
  if (check) {
    let name = check.name;
    while (all.some(item => item !== check && item.name === name)) name += '*';
    if (name !== check.name) all[all.indexOf(check)] = { ...check, name };
  }
  return combine([], all, item => item.name, 'routine name');
}

function transferHistory(before: TeamInbox, after: TeamInbox, retired: TeamInbox): void {
  if (before.board) after.board = transferBoard(before.board, after.board ?? { next: 1, items: [] });
  if (before.paused) after.paused = true;
  if (before.pages) after.pages = combine(before.pages, after.pages ?? [], page => page.pageId, 'page');
  if (before.routines) after.routines = schedules(before.routines, after, retired);
  if (before.memory) {
    if (after.memory && JSON.stringify(after.memory) !== JSON.stringify(before.memory)) conflict('memory');
    after.memory = before.memory;
  }
  if (before.review) {
    const at = Math.max(before.review.at ?? -1, after.review?.at ?? -1);
    after.review = { turns: before.review.turns + (after.review?.turns ?? 0), ...(at >= 0 ? { at } : {}) };
  }
  if (before.nativeViolations) {
    const merged = [...new Map([...before.nativeViolations, ...after.nativeViolations ?? []].map(row => [row.key, row])).values()].sort((a, b) => a.at - b.at);
    after.nativeViolations = merged.slice(-BUSY_VIOLATIONS_KEPT);
    if (merged.length > BUSY_VIOLATIONS_KEPT) retired.nativeViolations = merged.slice(0, -BUSY_VIOLATIONS_KEPT);
  }
  if (before.busyViolations) {
    const starts = [...before.busyViolations, ...after.busyViolations ?? []].sort((a, b) => a - b);
    after.busyViolations = starts.slice(-BUSY_VIOLATIONS_KEPT);
    if (starts.length > BUSY_VIOLATIONS_KEPT) retired.busyViolations = starts.slice(0, -BUSY_VIOLATIONS_KEPT);
  }
  if (before.firstReplies) after.firstReplies = [...before.firstReplies, ...after.firstReplies ?? []].slice(-FIRST_REPLY_KEPT);
  if (before.reviewLog) {
    const journal = [...before.reviewLog, ...after.reviewLog ?? []];
    after.reviewLog = journal.slice(-REVIEW_LOG_KEPT);
    if (journal.length > REVIEW_LOG_KEPT) retired.reviewLog = journal.slice(0, -REVIEW_LOG_KEPT);
  }
  if (before.missions) after.missions = [...before.missions, ...after.missions ?? []];
  if (before.moves) after.moves = [...before.moves, ...after.moves ?? []];
  if (before.stops) after.stops = [...before.stops, ...after.stops ?? []];
  if (before.recent) {
    after.recent = combine(before.recent, after.recent ?? [], entry => entry.id, 'message');
    combine([], after.recent, entry => JSON.stringify([entry.from, entry.operationId]), 'sender operation');
  }
  if (before.worklog?.length) {
    const offset = before.worklog.at(-1)!.seq;
    after.worklog = [...before.worklog, ...(after.worklog ?? []).map(entry => ({ ...entry, seq: offset + entry.seq }))].slice(-WORK_LOG_KEEP);
    after.logSeen = (before.logSeen ?? 0) < offset ? before.logSeen ?? 0 : offset + (after.logSeen ?? 0);
  }
}

// The thread reads both Teams. Keep settled overflow there, and late receipts and queued inputs on the live seat.
function splitThread(old: SavedTeam, active: SavedTeam, after: TeamInbox, retired: TeamInbox): void {
  const entries = after.recent;
  if (!entries || entries.length < RECENT_KEEP || !old.inbox?.recent?.length) return;
  const pending = [old, active].map(team => {
    const ids = new Set(team.messages.filter(pendingTeamMessage).map(item => item.id));
    for (const receipt of team.deliveryReceipts ?? []) if (unresolvedTeamDelivery(receipt)) ids.add(receipt.id);
    return (id: string) => ids.has(inboxMessageId(team.id, id));
  });
  const live = new Set(entries.filter(item => pending.some(check => check(item.id))));
  if (live.size > RECENT_KEEP) conflict('too many pending message receipts');
  // Leave room for the input that can itself have opened this seat, within the two bounded windows.
  const count = Math.min(RECENT_KEEP, entries.length - live.size, entries.length - RECENT_KEEP + 1);
  const overflow = entries.filter(entry => !live.has(entry)).slice(0, count);
  if (overflow.length) retired.recent = overflow;
  after.recent = entries.filter(entry => !live.has(entry) && !overflow.includes(entry)).concat([...live]);
}

export function handoffInbox(old: SavedTeam, active: SavedTeam, now: number): void {
  const before = structuredClone(plain(old.inbox!)), after = structuredClone(plain(active.inbox!));
  if (before.pending || after.pending) conflict('placement in progress');
  // Keep the complete earlier board together when keys or parent references collide. Its parent
  // references, plan history and finished items must never resolve against the current board.
  const previousBoard = before.board && after.board && boardsConflict(before.board, after.board) ? before.board : undefined;
  const retired: TeamInbox = { botId: before.botId };
  if (previousBoard) {
    after.board!.next = Math.max(nextBoardKey(after.board!), nextBoardKey(previousBoard));
    // Two independently running boards can also have separate schedules and memories.
    // Only delivery tracking follows the queue. The old settings remain on the retired seat.
    transferHistory({ botId: before.botId, recent: before.recent }, after, retired);
  } else transferHistory(before, after, retired);
  splitThread(old, active, after, retired);
  active.inbox = after;
  const seat = active.members[0]!.id;
  for (const message of plain(old).messages) {
    if (message.status !== 'queued' || isBusyReminder(message, old.members[0]!.id)) continue;
    // Standing text is session-specific. The new seat gets its own current instructions.
    if (message.text.startsWith('[Your standing instructions · ')) continue;
    const entry = before.recent?.find(item => inboxMessageId(old.id, item.id) === message.id);
    const id = entry ? inboxMessageId(active.id, entry.id) : message.id;
    if (active.messages.some(item => item.id === id) || active.deliveryReceipts?.some(item => item.id === id)) conflict(`queued message ${id}`);
    const moved = { ...message, id, from: seat, to: seat };
    assertTeamQueueCapacity(active, moved);
    active.messages.push(moved);
  }
  const problem = savedTeamProblem(active);
  if (problem) conflict(problem);
  old.messages = old.messages.filter(message => message.status !== 'queued');
  old.inbox = { ...retired, ...(before.board?.plan ? { board: { next: before.board.next, items: [], plan: before.board.plan } } : {}) };
  if (previousBoard) {
    delete before.recent;
    old.inbox = { ...before, ...retired };
  }
  // A bounded view keeps the latest samples. Its overflow stays in the retired record.
  if (before.worklog && after.worklog?.length === WORK_LOG_KEEP) old.inbox.worklog = before.worklog;
  if (before.firstReplies && (after.firstReplies?.length ?? 0) === FIRST_REPLY_KEPT) old.inbox.firstReplies = before.firstReplies;
  old.status = 'archived';
  old.revision++; old.updatedAt = now;
  active.revision++; active.updatedAt = now;
}
