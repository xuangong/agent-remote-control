/**
 * A standing bot's board (bots design 6.1), kept on its inbox: items with who does them, the brief they were handed away with and
 * where they stand, and a plan note. Every write names the version it read; a stale write is applied field by field and says what it
 * overwrote. A change to an item another bot holds is told to that bot, written from the record.
 */
import { isDeepStrictEqual } from 'node:util';
import type { SavedTeam } from './team-delivery.js';
import { BOARD_ITEM_CONFLICT, type BoardObservation, BOARD_ARCHIVE_LIMIT, BOARD_BRIEF_LIMIT, BOARD_FIELDS, BOARD_ITEM_LIMIT, BOARD_KEEP_MS, BOARD_LINK_LIMIT, BOARD_OPEN_LIMIT, BOARD_PLAN_CHANGES, boardItemOpen, itemChangedText, type Board, type BoardArchivedItem, type BoardField, type BoardItem,
  type BoardLink, type BoardStatus, type TeamInbox } from '@orchardworks/agent-remote-protocol';
import type { Assistant, AssistantBrokerPorts } from './assistants.js';
import type { BotInboxes } from './inboxes.js';
import type { BotRoutines } from './routines.js';

const fail = (message: string): never => { throw new Error(message); };
type Writer = BoardItem['updatedBy'];
/** What a writer sets of one item; `assignee` is a bot id or self, resolved by the caller. A new item has no key. */
export interface ItemEdit { ifCurrent?: string; key?: number; version?: number; title?: string; status?: BoardStatus; followUp?: BoardItem['followUp']; assignee?: string; parent?: number | null; links?: BoardLink[]; brief?: string; result?: string }
export interface PlanEdit { text: string; why: string; version?: number }
/** A line the Relay queues for a bot, written from the record; `key` makes a repeated notice queue once. `held`: it waits for the receiver's next input. */
export interface ItemNotice { to: string; text: string; key: unknown[]; held?: true }
export interface Overwrite { field: BoardField | 'plan'; was: unknown; by: Writer }
export interface ItemResult { key: number; version: number; overwrote?: Overwrite[]; /** It waits for its receiver's plan, so a status of working was kept at waiting. */ awaitingPlan?: true }
export interface BoardWrite { items: ItemResult[]; plan?: { version: number; overwrote?: Overwrite[] }; notices: ItemNotice[] }

/** What an item keeps once it leaves the board finished: its key, title, how it finished, its result, its parent and when. */
function archived(item: BoardItem): BoardArchivedItem {
  return { key: item.key, title: item.title, status: item.status === 'cancelled' ? 'cancelled' : 'done', ...(item.parent !== undefined ? { parent: item.parent } : {}),
    ...(item.result ? { result: item.result } : {}), closedAt: item.closedAt ?? item.updatedAt };
}
const closed = (item: BoardItem) => item.closedAt ?? item.updatedAt;
const stale = (item: BoardItem, now: number) => !boardItemOpen(item.status) && now - closed(item) >= BOARD_KEEP_MS;
/**
 * The items that leave the board before `adding` new ones join it: the done or cancelled ones finished a week ago, and then the ones
 * finished longest ago until the new ones fit in `BOARD_ITEM_LIMIT`. An open item never leaves; a board that cannot make room says so.
 */
function leavingItems(board: Board, now: number, adding: number): BoardItem[] {
  const aged = board.items.filter(item => stale(item, now));
  const over = board.items.length - aged.length + adding - BOARD_ITEM_LIMIT;
  if (over <= 0) return aged;
  const finished = board.items.filter(item => !boardItemOpen(item.status) && !aged.includes(item)).sort((a, b) => closed(a) - closed(b));
  if (finished.length < over) fail(`Your board holds ${board.items.length} items, at most ${BOARD_ITEM_LIMIT}, and only ${finished.length} of them are done or cancelled to archive for ${adding} new ones; finish or cancel ${over - finished.length} first.`);
  return [...aged, ...finished.slice(0, over)];
}
/**
 * Moves the leaving items to the board's archive, in the same change as the write they make room for, so a refused write moves nothing.
 * The archive keeps the `BOARD_ARCHIVE_LIMIT` items that left last, oldest first.
 */
