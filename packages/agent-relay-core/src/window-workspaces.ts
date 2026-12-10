import { createHash } from 'node:crypto';
import {
  decodeWorkspaceWindow, hasWindowAppearance, isWindowBots, isWindowDeleteRequest, isWindowGroup, isWindowGroupCreateRequest, isWindowGroupMutation,
  isWindowMergeRequest, isWindowOperationResult, isWindowPresentation, isWindowSessionBinding, isWindowSplitRequest, isWindowTransferRequest,
  applyGroupOperation, duplicateBot, groupBotViews, mergeGroups, pruneBotDetails, splitGroup, transferBot, withKnownParents, WindowGroupError,
  WINDOW_OPERATION_RETENTION_MS,
  type WindowBots, type WindowDeleteRequest, type WindowGroup, type WindowGroupCreateRequest, type WindowGroupMutation,
  type WindowOperationResult, type WindowPresentation, type WindowSessionBinding, type WorkspaceWindow,
} from '@orchardworks/agent-remote-protocol';
import type { RelayState, HostedRelayState } from './state.js';
import { botIdsByView, mergeBots, readStoredBots, reconcileBots, teamMembers } from './bot-store.js';

export interface SavedWindowReceipt { fingerprint: string; result: WindowOperationResult }
export interface SavedWorkspaceWindow {
  subject: string; id: string; window?: WorkspaceWindow; deleted?: true; generation: number;
  /** The session the owner asked to arrange this Window; agents act on Windows as the owner, through the command line. */
  manager?: { session: WindowSessionBinding; generation: number };
  /** The group's section in Bot mode, kept beside the Window document so older clients still decode every Window. */
  bots?: WindowBots;
  /** Present when the group is not shown as a Window. */
  presentation?: WindowPresentation;
  receipts: SavedWindowReceipt[];
}
export type WindowPrincipal = { subject: string; authorize?: () => boolean };
export class WindowServiceError extends Error { constructor(public status: number, public code: string, message: string) { super(message); } }
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const fail = (status: number, code: string, message: string): never => { throw new WindowServiceError(status, code, message); };
/** Bound service inputs before RelayState clones its durable snapshot. */
function assertInputSize(value: unknown): void {
  let remaining = 300000; const seen = new Set<object>();
  const charge = (input: unknown): void => {
    remaining -= 2;
    if (typeof input === 'string') remaining -= Buffer.byteLength(input, 'utf8');
    else if (input && typeof input === 'object') {
      if (seen.has(input)) fail(400, 'invalid_json', 'Window input must be acyclic JSON.');
      seen.add(input);
      for (const key of Object.keys(input)) { remaining -= Buffer.byteLength(key, 'utf8') + 3; if (remaining < 0) break; charge((input as Record<string, unknown>)[key]); }
      seen.delete(input);
    } else remaining -= 24;
    if (remaining < 0) fail(413, 'body_too_large', 'Window request is too large.');
  };
  charge(value);
}
function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical((value as Record<string, unknown>)[key])).join(',') + '}';
  return JSON.stringify(value);
}
/** The group a stored row holds, without details left for views that are no longer bots; only for rows that are not deleted. */
export function windowGroup(row: SavedWorkspaceWindow): WindowGroup {
  return pruneBotDetails({ window: row.window!, ...(row.bots ? { bots: readStoredBots(row.bots) as WindowBots } : {}), ...(row.presentation ? { presentation: row.presentation } : {}) });
}
function store(row: SavedWorkspaceWindow, group: WindowGroup) {
  row.window = group.window;
  if (group.bots) row.bots = group.bots; else delete row.bots;
  if (group.presentation) row.presentation = group.presentation; else delete row.presentation;
}
/** A deleted row keeps only its identity, generation and receipts. */
function deleteRow(row: SavedWorkspaceWindow) { delete row.window; delete row.bots; delete row.presentation; row.deleted = true; }
export function validWindowState(value: unknown): value is SavedWorkspaceWindow[] {
  if (!Array.isArray(value) || value.length > 10000) return false;
  const ids = new Set<string>();
  return value.every(row => {
    if (!row || typeof row.subject !== 'string' || !row.subject || typeof row.id !== 'string' || !row.id || !Number.isSafeInteger(row.generation) || row.generation < 0
      || (row.deleted !== true && !decodeWorkspaceWindow(row.window)) || (row.window && row.window.id !== row.id) || (row.deleted && row.window)
      || !Array.isArray(row.receipts) || row.receipts.length > 4096) return false;
    const key = JSON.stringify([row.subject, row.id]); if (ids.has(key)) return false; ids.add(key);
    if (row.manager && (row.manager.generation !== row.generation || !isWindowSessionBinding(row.manager.session))) return false;
    // An older Worker keeps these fields without knowing them: a row it deleted may still carry them, and its edits may leave details
    // for views that are no longer bots. Both are inert, so only a live row's group is checked, without such details.
    // The shape checks come first because pruning assumes a well-formed `bots`.
    if (!row.deleted && (row.bots !== undefined || row.presentation !== undefined)
      && ((row.bots !== undefined && !isWindowBots(readStoredBots(row.bots))) || (row.presentation !== undefined && !isWindowPresentation(row.presentation))
        || !isWindowGroup(windowGroup({ ...row, window: decodeWorkspaceWindow(row.window) })))) return false;
    const operations = new Set<string>();
    return row.receipts.every((receipt: SavedWindowReceipt) => {
      if (!/^[a-f0-9]{64}$/.test(receipt.fingerprint) || !isWindowOperationResult(receipt.result) || Object.keys(receipt).some(key => !['fingerprint', 'result'].includes(key)) || operations.has(receipt.result.operationId)) return false;
      operations.add(receipt.result.operationId); return true;
    });
  });
}
/**
 * `parentOf` answers the parent session the Relay has recorded for a session, when it is a child. A view of such a session
 * carries that parent in every group the service reads or writes, so a subagent is never a bot, whatever a client sent. `workParentOf`
 * answers the bot session a session is a sub-session of; its views carry that bot the same way, so a sub-session is never a bot either.
 */
