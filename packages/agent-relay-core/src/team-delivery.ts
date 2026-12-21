import { createHash } from 'node:crypto';
import { RESTORE_DELIVERY_HOLD, parseTaskInputs, NORMAL_HOLD_MS, TEAM_DELIVERY_RECEIPT_LIMIT, isNativeSessionRef, type NativeSessionRef, isTeam, teamProblem, type Team, type TeamMessage } from '@orchardworks/agent-remote-protocol';
import { plain } from './drafts.js';
import { validSubSessionApprovals, type SubSessionApproval } from './sub-session-approvals.js';

type DeliveryReceipt = Omit<TeamMessage, 'text'> & { fingerprint: string; settledAt: number };

/** Stored role anchors and Relay-only evidence, without client projection evidence. */
export interface SavedTeam extends Omit<Team, 'unresolvedReceipts'> {
  unresolvedReceipts?: never;
  /** Binding for a single native turn. Survives receipt expiry and later messages on the seat. */
  routineInputs?: { chain: string; messageId?: string; inputId: string; target: NativeSessionRef; createdAt: number; started?: true; settledTurn?: string }[];
  deliveryReceipts?: DeliveryReceipt[];
  /** A sub-session's standing approvals, kept on the Relay only (sub-session-approvals.ts). */
  subSessionApprovals?: SubSessionApproval[];
  /** The current assignment's fallback wake message id, or its confirmed delivery beyond receipt retention. */
  delegationWake?: string;
  /** Recent Controller turn reports, retained independently of owner delivery receipts. */
  turnReports?: string[];
  /** Keep a rejected assignment discoverable until its owner has received the failure or sends new work. */
  rejectedWork?: string;
  /** One review per result. Once assigned to a run, only that run may act on it. */
  resultReview?: { reply: string; completedTools: string[]; chain?: string };
}

/** Teams an account may hold. Each is stored as its own record, and a commit encodes only the Teams it changed. */
export const ACCOUNT_TEAM_LIMIT = 1024;
/**
 * Bytes of one Team's record. Its parts have their own bounds (128 KiB of message input, 64 KiB of a support group,
 * 32 KiB of receipts); this one bounds the rest, such as delivery evidence, as the account's Team state did
 * before each Team had its own record, so no Team has less room than it had then.
 */
export const TEAM_RECORD_BYTES = 2 * 1024 * 1024;
export const receiptLifetimeMs = 24 * 60 * 60 * 1000;
const receiptCount = TEAM_DELIVERY_RECEIPT_LIMIT;
const receiptBytes = 32 * 1024;
// Input capacity stays stable while delivery evidence grows. Recipients,
// and settlement metadata remain bounded by their schemas and the full state limit.
const queueLimit = 200;
const activeMessages = (messages: TeamMessage[]) => messages.filter(row => !awaitingRestoreReceipt(row));
export const teamMessageBudgetBytes = (team: Team) => Buffer.byteLength(JSON.stringify(activeMessages(team.messages).map(({ id, from, to, text, createdAt }) => ({ id, from, to, text, createdAt }))));

export function stripPrivateTeamEvidence(team: SavedTeam): Omit<Team, 'unresolvedReceipts'> {
  const { routineInputs: _inputs, deliveryReceipts: _receipts, subSessionApprovals: _approvals, delegationWake: _wake, rejectedWork: _rejected, resultReview: _review, turnReports: _reports, ...value } = team;
  return value;
}

export function unresolvedTeamDelivery(message: Pick<TeamMessage, 'status' | 'acceptance'>): boolean {
  return ['dispatching', 'unknown'].includes(message.status) || message.status === 'accepted' && !['started', 'handled'].includes(message.acceptance ?? '');
}

export function pendingTeamMessage(message: TeamMessage): boolean {
  return message.status === 'queued' || unresolvedTeamDelivery(message);
}