function prune(board: Board, now: number, adding = 0): void {
  const leaving = leavingItems(board, now, adding);
  if (!leaving.length) return;
  board.items = board.items.filter(item => !leaving.includes(item));
  board.archive = [...board.archive ?? [], ...leaving.sort((a, b) => closed(a) - closed(b)).map(archived)].slice(-BOARD_ARCHIVE_LIMIT);
}
/** What a bot's archive reads now: the items that left its board, and those finished a week ago that leave it at its next write. */
export function archiveView(board: Board | undefined, now: number): BoardArchivedItem[] {
  return [...board?.archive ?? [], ...(board?.items ?? []).filter(item => stale(item, now)).sort((a, b) => closed(a) - closed(b)).map(archived)];
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/** The links that say where an item's assignee works: they belong to the assignee of the moment. */
const PLACE_KINDS: ReadonlySet<BoardLink['kind']> = new Set(['host', 'folder']);
/** The board of an inbox, created empty, with the items that leave it for `adding` new ones moved to its archive. */
function boardOf(box: TeamInbox, now: number, adding: number): Board {
  const board = box.board ??= { next: 1, items: [] };
  prune(board, now, adding);
  return board;
}
/** How many items a write creates: the edits that name no key. */
const newItems = (edits: readonly ItemEdit[] | undefined) => (edits ?? []).filter(edit => edit.key === undefined).length;
const openCount = (board: Board) => board.items.filter(item => boardItemOpen(item.status)).length;
function itemOf(board: Board, key: number): BoardItem {
  const item = board.items.find(entry => entry.key === key);
  if (item) return item;
  const gone = board.archive?.find(entry => entry.key === key);
  return fail(gone ? `Item ${key} is ${gone.status} and in the board's archive, where it stays as it is; read it with board item ${key}, or create a new item for more work.` : `No item ${key} on the board; read it with board.`);
}
const view = (item: BoardItem, field: BoardField): unknown => field === 'parent' ? item.parent ?? null : item[field] ?? null;

/** Sets the fields of an edit that differ from the item, as one write: the version and who and when. Returns the fields it changed. */
function apply(item: BoardItem, edit: ItemEdit, by: Writer, now: number): BoardField[] {
  const changed: BoardField[] = [];
  for (const field of BOARD_FIELDS) {
    const value = edit[field];
    if (value === undefined || same(value, view(item, field))) continue;
    if (field === 'parent' && value === null) delete item.parent; else (item as Record<string, unknown>)[field] = value;
    changed.push(field);
  }
  if (!changed.length) return changed;
  item.version++; item.updatedBy = by; item.updatedAt = now;
  for (const field of changed) item.changedAt[field] = item.version;
  if (boardItemOpen(item.status)) delete item.closedAt; else item.closedAt ??= now;
  return changed;
}
/** The parent an item names is on the board or in its archive, and the item is not its own ancestor; an ancestor the archive no longer keeps ends the line. */
function checkParent(board: Board, key: number, parent: number | null | undefined): void {
  if (parent === undefined || parent === null) return;
  const entry = (at: number) => board.items.find(item => item.key === at) ?? board.archive?.find(item => item.key === at);
  if (!entry(parent)) fail(`No item ${parent} on the board; read it with board.`);
  for (let at: number | undefined = parent; at !== undefined; at = entry(at)?.parent) if (at === key) fail('An item cannot be its own ancestor.');
}
/** What the old assignee of an item reads, once, when the item moves on. */
const NO_LONGER_YOURS = 'no longer yours';
/**
 * What the item's assignee reads about a change, and what its old assignee does when the item moves on. An assignment, a move and a
 * cancellation wake the assignee; a new title or brief its bot wrote waits for the assignee's next input, and a result tells it nothing.
 */
function notices(board: string, before: Pick<BoardItem, 'title' | 'assignee' | 'status' | 'brief'> | undefined, item: BoardItem, by: Writer): ItemNotice[] {
  const told = (to: string, what: string, held?: boolean): ItemNotice => ({ to, text: itemChangedText({ title: item.title, what }), key: ['item-notice', board, item.key, item.version, to], ...(held ? { held: true as const } : {}) });
  const out: ItemNotice[] = [];
  if (before && before.assignee !== item.assignee && before.assignee !== 'self') out.push(told(before.assignee, NO_LONGER_YOURS));
  // An item the bot holds itself is silent for the bot's own edits (it knows what it wrote); the person's edits tell the owner.
  if (item.assignee === 'self') {
    if (by !== 'person') return out;
    const own = before?.assignee === 'self' ? before : undefined;
    const what = !own ? ['assigned to you'] : [...own.title !== item.title ? [`retitled to "${item.title}"`] : [], ...own.brief !== item.brief ? ['brief changed'] : [],
      ...own.status !== item.status ? [`status is now ${item.status}`] : []];
    if (what.length) out.push(told(board, what.join('; ')));
    return out;
  }
  // The assignee is told which item and what it asks, so it need not read the board first.
  if (!before || before.assignee !== item.assignee) {
    out.push({ to: item.assignee, text: itemChangedText({ title: item.title, what: 'assigned to you', key: item.key, ...(item.brief ? { brief: item.brief } : {}) }), key: ['item-notice', board, item.key, item.version, item.assignee] });
    return out;
  }
  const cancelled = before.status !== item.status && item.status === 'cancelled';
  const what = [...before.title !== item.title ? [`retitled to "${item.title}"`] : [], ...before.brief !== item.brief ? ['brief changed'] : [], ...cancelled ? ['cancelled'] : []];
  if (what.length) out.push(told(item.assignee, what.join('; '), !cancelled && by !== 'person'));
  return out;
}
const snapshot = (item: BoardItem) => ({ title: item.title, assignee: item.assignee, status: item.status, brief: item.brief });
/**
 * The receiver's plan is required (operating model 2.6): an item handed to another bot or a sub-session waits for the receiver's plan,
 * and until it arrives it is waiting, never working. Kept after every write that can hand an item over or set its status.
 */
function holdForPlan(item: BoardItem, handedOver: boolean, statusWritten: boolean): void {
  if (item.assignee === 'self' || !boardItemOpen(item.status)) { delete item.awaitingPlan; return; }
  // What the item becomes once the plan arrives: what its writer set now, or what it was meant to be when it was handed over.
  if (handedOver || item.awaitingPlan && statusWritten) item.awaitingPlan = item.status === 'waiting' ? 'waiting' : 'working';
  if (item.awaitingPlan) item.status = 'waiting';
}

/**
 * Writes items and the plan of one board in a change. `own`: the writer is a sub-session of the board's bot, which writes the status, links
 * and result of the items it owns (the ones assigned to its id) and may leave out the version, being the only writer of them.
 */
export function writeBoard(box: TeamInbox, edits: readonly ItemEdit[] | undefined, plan: PlanEdit | undefined, by: Writer, now: number, own?: string): BoardWrite {
  // The new items need their places: the items leaving for them go to the archive first, in this same change (bot-board.md K1).
  const board = boardOf(box, now, newItems(edits)), written: ItemResult[] = [], told: ItemNotice[] = [], owner = box.botId;
  for (const edit of edits ?? []) {
    if (own !== undefined) {
      if (edit.key === undefined || board.items.find(entry => entry.key === edit.key)?.assignee !== own) fail('A sub-session writes the items it owns, and no other.');
      if (edit.followUp !== undefined || edit.title !== undefined || edit.assignee !== undefined || edit.parent !== undefined || edit.brief !== undefined) fail('A sub-session writes only the status, links and result of its items.');
    }
    if (edit.key === undefined) {
      const title = edit.title ?? fail('A new item needs a title.');
      if (edit.version !== undefined) fail('A new item names no version; name a key to change one.');
      if (openCount(board) >= BOARD_OPEN_LIMIT && boardItemOpen(edit.status ?? 'open')) fail(`Your board holds ${BOARD_OPEN_LIMIT} open items; finish or cancel one first.`);
      const key = board.next++;
      checkParent(board, key, edit.parent);
      const item: BoardItem = { key, title, status: 'open', assignee: 'self', links: [], version: 1, changedAt: {}, updatedBy: by, updatedAt: now };
      board.items.push(item);
      apply(item, { ...edit, version: undefined }, by, now);
      // Persist the default at creation. Reading an older board must never enlist parked items.
      if (item.assignee === 'self' && boardItemOpen(item.status)) item.followUp ??= 'owner';
      holdForPlan(item, item.assignee !== 'self', true);
      // The item is one write whatever fields it had.
      item.version = 1; item.changedAt = {};
      written.push({ key, version: 1 }); told.push(...notices(owner, undefined, item, by));
      continue;
    }
    const item = itemOf(board, edit.key!);
    const read = edit.version ?? (own !== undefined ? item.version : fail(`Name the version of item ${item.key} you read (it is ${item.version} now).`));
    const before = snapshot(item), reopening = !boardItemOpen(item.status) && edit.status !== undefined && boardItemOpen(edit.status);
    if (reopening && openCount(board) >= BOARD_OPEN_LIMIT) fail(`Your board holds ${BOARD_OPEN_LIMIT} open items; finish or cancel one first.`);
    checkParent(board, item.key, edit.parent);
    // A write based on an older version replaces what changed since by field, and says so.
    const overwrote = read < item.version
      ? BOARD_FIELDS.filter(field => edit[field] !== undefined && (item.changedAt[field] ?? 0) > read && !same(edit[field], view(item, field))).map((field): Overwrite => ({ field, was: view(item, field), by: item.updatedBy }))
      : [];
    // An item that moves to another assignee leaves the old one's place behind, unless the write sets the links itself.
    const moving = edit.assignee !== undefined && edit.assignee !== item.assignee && edit.links === undefined;
    apply(item, moving ? { ...edit, links: item.links.filter(link => !PLACE_KINDS.has(link.kind)) } : edit, by, now);
    holdForPlan(item, before.assignee !== item.assignee && item.assignee !== 'self', edit.status !== undefined);
    written.push({ key: item.key, version: item.version, ...(overwrote.length ? { overwrote } : {}), ...(item.awaitingPlan ? { awaitingPlan: true as const } : {}) });
    told.push(...notices(owner, before, item, by));
  }
  let planned: BoardWrite['plan'];
  if (plan) {
    const current = board.plan, read = plan.version ?? 0;
    const overwrote: Overwrite[] = current && read < current.version && current.text !== plan.text ? [{ field: 'plan', was: current.text, by: current.changes.at(-1)?.by ?? by }] : [];
    const changes = [...current?.changes ?? [], { at: now, by, why: plan.why }].slice(-BOARD_PLAN_CHANGES);
    board.plan = { text: plan.text, version: (current?.version ?? 0) + 1, changes };
    planned = { version: board.plan.version, ...(overwrote.length ? { overwrote } : {}) };
    if (by === 'person') told.push({ to: owner, text: itemChangedText({ title: 'Plan note', what: `changed: ${plan.why}` }), key: ['item-notice', owner, 'plan', board.plan.version, owner] });
  }
  return { items: written, ...(planned ? { plan: planned } : {}), notices: told };
}

/**
 * The assignee and brief an item takes when work is handed away with it (create_bot or message naming it): the item is working while
 * its assignee does it. The brief is the first one the assignee got, so a follow-up leaves it. Returns what to tell the former assignee.
 */
export function assignItem(box: TeamInbox, key: number, assignee: string, brief: string, by: Writer, now: number, places: readonly BoardLink[] = []): ItemNotice[] {
  const board = box.board ??= { next: 1, items: [] }, item = board.items.find(entry => entry.key === key);
  if (!item) return [];
  const before = snapshot(item), moved = before.assignee !== assignee;
  // Where the assignee works is added to the item's links when there is room for it; the place of an assignee the item moved away from goes.
  const kept = moved ? item.links.filter(link => !PLACE_KINDS.has(link.kind)) : item.links;
  const links = [...kept, ...places.filter(place => !kept.some(link => link.kind === place.kind && link.value === place.value))].slice(0, BOARD_LINK_LIMIT);
  const edit: ItemEdit = { assignee, ...moved || !item.brief ? { brief: brief.slice(0, BOARD_BRIEF_LIMIT) } : {}, ...item.status === 'open' ? { status: 'working' as const } : {}, ...same(links, item.links) ? {} : { links } };
  if (moved) delete item.report;
  apply(item, edit, by, now);
  holdForPlan(item, moved && assignee !== 'self', false);
  return before.assignee !== 'self' && moved ? [{ to: before.assignee, text: itemChangedText({ title: item.title, what: NO_LONGER_YOURS }), key: ['item-notice', box.botId, key, item.version, before.assignee] }] : [];
}
/** The open item an assignee holds: the one named, or the only one it holds. */
export function heldItem(board: Board | undefined, assignee: string, key: number | undefined): BoardItem | undefined {
  const mine = (board?.items ?? []).filter(item => item.assignee === assignee && boardItemOpen(item.status));
  return key !== undefined ? mine.find(item => item.key === key) : mine.length === 1 ? mine[0] : undefined;
}
/** What a report of one status does to the item whose assignee made it, when the assignee is the chief's own temporary bot. */
const reported: Record<string, { status: BoardStatus; result?: true } | undefined> = { progress: { status: 'working' }, needs_input: { status: 'waiting' }, done: { status: 'done', result: true }, failed: { status: 'open' } };
/**
 * An assignee reported on its item: the line is its latest report, written from the record. The status and the result follow only
 * when `worker` (the assignee is the temporary bot created for the item, the chief's own worker); a standing bot's chief decides.
 * The item is the one named, or the only open one the assignee holds.
 */
export function reportItem(box: TeamInbox, assignee: string, key: number | undefined, status: string | undefined, text: string, worker: boolean, now: number): BoardItem | undefined {
  const item = heldItem(box.board, assignee, key);
  if (!item) return undefined;
  item.report = `${status === 'failed' ? 'Failed: ' : ''}${text}`.slice(0, 300);
  // The assignee's first word on the item is its plan: the item now counts as working.
  const planned = item.awaitingPlan;
  delete item.awaitingPlan;
  const next = worker && status ? reported[status] : planned && planned !== item.status ? { status: planned } : undefined;
  const changed = next ? apply(item, { status: next.status, ...'result' in next && next.result ? { result: text.slice(0, 300) } : {} }, assignee, now) : [];
  // The report is a write of its own when it changes nothing else.
  if (!changed.length) { item.version++; item.updatedBy = assignee; item.updatedAt = now; }
  return item;
}

/** The board's calls on the inbox of a standing bot. */
export class BotBoard {
  constructor(private readonly broker: AssistantBrokerPorts, private readonly inboxes: BotInboxes, private readonly work: BotRoutines) {}
  private async change<T>(bot: Assistant, update: (box: TeamInbox, now: number) => T): Promise<T> {
    const value = await this.broker.change(teams => this.changeIn(teams, bot, update));
    this.work.arm();
    return value;
  }
  private changeIn<T>(teams: SavedTeam[], bot: Assistant, update: (box: TeamInbox, now: number) => T): T {
    const now = this.broker.ports.now(), inbox = this.inboxes.prepare(teams, bot, now) ?? fail('Team capacity reached.');
    const result = update(inbox.inbox!, now);
    this.work.syncWorkRoutine(inbox, now);
    inbox.revision++; inbox.updatedAt = now;
    return result;
  }
  /** Reserve the bot and hand it the item in the same change. Replaying a reservation must not undo a later handoff. */
  assignRecruit(teams: SavedTeam[], chief: Assistant, key: number, botId: string, name: string, brief: string): ItemNotice[] {
    return this.changeIn(teams, chief, (box, now) => assignItem(box, key, botId, brief, chief.key, now, [{ kind: 'bot', value: name.slice(0, 300) }]));
  }
  /** The bot's board as it stands, without the finished items of a week ago, which read as archived, and without its archive. */
  read(bot: Assistant): Board | undefined {
    const board = this.inboxes.current(this.broker.ports.read(), bot)?.inbox?.board, now = this.broker.ports.now();
    if (!board) return undefined;
    const { archive: _archive, ...rest } = board;
    return { ...rest, items: board.items.filter(item => !stale(item, now)) };
  }
  /** The finished items that left the bot's board, or leave it at its next write, oldest first. */
  archive(bot: Assistant): BoardArchivedItem[] {
    return archiveView(this.inboxes.current(this.broker.ports.read(), bot)?.inbox?.board, this.broker.ports.now());
  }
  write(bot: Assistant, edits: readonly ItemEdit[] | undefined, plan: PlanEdit | undefined, by: Writer, own?: string): Promise<BoardWrite> {
    const guarded = edits?.find(edit => edit.ifCurrent !== undefined);
    if (guarded) {
      if (edits?.length !== 1 || plan || own || by !== bot.key || guarded.key === undefined || guarded.version === undefined)
        fail('A conditional write requires one item with key and version from your own main session, without a plan.');
      return this.writeCurrent(bot, guarded);
    }
    return this.change(bot, (box, now) => writeBoard(box, edits, plan, by, now, own));
  }
  writeObserved(bot: Assistant, edits: readonly ItemEdit[], plan: PlanEdit | undefined, observed: BoardObservation): Promise<BoardWrite> {
    const edit = edits[0];
    if (!edit || edits.length !== 1 || plan || edit.key !== observed.item.key || edit.version !== observed.item.version)
      return fail(BOARD_ITEM_CONFLICT);
    return this.writeCurrent(bot, edit, observed);
  }
  /** Check before preparing an inbox: a stale writer must never trigger a handoff or create a seat. */
  private async writeCurrent(bot: Assistant, edit: ItemEdit, observed?: BoardObservation): Promise<BoardWrite> {
    const written = await this.broker.change(teams => {
      const now = this.broker.ports.now(), team = this.inboxes.current(teams, bot);
      const box = team?.inbox, item = box?.board?.items.find(entry => entry.key === edit.key);
      if (!team || !box || !item || stale(item, now) || item.version !== edit.version) return fail(BOARD_ITEM_CONFLICT);
      const condition = this.inboxes.boardCondition(teams, bot, item.key);
      if (!condition) return fail(BOARD_ITEM_CONFLICT);
      if (observed) {
        const seat = team.members[0]!;
        if (team.id !== observed.teamId || seat.id !== observed.seatId || seat.hostId !== observed.hostId ||
          seat.providerId !== observed.providerId || seat.nativeSessionId !== observed.nativeSessionId ||
          (box.board?.plan?.version ?? 0) !== observed.planVersion || !isDeepStrictEqual(item, observed.item))
          return fail(BOARD_ITEM_CONFLICT);
      } else if (condition !== edit.ifCurrent) return fail(BOARD_ITEM_CONFLICT);
      const result = writeBoard(box, [edit], undefined, observed ? 'person' : bot.key, now);
      this.work.syncWorkRoutine(team, now);
      team.revision++; team.updatedAt = now;
      return result;
    });
    this.work.arm();
    return written;
  }
  /** Work handed away names its item: the item records the assignee and the brief. */
  assign(bot: Assistant, key: number, assignee: string, brief: string, by: Writer, places: readonly BoardLink[] = []): Promise<ItemNotice[]> {
    return this.change(bot, (box, now) => assignItem(box, key, assignee, brief, by, now, places));
  }
  /** A sub-session's result is the latest report of every open item it owns; the status stays with its owner to change. */
  reportOwned(teams: SavedTeam[], bot: Assistant, owner: string, text: string): boolean {
    // A result with no board assignment must not prepare an inbox or send standing instructions.
    const inbox = this.inboxes.current(teams, bot), box = inbox?.inbox;
    const items = box?.board?.items.filter(entry => entry.assignee === owner && boardItemOpen(entry.status));
    if (!inbox || !box || !items?.length) return false;
    const now = this.broker.ports.now();
    for (const item of items) reportItem(box, owner, item.key, undefined, text, false, now);
    this.work.syncWorkRoutine(inbox, now);
    inbox.revision++; inbox.updatedAt = now;
    return true;
  }
  /** The assignee of an item that waits for its plan wrote about it (a message naming it, or a sub-session's update): that is its plan. */
  async planned(bot: Assistant, assignee: string, key: number | undefined, text: string): Promise<void> {
    if (!heldItem(this.read(bot), assignee, key)?.awaitingPlan) return;
    await this.change(bot, (box, now) => { reportItem(box, assignee, key, undefined, text, false, now); });
  }
  report(bot: Assistant, assignee: string, key: number | undefined, status: string | undefined, text: string, worker: boolean): Promise<void> {
    return this.change(bot, (box, now) => { reportItem(box, assignee, key, status, text, worker, now); });
  }
}