export function createWindowWorkspaces(state: RelayState, canReadSession: (subject: string, binding: WindowSessionBinding) => boolean, now = Date.now,
  parentOf: (binding: WindowSessionBinding) => string | undefined = () => undefined,
  workParentOf: (binding: WindowSessionBinding) => WindowSessionBinding['subSessionOf'] = () => undefined) {
  const adopt = (group: WindowGroup) => withKnownParents(group, parentOf, workParentOf);
  const save = (row: SavedWorkspaceWindow, group: WindowGroup) => store(row, adopt(group));
  const waiters = new Map<string, Set<() => void>>(); let closed = false;
  /** A row as pages read it, merged with the bot records of the same snapshot (bots design 2.1). */
  const shown = (snapshot: HostedRelayState, row: SavedWorkspaceWindow) => adopt(mergeBots(row.subject, windowGroup(row), snapshot.bots ?? []));
  /** What a response says about one stored group: nothing once it is deleted. */
  const described = (snapshot: HostedRelayState, row: SavedWorkspaceWindow) => row.window ? shown(snapshot, row) : {};
  /** After a change to an account's rows: bring its bot records in line. */
  const reconcile = (draft: HostedRelayState, subject: string, changed: readonly string[], before: ReadonlyMap<string, string>) =>
    reconcileBots(subject, draft.workspaceWindows ??= [], draft.bots ??= [], new Set(changed), before, now());
  function rowFor(snapshot: HostedRelayState, principal: WindowPrincipal, id: string, allowDeleted = false) {
    if (closed || principal.authorize?.() === false) fail(401, 'unauthorized', 'Authorization is unavailable.');
    const row = snapshot.workspaceWindows?.find(row => row.id === id && row.subject === principal.subject);
    if (!row || (!allowDeleted && row.deleted)) fail(404, 'window_not_found', 'Window is unavailable.');
    return row!;
  }
  function bindings(subject: string, window: WorkspaceWindow) {
    if (window.views.some(view => view.binding && !canReadSession(subject, view.binding))) fail(403, 'session_forbidden', 'A referenced session is unavailable.');
  }
  /**
   * Moves a bot's view and the views of its whole team (the bots it recruited, at any depth) from one group to another: a chief and
   * its team are always in one group. A bot that is on another bot's team moves only with that chief, so a move of it alone is refused.
   */
  function moveWithTeam(draft: HostedRelayState, source: SavedWorkspaceWindow, target: SavedWorkspaceWindow, viewId: string, options: { member?: boolean } = {}) {
    const from = shown(draft, source), details = from.bots?.members[viewId];
    const record = details?.botId ? draft.bots?.find(bot => bot.subject === source.subject && bot.botId === details.botId) : undefined;
    if (record?.chief.kind === 'bot' && !options.member) {
      const chiefId = record.chief.botId, chief = draft.bots?.find(bot => bot.subject === source.subject && bot.botId === chiefId);
      fail(409, 'team_member_moves_with_chief', `${details?.name ?? 'This bot'} is on ${chief?.name ?? 'its chief'}'s team and moves with it. Move ${chief?.name ?? 'its chief'} instead.`);
    }
    const team = new Set(record ? teamMembers(draft.bots ?? [], source.subject, record.botId).map(bot => bot.botId) : []);
    const ids = Object.entries(from.bots?.members ?? {}).filter(([id, member]) => id !== viewId && member.botId && team.has(member.botId)).map(([id]) => id);
    let moved = { source: from, target: shown(draft, target) };
    for (const id of [viewId, ...ids]) if (moved.source.window.views.some(item => item.id === id)) moved = transferBot(moved.source, moved.target, id);
    return moved;
  }
  /** Rule 5 for the groups a change replaces (by ID; null removes one): none of their bots may be a bot elsewhere. */
  function uniqueBots(subject: string, changed: ReadonlyMap<string, WindowGroup | null>) {
    const groups = [...changed.values()].filter((group): group is WindowGroup => group !== null).map(adopt);
    if (!groups.some(group => groupBotViews(group).length)) return;
    // The committed rows: the ones this change replaces are left out by ID, so the draft is not needed.
    const unchanged = (state.read().workspaceWindows ?? []).filter(row => row.subject === subject && !row.deleted && !changed.has(row.id)).map(windowGroup);
    const duplicate = duplicateBot(unchanged, groups);
    if (duplicate) fail(409, 'bot_session_taken', `This session is already a bot in "${duplicate.group.window.title}".`);
  }
  /** A refusal's code: service and group rules name theirs; other layout errors stay generic, as before. */
  function failure(error: unknown): { code: string; message: string } {
    if (!(error instanceof Error)) throw error;
    return { code: error instanceof WindowServiceError || error instanceof WindowGroupError ? error.code : 'invalid_operation', message: error.message };
  }
  function notify(subject: string, id: string) { for (const wake of waiters.get(JSON.stringify([subject, id])) ?? []) wake(); }
  function time(issuedAt: number) { if (issuedAt <= now() - WINDOW_OPERATION_RETENTION_MS || issuedAt > now() + 60_000) fail(410, 'operation_expired', 'Operation issuance time is outside retention.'); }
  function settle(snapshot: HostedRelayState, row: SavedWorkspaceWindow, input: WindowGroupCreateRequest | WindowGroupMutation | WindowDeleteRequest, apply: () => void) {
    const fingerprint = hash(canonical(input)); const previous = row.receipts.find(item => item.result.operationId === input.operationId);
    if (previous && previous.result.expiresAt > now()) {
      if (previous.fingerprint !== fingerprint) fail(409, 'operation_conflict', 'Operation ID was used with different input.');
      return { result: previous.result, ...described(snapshot, row) };
    }
    time(input.issuedAt);
    if (previous) fail(410, 'operation_expired', 'Operation result expired.');
    row.receipts = row.receipts.filter(item => item.result.expiresAt > now());
    if (row.receipts.length >= 4096) fail(429, 'receipt_capacity', 'Window operation retention capacity reached.');
    let code: string | undefined; let message: string | undefined;
    try { apply(); } catch (error) { ({ code, message } = failure(error)); }
    const result: WindowOperationResult = { operationId: input.operationId, status: code ? 'rejected' : 'committed', revision: row.window?.revision ?? ('baseRevision' in input ? input.baseRevision + (code ? 0 : 1) : 0), committedAt: now(), expiresAt: now() + WINDOW_OPERATION_RETENTION_MS, ...(code ? { code, message } : {}) };
    row.receipts.push({ fingerprint, result });
    return { result, ...described(snapshot, row) };
  }
  /** Settles one operation that changes several groups and leaves the same receipt on each; `list` is read again after the change. */
  function settleAcross(snapshot: HostedRelayState, kind: 'merge' | 'split' | 'transfer', id: string, list: () => SavedWorkspaceWindow[], input: { operationId: string; issuedAt: number }, apply: () => void) {
    // A request may name one group twice; it still gets one receipt.
    const rows = () => [...new Set(list())];
    const groupsOf = (rows: SavedWorkspaceWindow[]) => Object.fromEntries(rows.map(row => [row.id, row.window ? shown(snapshot, row) : null]));
    // A receipt answers only the same request: the same operation, sent to the same group, with the same body.
    const fingerprint = hash(canonical({ kind, id, input }));
    const previous = rows().flatMap(row => row.receipts).find(item => item.result.operationId === input.operationId);
    if (previous && previous.result.expiresAt > now()) {
      if (previous.fingerprint !== fingerprint) fail(409, 'operation_conflict', 'Operation ID was used with different input.');
      return { result: previous.result, groups: groupsOf(rows()) };
    }
    time(input.issuedAt);
    if (previous) fail(410, 'operation_expired', 'Operation result expired.');
    for (const row of rows()) {
      row.receipts = row.receipts.filter(item => item.result.expiresAt > now());
      if (row.receipts.length >= 4096) fail(429, 'receipt_capacity', 'Window operation retention capacity reached.');
    }
    let code: string | undefined; let message: string | undefined;
    // `apply` checks everything before it changes any row, so a refusal leaves every group as it was.
    try { apply(); } catch (error) { ({ code, message } = failure(error)); }
    // The revision is that of the group the request was sent to, which is listed first.
    const result: WindowOperationResult = { operationId: input.operationId, status: code ? 'rejected' : 'committed', revision: rows()[0]?.window?.revision ?? 0,
      committedAt: now(), expiresAt: now() + WINDOW_OPERATION_RETENTION_MS, ...(code ? { code, message } : {}) };
    for (const row of rows()) row.receipts.push({ fingerprint, result });
    return { result, groups: groupsOf(rows()) };
  }
  function replayLegacy(principal: WindowPrincipal, id: string | undefined, input: unknown) {
    if (!id || !input || typeof input !== 'object' || typeof (input as { operationId?: unknown }).operationId !== 'string') fail(400, 'invalid_operation', 'A valid Window operation is required.');
    const row = rowFor(state.read(), principal, id!, true);
    const receipt = row.receipts.find(receipt => receipt.result.operationId === (input as { operationId: string }).operationId);
    if (!receipt) fail(400, 'invalid_operation', 'Legacy Window requests may only resolve an existing operation.');
    if (receipt!.fingerprint !== hash(canonical(input))) fail(409, 'operation_conflict', 'Operation ID was used with different input.');
    if (receipt!.result.expiresAt <= now()) fail(410, 'operation_expired', 'Operation result expired.');
    return { result: structuredClone(receipt!.result), ...(row.window ? { window: structuredClone(row.window) } : {}) };
  }
  return {
    /** The revision of each group of an account, read without copying them: the catalog feed compares them on every commit. */
    revisions(subject: string): Map<string, number> {
      return new Map((state.read().workspaceWindows ?? []).filter(row => row.subject === subject && !row.deleted && row.window).map(row => [row.id, row.window!.revision]));
    },
    list(principal: WindowPrincipal) {
      if (principal.authorize?.() === false) fail(401, 'unauthorized', 'Authorization is unavailable.');
      const groups = (state.read().workspaceWindows ?? []).filter(row => row.subject === principal.subject && !row.deleted).map(row => structuredClone(shown(state.read(), row)));
      // Older pages read only `windows`; a group that is only a section stays out of it.
      return { windows: groups.filter(hasWindowAppearance).map(group => group.window), groups };
    },
    inspect(principal: WindowPrincipal, id: string) { const row = rowFor(state.read(), principal, id); return { ...structuredClone(shown(state.read(), row)), ...(row.manager ? { manager: { session: structuredClone(row.manager.session), generation: row.manager.generation } } : {}) }; },
    async create(principal: WindowPrincipal, input: unknown) {
      assertInputSize(input);
      // A plain Window creation is a group creation without a section.
      if (!isWindowGroupCreateRequest(input)) return replayLegacy(principal, (input as { window?: { id?: string } })?.window?.id, input);
      const group: WindowGroup = { window: input.window, ...(input.bots ? { bots: input.bots } : {}), ...(input.presentation ? { presentation: input.presentation } : {}) };
      const outcome = await state.mutate(draft => {
        if (principal.authorize?.() === false) fail(401, 'unauthorized', 'Authorization is unavailable.');
        const before = botIdsByView(principal.subject, draft.workspaceWindows ?? []);
        const rows = draft.workspaceWindows ??= []; let row = rows.find(row => row.subject === principal.subject && row.id === input.window.id);
        if (!row) { time(input.issuedAt); bindings(principal.subject, input.window); if (input.window.revision !== 0) fail(400, 'invalid_revision', 'New Windows start at revision zero.'); if (rows.length >= 10000) fail(429, 'window_capacity', 'Window capacity reached.'); uniqueBots(principal.subject, new Map([[input.window.id, group]])); row = { subject: principal.subject, id: input.window.id, generation: 0, receipts: [] }; rows.push(row); }
        return settle(draft, row, input, () => { if (row!.window || row!.deleted) fail(409, 'window_exists', 'Window identity is already used.'); save(row!, structuredClone(group)); reconcile(draft, principal.subject, [input.window.id], before); });
      }); notify(principal.subject, input.window.id); return outcome;
    },
    async mutate(principal: WindowPrincipal, id: string, input: unknown) {
      assertInputSize(input);
      // A plain Window mutation is a group mutation without section edits.
      if (!isWindowGroupMutation(input) && !isWindowDeleteRequest(input)) return replayLegacy(principal, id, input);
      const outcome = await state.mutate(draft => {
        const row = rowFor(draft, principal, id, true), before = botIdsByView(principal.subject, draft.workspaceWindows ?? []);
        return settle(draft, row, input, () => {
          if (row.deleted) fail(404, 'window_not_found', 'Window was deleted.');
          if (row.window!.revision !== input.baseRevision) fail(409, 'revision_conflict', 'Read the current Window revision.');
          if (input.operation.type === 'delete') { deleteRow(row); reconcile(draft, principal.subject, [id], before); return; }
          const next = applyGroupOperation(shown(draft, row), input.operation);
          bindings(principal.subject, next.window);
          uniqueBots(principal.subject, new Map([[id, next]]));
          save(row, next);
          reconcile(draft, principal.subject, [id], before);
        });
      }); notify(principal.subject, id); return outcome;
    },
    operation(principal: WindowPrincipal, id: string, operationId: string) {
      const row = rowFor(state.read(), principal, id!, true); const receipt = row.receipts.find(item => item.result.operationId === operationId);
      if (!receipt) fail(404, 'operation_unknown', 'Operation result is unknown; inspect before taking further action.');
      if (receipt!.result.expiresAt <= now()) fail(410, 'operation_expired', 'Operation result expired.'); return { result: structuredClone(receipt!.result) };
    },
    async merge(principal: WindowPrincipal, id: string, input: unknown) {
      assertInputSize(input);
      if (!isWindowMergeRequest(input)) throw new WindowServiceError(400, 'invalid_operation', 'A valid merge request is required.');
      const outcome = await state.mutate(draft => {
        const target = rowFor(draft, principal, id, true), source = rowFor(draft, principal, input.source, true), before = botIdsByView(principal.subject, draft.workspaceWindows ?? []);
        return settleAcross(draft, 'merge', id, () => [target, source], input, () => {
          if (target.deleted || source.deleted) fail(404, 'window_not_found', 'Window was deleted.');
          if (target.window!.revision !== input.baseRevision || source.window!.revision !== input.sourceRevision) fail(409, 'revision_conflict', 'Read the current Window revisions.');
          const merged = mergeGroups(shown(draft, target), shown(draft, source));
          bindings(principal.subject, merged.window);
          uniqueBots(principal.subject, new Map([[target.id, merged], [source.id, null]]));
          save(target, merged); deleteRow(source);
          reconcile(draft, principal.subject, [target.id, source.id], before);
        });
      }); notify(principal.subject, id); notify(principal.subject, input.source); return outcome;
    },
    async split(principal: WindowPrincipal, id: string, input: unknown) {
      assertInputSize(input);
      if (!isWindowSplitRequest(input)) throw new WindowServiceError(400, 'invalid_operation', 'A valid split request is required.');
      const outcome = await state.mutate(draft => {
        const rows = draft.workspaceWindows ??= [];
        const original = rowFor(draft, principal, id, true), before = botIdsByView(principal.subject, draft.workspaceWindows ?? []);
        // A deleted row keeps its identity, so it refuses the new group just as a live one does.
        let created = rows.find(row => row.subject === principal.subject && row.id === input.newId);
        return settleAcross(draft, 'split', id, () => created ? [original, created] : [original], input, () => {
          if (original.deleted) fail(404, 'window_not_found', 'Window was deleted.');
          if (original.window!.revision !== input.baseRevision) fail(409, 'revision_conflict', 'Read the current Window revision.');
          if (created) fail(409, 'window_exists', 'Window identity is already used.');
          if (rows.length >= 10000) fail(429, 'window_capacity', 'Window capacity reached.');
          const parts = splitGroup(shown(draft, original), input.newId);
          save(original, parts.kept);
          created = { subject: principal.subject, id: input.newId, generation: 0, receipts: [] };
          save(created, parts.created); rows.push(created);
          reconcile(draft, principal.subject, [id, input.newId], before);
        });
      }); notify(principal.subject, id); notify(principal.subject, input.newId); return outcome;
    },
    async transfer(principal: WindowPrincipal, id: string, input: unknown) {
      assertInputSize(input);
      if (!isWindowTransferRequest(input)) throw new WindowServiceError(400, 'invalid_operation', 'A valid transfer request is required.');
      const outcome = await state.mutate(draft => {
        const source = rowFor(draft, principal, id, true), target = rowFor(draft, principal, input.target, true), before = botIdsByView(principal.subject, draft.workspaceWindows ?? []);
        return settleAcross(draft, 'transfer', id, () => [source, target], input, () => {
          if (source.deleted || target.deleted) fail(404, 'window_not_found', 'Window was deleted.');
          if (source.window!.revision !== input.baseRevision || target.window!.revision !== input.targetRevision) fail(409, 'revision_conflict', 'Read the current Window revisions.');
          const moved = moveWithTeam(draft, source, target, input.viewId);
          bindings(principal.subject, moved.target.window);
          uniqueBots(principal.subject, new Map([[source.id, moved.source], [target.id, moved.target]]));
          save(source, moved.source); save(target, moved.target);
          reconcile(draft, principal.subject, [id, input.target], before);
        });
      }); notify(principal.subject, id); notify(principal.subject, input.target); return outcome;
    },
    /**
     * Moves a standing bot to another chief (a bot's id) or to the person (null), and tells the pages by advancing its group's revision.
     * A bot that gets a chief in another group moves into that group with its own team, and a group it leaves empty is removed.
     */
    async setBotChief(principal: WindowPrincipal, botId: string, chief: string | null) {
      const ids = await state.mutate(draft => {
        if (principal.authorize?.() === false) fail(401, 'unauthorized', 'Authorization is unavailable.');
        const mine = (draft.bots ?? []).filter(bot => bot.subject === principal.subject && bot.retiredAt === undefined);
        const record = mine.find(bot => bot.botId === botId) ?? fail(404, 'bot_not_found', 'This bot no longer exists.');
        if (chief !== null && !mine.some(bot => bot.botId === chief)) fail(404, 'bot_not_found', 'The new chief no longer exists.');
        if (chief !== null && (chief === botId || teamMembers(mine, principal.subject, botId).some(bot => bot.botId === chief))) fail(409, 'chief_cycle', 'A bot cannot report to a bot on its own team.');
        const rows = (draft.workspaceWindows ??= []).filter(item => item.subject === principal.subject && !item.deleted);
        const rowOf = (id: string) => rows.find(item => Object.values(item.bots?.members ?? {}).some(details => details.botId === id));
        const viewOf = (row: SavedWorkspaceWindow | undefined, id: string) => Object.entries(row?.bots?.members ?? {}).find(([, details]) => details.botId === id)?.[0];
        const own = rowOf(botId), home = chief === null ? undefined : rowOf(chief), changed = new Set<string>();
        if (own && home && own !== home && viewOf(own, botId)) {
          const before = botIdsByView(principal.subject, rows), viewId = viewOf(own, botId)!;
          const moved = moveWithTeam(draft, own, home, viewId, { member: true });
          bindings(principal.subject, moved.target.window);
          uniqueBots(principal.subject, new Map([[own.id, moved.source.window.views.length ? moved.source : null], [home.id, moved.target]]));
          save(own, moved.source); save(home, moved.target);
          if (!moved.source.window.views.length) deleteRow(own);
          reconcile(draft, principal.subject, [own.id, home.id], before);
          changed.add(own.id); changed.add(home.id);
        }
        record.chief = chief === null ? { kind: 'person' } : { kind: 'bot', botId: chief }; record.updatedAt = now();
        // Only a bot that reports to the person can be primary.
        if (chief !== null) delete record.primary;
        const row = rowOf(botId);
        if (row?.window) { if (!changed.has(row.id)) row.window.revision++; changed.add(row.id); }
        return [...changed];
      });
      for (const id of ids) notify(principal.subject, id);
    },
    /** Marks a standing bot that reports to the person as their primary bot, which clears the mark of any other, or clears the mark. In one write, so at most one bot is primary. */
    async setBotPrimary(principal: WindowPrincipal, botId: string, primary: boolean) {
      const ids = await state.mutate(draft => {
        if (principal.authorize?.() === false) fail(401, 'unauthorized', 'Authorization is unavailable.');
        const mine = (draft.bots ?? []).filter(bot => bot.subject === principal.subject && bot.retiredAt === undefined);
        const record = mine.find(bot => bot.botId === botId) ?? fail(404, 'bot_not_found', 'This bot no longer exists.');
        if (primary && record.chief.kind !== 'person') fail(409, 'primary_refused', 'Only a bot that reports to you can be primary.');
        const changed = mine.filter(bot => primary ? bot.botId === botId ? !bot.primary : bot.primary : bot.botId === botId && bot.primary);
        for (const bot of changed) { if (bot.botId === botId && primary) bot.primary = true; else delete bot.primary; bot.updatedAt = now(); }
        const touched = new Set(changed.map(bot => bot.botId));
        return (draft.workspaceWindows ?? []).filter(item => item.subject === principal.subject && !item.deleted && item.window
          && Object.values(item.bots?.members ?? {}).some(details => details.botId && touched.has(details.botId))).map(item => { item.window!.revision++; return item.id; });
      });
      for (const id of ids) notify(principal.subject, id);
    },
    /**
     * A bot's view takes its new main session after a move to another Host (`bot-migration.md`): the one change of a bot's conversation that rule 1
     * leaves to the Relay. The session must be one the account reads; the group's revision advances so pages read it.
     */
    async moveBotSession(principal: WindowPrincipal, botId: string, binding: WindowSessionBinding) {
      if (!isWindowSessionBinding(binding)) fail(400, 'invalid_binding', 'A valid session is required.');
      const id = await state.mutate(draft => {
        if (principal.authorize?.() === false) fail(401, 'unauthorized', 'Authorization is unavailable.');
        const rows = (draft.workspaceWindows ??= []).filter(item => item.subject === principal.subject && !item.deleted && item.window);
        const row = rows.find(item => Object.values(item.bots?.members ?? {}).some(details => details.botId === botId)) ?? fail(404, 'bot_not_found', 'This bot no longer exists.');
        const viewId = Object.entries(row.bots!.members).find(([, details]) => details.botId === botId)![0];
        const view = row.window!.views.find(item => item.id === viewId) ?? fail(404, 'bot_not_found', 'This bot no longer exists.');
        view.binding = structuredClone(binding);
        bindings(principal.subject, row.window!);
        row.window!.revision++;
        return row.id;
      });
      notify(principal.subject, id);
    },
    async assign(principal: WindowPrincipal, id: string, session: WindowSessionBinding | null) {
      assertInputSize(session);
      if (session !== null && !isWindowSessionBinding(session)) fail(400, 'invalid_manager', 'A valid manager session is required.');
      const outcome = await state.mutate(draft => {
        const row = rowFor(draft, principal, id);
        if (session && !canReadSession(principal.subject, session)) fail(403, 'session_forbidden', 'Manager session access is unavailable.');
        row.generation++; if (session) row.manager = { session: structuredClone(session), generation: row.generation }; else delete row.manager;
        return { generation: row.generation, ...(session ? { manager: { session, generation: row.generation } } : {}) };
      }); notify(principal.subject, id); return outcome;
    },
    async changes(principal: WindowPrincipal, id: string, afterRevision: number, signal?: AbortSignal, waitMs = 25000) {
      const current = this.inspect(principal, id);
      if (current.window.revision > afterRevision) return current;
      if (closed || signal?.aborted) fail(499, 'request_cancelled', 'Request cancelled.');
      const key = JSON.stringify([principal.subject, id]);
      if ((waiters.get(key)?.size ?? 0) >= 32) fail(429, 'waiter_capacity', 'Window subscription capacity reached.');
      await new Promise<void>(resolve => {
        const wake = () => { clearTimeout(timer); signal?.removeEventListener('abort', wake); const group = waiters.get(key); group?.delete(wake); if (!group?.size) waiters.delete(key); resolve(); };
        const timer = setTimeout(wake, Math.min(25000, Math.max(0, waitMs))); const group = waiters.get(key) ?? new Set(); group.add(wake); waiters.set(key, group); signal?.addEventListener('abort', wake, { once: true });
      });
      if (signal?.aborted) fail(499, 'request_cancelled', 'Request cancelled.');
      return this.inspect(principal, id);
    },
    close() { closed = true; for (const group of waiters.values()) for (const wake of group) wake(); waiters.clear(); },
  };
}