// Cancellation fences even a stale claim from a Host that still dispatches the body it polled.
// Keep the original ID available for late settlement without treating the input as active work.
export const awaitingRestoreReceipt = (message: TeamMessage) => message.status === 'canceled' && message.error === RESTORE_DELIVERY_HOLD;
// Old Hosts reject a Team with more than 200 messages. Every active input wins a slot.
// The read endpoint carries remaining restore evidence separately, without a message body.
export function deliveryView(messages: TeamMessage[]): TeamMessage[] {
  if (messages.length <= queueLimit) return messages;
  const spare = queueLimit - activeMessages(messages).length;
  let held = 0;
  return messages.filter(row => !awaitingRestoreReceipt(row) || ++held <= spare);
}

const keepInline = (message: TeamMessage) => pendingTeamMessage(message) || awaitingRestoreReceipt(message);

/**
 * An offline snapshot can already contain generated standing inputs or a self-review brief.
 * Restrict the account section to live shared rows before the first Host poll. Never search
 * ordinary messages for facts, and never change a private memory row with the same text.
 */
export function restoreSharedInputs(team: SavedTeam, shared: ReadonlyMap<string, string>): void {
  if (!team.inbox && !team.task?.review) return;
  const filter = (text: string, kind: 'standing' | 'update' | 'review') => {
    let about = false, pastBase = false, mission = false;
    return text.split('\n').flatMap(line => {
      // User-authored style precedes the base instructions. Mission and private memory follow the shared list.
      if (kind === 'standing' && line.startsWith('You are an assistant of Agent Remote Control.')) pastBase = true;
      if (pastBase && line === 'Your mission:') mission = true;
      if (mission) return [line];
      if (kind === 'standing' ? line.startsWith('About the person you work for (shared by all your bots;') : line === 'About the person:') {
        about = true;
        return [line];
      }
      if (!about || line.startsWith('Time zone: ') || /^[+~] timezone · /.test(line)) return [line];
      if (kind === 'update' && /^- (?:timezone|f[0-9a-f]{8})$/.test(line)) return [line];
      const row = (kind === 'update' ? /^[+~] (f[0-9a-f]{8}) · (.*)$/ : /^- (f[0-9a-f]{8}) · (.*)$/).exec(line);
      if (!row) { about = false; return [line]; }
      if (shared.get(row[1]!) === row[2]) return [line];
      // Preserve the update's withdrawal semantics without echoing the old value.
      return kind === 'update' ? ['- ' + row[1]] : [];
    }).join('\n');
  };
  let changed = false;
  if (team.task?.review && team.status === 'active') {
    const brief = filter(team.task.brief, 'review');
    if (brief !== team.task.brief) { team.task.brief = brief; changed = true; }
  }
  for (const message of team.messages) {
    if (!keepInline(message)) continue;
    let text: string;
    if (team.inbox) {
      // A moved inbox keeps queued frames but loses its standing hashes.
      if (!team.inbox.instructions && !team.inbox.told && !/^[0-9a-f]{64}$/.test(message.id)) continue;
      if (message.from !== team.members[0]!.id || message.to !== message.from || message.priority || message.chain || message.ack) continue;
      if (!message.text.startsWith('[Your standing instructions · ')) continue;
      const frame = parseTaskInputs(message.text)?.[0];
      if (frame?.kind !== 'standing') continue;
      text = filter(message.text, frame.update ? 'update' : 'standing');
    } else {
      const frame = parseTaskInputs(message.text)?.[0];
      if (frame?.kind !== 'brief' || frame.taskId !== team.id) continue;
      text = filter(message.text, 'review');
    }
    if (text === message.text) continue;
    // Even an unclaimed backup can predate an actual dispatch. Never create a new operation for it.
    if (message.status === 'queued' || message.status === 'dispatching' || message.status === 'unknown') {
      message.status = 'canceled';
      message.error = RESTORE_DELIVERY_HOLD;
    }
    message.text = text;
    changed = true;
  }
  if (changed) team.revision++;
}

