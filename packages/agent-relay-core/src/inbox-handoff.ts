/** Transfer bot-owned state in the same draft that opens the successor. Claims stay with their original receipt address. */
import { BOARD_OPEN_LIMIT, boardItemOpen, FIRST_REPLY_KEPT, WORK_LOG_KEEP, type Board, type Routine, type TeamInbox } from '@orchardworks/agent-remote-protocol';
import { plain } from './drafts.js';
import { inboxMessageId } from './message-receipts.js';
import { assertTeamQueueCapacity, savedTeamProblem, type SavedTeam } from './team-delivery.js';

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

/** A matching number on independently edited boards is not evidence of a shared item. */
function overlappingKeys(before: Board, after: Board): boolean {
  const keys = new Set([...before.items, ...before.archive ?? []].map(item => item.key));
  return [...after.items, ...after.archive ?? []].some(item => keys.has(item.key));
}

function transferBoard(before: Board, after: Board): Board {
  const items = combine(before.items, after.items, item => item.key, 'board item');
  const archive = combine(before.archive ?? [], after.archive ?? [], item => item.key, 'archived item');
  for (const item of items) if (archive.some(entry => entry.key === item.key)) conflict(`live and archived item ${item.key}`);
  if (items.filter(item => boardItemOpen(item.status)).length > BOARD_OPEN_LIMIT) conflict('too many open items');
  const next = Math.max(before.next, after.next, ...[...items, ...archive].map(item => item.key + 1));
  // The successor's plan stays current. Keep the previous text and its complete change log on the retired Team.
  const plan = after.plan ?? before.plan;
  return { next, items, ...(archive.length ? { archive } : {}), ...(plan ? { plan } : {}) };
}

// Counting a turn creates a review schedule even on a new, otherwise empty inbox. Its anchor is local to that seat.
function schedules(before: Routine[], after: Routine[]): Routine[] {
  const inherited = before.find(item => item.review);
  const fresh = after.find(item => item.review);
  if (inherited && fresh && inherited.by === 'system' && fresh.by === 'system' && fresh.runCount === 0 && !fresh.runs.length && !fresh.paused && !fresh.usage && !fresh.carry) {
    const { anchor: _anchor, dueAt, runCount: _count, runs: _runs, ...config } = fresh;
    if (Object.entries(config).every(([key, value]) => JSON.stringify(inherited[key as keyof Routine]) === JSON.stringify(value))) {
      if (!inherited.paused && dueAt !== undefined) inherited.dueAt = Math.min(inherited.dueAt ?? Infinity, dueAt);
      after = after.filter(item => item !== fresh);
    }
  }
  const all = combine(before, after, item => item.id, 'routine');
  return combine([], all, item => item.name, 'routine name');
}

function transferHistory(before: TeamInbox, after: TeamInbox): void {
  if (before.board) after.board = transferBoard(before.board, after.board ?? { next: 1, items: [] });
  if (before.paused) after.paused = true;
  if (before.pages) after.pages = combine(before.pages, after.pages ?? [], page => page.pageId, 'page');
  if (before.routines) after.routines = schedules(before.routines, after.routines ?? []);
  if (before.memory) {
    if (after.memory && JSON.stringify(after.memory) !== JSON.stringify(before.memory)) conflict('memory');
    after.memory = before.memory;
  }
  if (before.review) after.review = { ...before.review, ...after.review, turns: before.review.turns + (after.review?.turns ?? 0) };
  if (before.firstReplies) after.firstReplies = [...before.firstReplies, ...after.firstReplies ?? []].slice(-FIRST_REPLY_KEPT);
  if (before.reviewLog) after.reviewLog = [...before.reviewLog, ...after.reviewLog ?? []];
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

export function handoffInbox(old: SavedTeam, active: SavedTeam, now: number): void {
  const before = structuredClone(plain(old.inbox!)), after = structuredClone(plain(active.inbox!));
  if (before.pending || after.pending) conflict('placement in progress');
  // Keep the complete earlier board together when the same number has two owners. Its parent
  // references, plan history and finished items must never resolve against the current board.
  const previousBoard = before.board && after.board && overlappingKeys(before.board, after.board) ? before.board : undefined;
  if (previousBoard) {
    after.board!.next = Math.max(after.board!.next, previousBoard.next);
    // Two independently running boards can also have separate schedules and memories.
    // Only delivery tracking follows the queue. The old settings remain on the retired seat.
    transferHistory({ botId: before.botId, recent: before.recent }, after);
  } else transferHistory(before, after);
  active.inbox = after;
  const seat = active.members[0]!.id;
  for (const message of plain(old).messages) {
    if (message.status !== 'queued') continue;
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
  old.inbox = { botId: before.botId, ...(before.board?.plan ? { board: { next: before.board.next, items: [], plan: before.board.plan } } : {}) };
  if (previousBoard) {
    delete before.recent;
    old.inbox = before;
  }
  // A bounded view keeps the latest samples. Its overflow stays in the retired record.
  if (before.worklog && after.worklog?.length === WORK_LOG_KEEP) old.inbox.worklog = before.worklog;
  if (before.firstReplies && (after.firstReplies?.length ?? 0) === FIRST_REPLY_KEPT) old.inbox.firstReplies = before.firstReplies;
  old.status = 'archived';
  old.revision++; old.updatedAt = now;
  active.revision++; active.updatedAt = now;
}