/** The third element is the attachment list receipts of earlier builds hashed; it stays so their stored fingerprints still match. */
export function deliveryFingerprint(input: { to: string; text: string }): string {
  return createHash('sha256').update(JSON.stringify([input.to, input.text, []])).digest('hex');
}

/** Migrate old inline history and release settled bodies in the same durable commit. */
export function compactTeamDeliveries(team: SavedTeam, now: number): void {
  const receipts = new Map((team.deliveryReceipts ?? []).filter(receipt => unresolvedTeamDelivery(receipt) || receipt.settledAt + receiptLifetimeMs > now).map(receipt => [receipt.id, receipt]));
  const pending: TeamMessage[] = [];
  for (const message of team.messages) {
    if (keepInline(message)) { pending.push(message); continue; }
    // A receipt keeps what proves the delivery; the chain was recorded on the member that took the message, and an acknowledgement's
    // wait for the next input ended when it was claimed, and so did a message's priority and its steer.
    const { text, chain: _chain, ack: _ack, priority: _priority, steer: _steer, ...result } = message;
    receipts.set(message.id, { ...result, fingerprint: deliveryFingerprint({ to: message.to, text }), settledAt: now });
  }
  team.messages = pending;
  const retained = [...receipts.values()];
  while (retained.length > receiptCount || Buffer.byteLength(JSON.stringify(retained)) > receiptBytes) {
    const expendable = retained.findIndex(receipt => !unresolvedTeamDelivery(receipt));
    if (expendable < 0) break;
    retained.splice(expendable, 1);
  }
  if (retained.length) team.deliveryReceipts = retained;
  else delete team.deliveryReceipts;
}

/**
 * Settled retry evidence is expendable; legacy unresolved effects remain authoritative. Drops the Team's oldest settled
 * receipts until it is within maximumBytes, or none is left to drop.
 */
export function trimTeamDeliveryReceipts(team: SavedTeam, maximumBytes: number, bytes = Buffer.byteLength(JSON.stringify(team))): void {
  let excess = bytes - maximumBytes;
  if (excess <= 0) return;
  // Read the plain receipts: team may be a draft.
  const receipts = plain(team).deliveryReceipts ?? [], dropped = new Set<DeliveryReceipt>();
  for (const receipt of receipts.filter(receipt => !unresolvedTeamDelivery(receipt)).sort((a, b) => a.settledAt - b.settledAt)) {
    if (excess <= 0) break;
    dropped.add(receipt); excess -= Buffer.byteLength(JSON.stringify(receipt)) + 1;
  }
  if (!dropped.size) return;
  const kept = receipts.filter(receipt => !dropped.has(receipt));
  if (kept.length) team.deliveryReceipts = kept;
  else delete team.deliveryReceipts;
}

/** Bytes of a frozen value, which never changes. */
const sizes = new WeakMap<object, number>();
function frozenBytes(value: object): number {
  let bytes = sizes.get(value);
  if (bytes === undefined) {
    bytes = Buffer.byteLength(JSON.stringify(value));
    if (Object.isFrozen(value)) sizes.set(value, bytes);
  }
  return bytes;
}
/** Buffer.byteLength(JSON.stringify(team)), measured once for a frozen Team. */
export const teamBytes = (team: SavedTeam) => frozenBytes(team);
/** Buffer.byteLength(JSON.stringify(teams)), measuring only the Teams not measured before. */
export function teamStateBytes(teams: readonly SavedTeam[]): number {
  let bytes = 2 + Math.max(0, teams.length - 1);
  for (const team of teams) bytes += frozenBytes(team);
  return bytes;
}

/**
 * Whether compactTeamDeliveries would change the Team. It must agree with that function: a Team it reports unchanged is
 * left as it is, so a change copies and measures only the Teams it touches.
 */
export function teamNeedsCompaction(team: SavedTeam, now: number): boolean {
  if (team.messages.some(message => !keepInline(message))) return true;
  const receipts = team.deliveryReceipts;
  if (!receipts) return false;
  return !receipts.length || receipts.some(receipt => !unresolvedTeamDelivery(receipt) && receipt.settledAt + receiptLifetimeMs <= now)
    || new Set(receipts.map(receipt => receipt.id)).size !== receipts.length
    || receipts.length > receiptCount || frozenBytes(receipts) > receiptBytes;
}

/** Why a value is not a saved Team, naming the field or the rule it breaks; undefined for a valid one. */
export function savedTeamProblem(value: unknown): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'it is not an object';
  const team = value as SavedTeam, visible = stripPrivateTeamEvidence(team);
  if (team.unresolvedReceipts !== undefined) return '/unresolvedReceipts: a saved Team keeps its receipts as deliveryReceipts';
  // The explanation is read only for a Team that fails the check, so a valid one is checked once.
  if (Array.isArray(visible.messages) && visible.messages.length > queueLimit) {
    // Validate every stored row, including evidence outside the current Host view.
    const rows = visible.messages;
    if (rows.some(row => !row) || activeMessages(rows).length > queueLimit ||
        new Set(rows.map(row => row.id)).size !== rows.length || teamBytes(team) > TEAM_RECORD_BYTES)
      return '/messages: invalid delivery count, duplicate ID or oversized recovery record';
    for (let i = 0; i < rows.length; i += queueLimit) {
      const page = { ...visible, messages: rows.slice(i, i + queueLimit) };
      if (!isTeam(page)) return teamProblem(page) ?? 'invalid recovery delivery';
    }
  } else if (!isTeam(visible)) return teamProblem(visible) ?? 'it is not a Team';
  const unnamed = visible.members.findIndex(member => member.creation === 'ready' && !member.nativeSessionId);
  if (unnamed >= 0) return `/members/${unnamed}: a ready member names its native session`;
  if (team.subSessionApprovals !== undefined && (!team.task || !validSubSessionApprovals(team.subSessionApprovals))) return '/subSessionApprovals: only a task keeps them, each valid';
  for (const key of ['delegationWake', 'rejectedWork'] as const) {
    const id = team[key];
    if (id !== undefined && (!team.task || typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id) && !(key === 'delegationWake' && id === 'delivered'))) return `/${key}: invalid task evidence`;
  }
  const inputs = team.routineInputs;
  if (inputs !== undefined && (!team.inbox || !Array.isArray(inputs) || inputs.length > 128 ||
      inputs.some(row => !row || !isNativeSessionRef(row.target) || typeof row.inputId !== 'string' || !row.inputId || row.inputId.length > 256 ||
        !Number.isSafeInteger(row.createdAt) || row.createdAt < 0 || typeof row.chain !== 'string' || !/^c_[0-9a-f]{16}$/.test(row.chain) ||
        row.messageId !== undefined && (typeof row.messageId !== 'string' || !/^[0-9a-f]{64}$/.test(row.messageId)) ||
        row.settledTurn !== undefined && (typeof row.settledTurn !== 'string' || !row.settledTurn || row.settledTurn.length > 256) ||
        row.started !== undefined && row.started !== true) || new Set(inputs.map(row => row.chain)).size !== inputs.length)) return '/routineInputs: invalid main turn bindings';
  const reports = team.turnReports;
  if (reports !== undefined && (!team.task || !Array.isArray(reports) || reports.length > 32 ||
      reports.some(id => typeof id !== 'string' || !id || id.length > 256))) return '/turnReports: invalid task report ids';
  const review = team.resultReview;
  if (review !== undefined && (!team.task?.result || !review || typeof review.reply !== 'string' || review.reply.length > 600 ||
      !Array.isArray(review.completedTools) || review.completedTools.length > 16 || review.completedTools.some(tool => typeof tool !== 'string' || tool.length > 256) ||
      review.chain !== undefined && typeof review.chain !== 'string')) return '/resultReview: invalid result evidence';
  const receipts = team.deliveryReceipts;
  if (receipts !== undefined) {
    if (!Array.isArray(receipts) || receipts.length > receiptCount || Buffer.byteLength(JSON.stringify(receipts)) > receiptBytes) return `/deliveryReceipts: at most ${receiptCount} receipts in ${receiptBytes} bytes`;
    if (!receipts.every(receipt => receipt && typeof receipt === 'object'
      && Object.keys(receipt).every(key => ['id', 'from', 'to', 'status', 'acceptance', 'createdAt', 'error', 'fingerprint', 'settledAt', 'resolvedTarget'].includes(key))
      && typeof receipt.fingerprint === 'string' && /^[a-f0-9]{64}$/.test(receipt.fingerprint)
      && Number.isSafeInteger(receipt.settledAt) && receipt.settledAt >= 0)) return '/deliveryReceipts: a receipt has an unknown field, fingerprint or settlement time';
    // Older versions compacted accepted input without a native disposition. Keep that evidence unresolved.
    const messages = receipts.map(({ fingerprint: _hash, settledAt: _time, ...receipt }) => ({ ...receipt, text: 'receipt' }));
    if (!isTeam({ ...visible, messages }) || messages.some(message => pendingTeamMessage(message) && !(message.status === 'accepted' && message.acceptance === undefined))
      || messages.some(receipt => team.messages.some(message => message.id === receipt.id))) return '/deliveryReceipts: a receipt is not a settled delivery of this Team, or repeats a queued message';
  }
  return undefined;
}
export const validSavedTeam = (value: unknown): value is SavedTeam => savedTeamProblem(value) === undefined;
/** The refusal of a Team record that is not valid: which Team, and what of it is wrong. */
export function invalidTeamError(value: unknown): Error {
  const team = value as Partial<SavedTeam> | undefined, name = team?.inbox?.botId ? `the inbox of ${team.inbox.botId}` : team?.title ? `"${team.title}"` : 'a Team';
  return new Error(`A Team record is invalid: ${name}${team?.id ? ` (${team.id})` : ''} at ${savedTeamProblem(value) ?? 'an unknown field'}.`);
}

export function assertTeamQueueCapacity(team: Team, message: TeamMessage): void {
  if (activeMessages(team.messages).length >= queueLimit || teamMessageBudgetBytes({ ...team, messages: [...team.messages, message] }) > 128 * 1024) {
    throw new Error('Team communication capacity reached. Wait for pending deliveries to settle.');
  }
}

/** A queued input that waits for its receiver's next one: an acknowledgement, or a normal message within `NORMAL_HOLD_MS`. */
export const heldInput = (message: TeamMessage, now: number): boolean => message.status === 'queued' && (message.ack === true || message.priority === 'normal' && now - message.createdAt < NORMAL_HOLD_MS);
/**
 * What a Host reads of a team: an inbox only names its bot. Its routines, board and lists are the Relay's and the page's, change with every
 * release, and a Controller that read them would reject the whole poll for a field it does not know (item 113: a run's `carry` held every
 * delivery of a Host on 0.3.56 for 4.5 hours).
 */
export function hostView<T extends { inbox?: SavedTeam['inbox'] }>(team: T): T {
  return team.inbox ? { ...team, inbox: { botId: team.inbox.botId } } : team;
}
/**
 * What a Host is given of a team (coordination gaps design 4): a queued acknowledgement, and a bot's normal message for `NORMAL_HOLD_MS`, wait for the
 * receiver's next turn, so neither starts one by itself. Once another input is queued for the same seat, or for the same session in another team
 * (`awakeElsewhere`, named by the seat), or a normal message has waited its time, they go with it.
 */
export function withoutHeldInput(team: SavedTeam, now: number, awakeElsewhere: (memberId: string) => boolean = () => false): SavedTeam {
  const waits = (message: TeamMessage) => heldInput(message, now);
  const awake = new Set(team.messages.filter(message => message.status === 'queued' && !waits(message)).map(message => message.to));
  const held = (message: TeamMessage) => waits(message) && !awake.has(message.to) && !awakeElsewhere(message.to);
  return team.messages.some(held) ? { ...team, messages: team.messages.filter(message => !held(message)) } : team;
}
