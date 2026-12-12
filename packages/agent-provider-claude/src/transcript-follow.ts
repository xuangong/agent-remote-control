import { createHash } from 'node:crypto';
import type { SessionMessage } from '@anthropic-ai/claude-agent-sdk';
import type { AgentNativeTimelineFollow, AgentToolDetail } from '@orchardworks/agent-provider-sdk';
import { projectClaudeHistory } from './history-timeline.js';
import { ClaudeImageRegistry } from './images.js';
import { classify, slimRow, type Row } from './prompt-edit.js';
import { ClaudeEventProjector, record } from './projector.js';
import type { TranscriptFile } from './transcript-file.js';
import { foldedContent } from './transcript-extras.js';

/** The bytes one call reads at most when the caller names no bound. */
export const DEFAULT_FOLLOW_BYTES = 4 * 1024 * 1024;
/** The bytes before the cursor's offset whose digest proves the transcript was not rewritten under it; read with the new bytes. */
export const FOLLOW_FINGERPRINT_BYTES = 256;
/** A line longer than this cannot be followed; the follow starts again at the end. */
export const FOLLOW_MAX_LINE_BYTES = 64 * 1024 * 1024;
/**
 * What a cursor carries, which bounds its size (about 150 bytes a node, so at most about 15 KB):
 * the newest 64 user and assistant entries and the newest 32 of the others, linked past those it drops (their links decide where a new row hangs and which turn it is in), the block counts of the newest
 * messages and the tools the newest tool calls started (what a later block or result of them needs).
 */
export const FOLLOW_RECENT_NODES = 96;
const RECENT_CONVERSATION_NODES = 64;
export const FOLLOW_RECENT_MESSAGES = 32;
export const FOLLOW_RECENT_TOOLS = 64;

/** One transcript entry the cursor remembers. Short names keep the cursor small. */
interface FollowNode {
  /** uuid */ u: string;
  /** parent uuid */ p: string | null;
  /** user or assistant, or other for progress, system and attachment entries */ k: 'u' | 'a' | 'o';
  /** not on the main thread (sidechain, meta or team): never a conversation message */ x?: 1;
  /** a sidechain entry */ z?: 1;
  /** message id of an assistant entry */ m?: string;
  /** a tool result hanging from a row */ r?: 1;
  /** the turn it belongs to; null when none, absent when its parent was not known */ t?: string | null;
  /** byte offset of its line */ o: number;
  /** its place in the conversation is settled: it was emitted, or dropped as the reread drops it */ d?: 1;
}
interface FollowState {
  v: 1; s: string; o: number;
  /** digest of the bytes before `o`; absent for a cursor made without reading */ f?: string;
  /** a turn's first prompt has been seen: the state is complete, nothing before the cursor is needed */ w: boolean;
  n: FollowNode[];
  b: Array<[string, number]>;
  c: Array<[string, { name: string; detail: AgentToolDetail }]>;
}

const NODE_TYPES = new Set(['user', 'assistant', 'progress', 'system', 'attachment']);
const fingerprint = (bytes: Buffer): string => createHash('sha1').update(bytes).digest('hex').slice(0, 16);
const encode = (state: FollowState): string => Buffer.from(JSON.stringify(state)).toString('base64url');
const fresh = (sessionId: string, offset: number, warm: boolean): FollowState => ({ v: 1, s: sessionId, o: offset, w: warm, n: [], b: [], c: [] });

function decode(sessionId: string, cursor: string): FollowState | undefined {
  try {
    const state = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as FollowState;
    return record(state) && state.v === 1 && state.s === sessionId && Number.isSafeInteger(state.o) && state.o >= 0 && typeof state.w === 'boolean'
      && Array.isArray(state.n) && Array.isArray(state.b) && Array.isArray(state.c) && state.n.length <= FOLLOW_RECENT_NODES ? state : undefined;
  } catch { return undefined; }
}

/**
 * Follows a Claude Code transcript as it is written. Each call reads the complete lines after the cursor's offset (and the few bytes
 * before it that prove the file is the one the cursor saw), and gives the observations a reread of the resumed session gives for them.
 *
 * The reread chooses the conversation by its leaf: the newest main-thread branch end, the entries on its parent chain, and the other rows
 * of those messages. An appended row keeps that choice when the leaf computed over the cursor's recent entries and the new ones still holds
 * every row already given and adds only new rows; anything else (a branch switch, a compaction, a rewrite) is a `reset`. The state
 * a reread builds from the beginning (block counts of a message, tools started, turn ids) is carried in the cursor for the recent entries.
 * A cursor made at the end of a transcript carries none of it, so rows are skipped until the first prompt after it: nothing in a turn
 * that began before the cursor can be given whole.
 */
export async function followClaudeTranscript(file: TranscriptFile, sessionId: string,
  options: { cursor?: string; maxBytes?: number; fromStart?: true } = {}, onDiagnostic?: (line: string) => void,
  onReset?: (reason: string) => void): Promise<AgentNativeTimelineFollow> {
  const maxBytes = options.maxBytes ?? DEFAULT_FOLLOW_BYTES;
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new Error('Invalid Claude timeline follow size.');
  const size = await file.size();
  const reset = (): AgentNativeTimelineFollow => ({ observations: [], cursor: encode(fresh(sessionId, size, size === 0)), reset: true });
  let state: FollowState;
  if (options.cursor === undefined) {
    if (!options.fromStart) return { observations: [], cursor: encode(fresh(sessionId, size, size === 0)) };
    state = fresh(sessionId, 0, true);
  } else {
    const decoded = decode(sessionId, options.cursor);
    if (!decoded) return reset();
    state = decoded;
  }
  if (state.o > size) return reset();
  if (state.o === size) return { observations: [], cursor: options.cursor ?? encode(state) };

  const lead = Math.min(FOLLOW_FINGERPRINT_BYTES, state.o), start = state.o - lead;
  let buffer = await file.read(start, Math.min(lead + maxBytes, size - start));
  if (buffer.length < lead) return reset();
  if (state.f !== undefined && fingerprint(buffer.subarray(0, lead)) !== state.f) return reset();
  // A line longer than the bound gathers more bytes until its newline; an unfinished last line waits for its newline.
  while (buffer.indexOf(10, lead) === -1 && start + buffer.length < size && buffer.length - lead < FOLLOW_MAX_LINE_BYTES) {
    buffer = Buffer.concat([buffer, await file.read(start + buffer.length, Math.min(maxBytes, size - start - buffer.length))]);
  }
  const last = buffer.lastIndexOf(10);
  if (last < lead) {
    if (buffer.length - lead >= FOLLOW_MAX_LINE_BYTES) return reset();
    return { observations: [], cursor: options.cursor ?? encode(state) };
  }
  const end = start + last + 1;
  const lines: Array<{ text: string; offset: number }> = [];
  for (let from = lead; from <= last;) {
    const newline = buffer.indexOf(10, from);
    if (newline > from) lines.push({ text: buffer.toString('utf8', from, newline), offset: start + from });
    from = newline + 1;
  }
  const next = advance(state, lines, sessionId, onDiagnostic);
  if (typeof next === 'string') { onReset?.(next); return reset(); }
  next.state.o = end;
  next.state.f = fingerprint(buffer.subarray(Math.max(0, last + 1 - FOLLOW_FINGERPRINT_BYTES), last + 1));
  return { observations: next.observations, cursor: encode(next.state), ...(start + buffer.length < size ? { more: true as const } : {}) };
}

interface Fresh { node: FollowNode; row: Row; value: Record<string, any> }

/** The state after the lines and the observations of their new conversation rows; the reason when the lines cannot be followed. */
function advance(state: FollowState, lines: ReadonlyArray<{ text: string; offset: number }>, sessionId: string, onDiagnostic?: (line: string) => void):
  { state: FollowState; observations: ReturnType<typeof projectClaudeHistory> } | string {
  const nodes = new Map<string, FollowNode>(state.n.map(node => [node.u, { ...node }]));
  const added: Fresh[] = [];
  let warm = state.w;
  for (const line of lines) {
    let value: unknown;
    try { value = JSON.parse(line.text); } catch { continue; }
    if (!record(value) || typeof value.uuid !== 'string') continue;
    // The reread cuts the conversation at a compaction and links the messages it kept back in: no append follows that.
    if (value.type === 'system' && value.subtype === 'compact_boundary' || value.isCompactSummary === true) return 'compaction';
    if (!NODE_TYPES.has(value.type)) continue;
    const row = slimRow(value, value.uuid);
    let starting = false;
    if (!warm) { if (classify(row) !== 'prompt') continue; warm = true; starting = true; }
    if (nodes.has(value.uuid)) return 'duplicate uuid';
    // A conversation row hanging from an entry the cursor does not hold may be a branch from far back; only the first prompt after a cursor made at the end has no known parent.
    if (row.parentUuid && !nodes.has(row.parentUuid) && NODE_TYPES.has(value.type) && (value.type === 'user' || value.type === 'assistant') && !starting) return 'a row hangs from an entry the cursor does not hold';
    const parent = row.parentUuid === null ? undefined : nodes.get(row.parentUuid);
    const node: FollowNode = { u: value.uuid, p: row.parentUuid, k: value.type === 'user' ? 'u' : value.type === 'assistant' ? 'a' : 'o', o: line.offset,
      ...(row.isSidechain === true || value.teamName || row.isMeta === true ? { x: 1 as const } : {}), ...(row.isSidechain === true ? { z: 1 as const } : {}),
      ...(value.type === 'assistant' && record(value.message) && typeof value.message.id === 'string' ? { m: value.message.id } : {}),
      ...(value.type === 'user' && row.parentUuid && record(value.message) && Array.isArray(value.message.content)
        && value.message.content.some((block: unknown) => record(block) && block.type === 'tool_result') ? { r: 1 as const } : {}),
      ...turnOf(row, parent) };
    nodes.set(node.u, node);
    added.push({ node, row, value });
  }
  const members = conversationMembers(nodes);
  if (!members) return 'no main-thread leaf';
  const addedIds = new Set(added.map(entry => entry.node.u));
  for (const node of nodes.values()) {
    if (node.k === 'o' || node.x) continue;
    if (node.d && !members.has(node.u)) return 'a given row left the conversation';
    if (!node.d && members.has(node.u) && !addedIds.has(node.u)) return 'a row joined the conversation late';
  }
  const messages: Array<{ offset: number; message: SessionMessage & { turnId?: string } }> = [];
  for (const { node, row, value } of added) {
    if (node.k === 'o' || node.x || !members.has(node.u)) continue;
    node.d = 1;
    if (row.isCompactSummary === true || record(row.origin) && row.origin.kind === 'task-notification') continue;
    if (node.t === undefined) return 'a row without a known turn';
    const message = { type: row.type, uuid: node.u, session_id: value.sessionId, message: value.message, parent_tool_use_id: null, parent_agent_id: null, timestamp: value.timestamp,
      ...(node.t ? { turnId: node.t } : {}), ...(node.k === 'u' && row.toolUseResult !== undefined ? { tool_use_result: row.toolUseResult } : {}) } as SessionMessage & { turnId?: string };
    messages.push({ offset: node.o, message });
  }
  // Input folded into a running turn comes after the entry it followed; it is given only when no other message came between.
  for (const { node, row } of added) {
    if (row.type !== 'attachment' || row.isSidechain === true || !record(row.attachment) || row.attachment.type !== 'queued_command' || row.attachment.commandMode !== 'prompt') continue;
    const content = foldedContent(row.attachment.prompt);
    const uuid = typeof row.attachment.source_uuid === 'string' ? row.attachment.source_uuid : node.u;
    if (content === undefined || members.has(uuid)) continue;
    let anchor: string | null = row.parentUuid;
    for (const visited = new Set<string>(); anchor && !members.has(anchor) && !visited.has(anchor); anchor = nodes.get(anchor)?.p ?? null) {
      visited.add(anchor);
      const at = nodes.get(anchor);
      if (at && at.k !== 'o' && !at.z) break;
    }
    if (!anchor || !members.has(anchor)) continue;
    const anchored = nodes.get(anchor)!;
    for (const other of nodes.values()) if (members.has(other.u) && other.o > anchored.o && other.o < node.o) return 'input folded behind a later message';
    const turn = nodes.get(uuid)?.t;
    messages.push({ offset: node.o, message: { type: 'user', uuid, session_id: sessionId, parent_tool_use_id: null, parent_agent_id: null, message: { role: 'user', content },
      ...(turn ? { turnId: turn } : {}) } as SessionMessage & { turnId?: string } });
  }
  messages.sort((a, b) => a.offset - b.offset);

  const images = new ClaudeImageRegistry(sessionId);
  const projector = new ClaudeEventProjector(sessionId, 'history', images);
  projector.restoreHistoryState({ blocks: state.b, tools: state.c });
  try {
    const observations = projectClaudeHistory(sessionId, messages.map(entry => entry.message), images, onDiagnostic, projector);
    const held = projector.historyState();
    const recent = retainRecent(nodes);
    return { observations, state: { ...state, w: warm, n: recent, b: held.blocks.slice(-FOLLOW_RECENT_MESSAGES), c: held.tools.slice(-FOLLOW_RECENT_TOOLS) } };
  } finally { images.stop(); }
}

/**
 * The nodes a cursor keeps: the newest user and assistant entries and the newest few others, each linked to the nearest kept entry above
 * it, so a branch end still leads to the entry it hangs from when many progress entries came between.
 */
function retainRecent(nodes: Map<string, FollowNode>): FollowNode[] {
  const sorted = [...nodes.values()].sort((a, b) => a.o - b.o);
  const conversation = sorted.filter(node => node.k !== 'o').slice(-RECENT_CONVERSATION_NODES);
  const others = sorted.filter(node => node.k === 'o').slice(-(FOLLOW_RECENT_NODES - RECENT_CONVERSATION_NODES));
  const kept = new Map([...conversation, ...others].map(node => [node.u, node]));
  for (const node of kept.values()) {
    let parent = node.p;
    for (const seen = new Set<string>(); parent && !kept.has(parent) && nodes.has(parent) && !seen.has(parent); parent = nodes.get(parent)!.p) seen.add(parent);
    node.p = parent;
  }
  return [...kept.values()].sort((a, b) => a.o - b.o);
}

/** The turn of an entry as `promptTurns` gives it: its own uuid for a prompt, otherwise its parent's. */
function turnOf(row: Row, parent: FollowNode | undefined): { t?: string | null } {
  if (classify(row) === 'prompt') return { t: row.uuid };
  if (row.parentUuid === null) return { t: null };
  return parent && parent.t !== undefined ? { t: parent.t } : {};
}

const messageIdOf = (node: FollowNode): string | undefined => node.m;

/**
 * The messages the reread's conversation holds among the nodes: the newest main-thread conversation entry that ends a branch, the
 * entries up its parent chain, and the other rows of the messages in the chain with the tool results hanging from them. `undefined`
 * when the nodes hold conversation entries but no main-thread branch end.
 */
function conversationMembers(nodes: Map<string, FollowNode>): Set<string> | undefined {
  const parents = new Set<string>();
  for (const node of nodes.values()) if (node.p) parents.add(node.p);
  let leaf: FollowNode | undefined;
  for (const node of nodes.values()) {
    if (parents.has(node.u)) continue;
    const seen = new Set<string>();
    for (let at: FollowNode | undefined = node; at && !seen.has(at.u); at = at.p ? nodes.get(at.p) : undefined) {
      seen.add(at.u);
      if (at.k !== 'o') { if (!at.x && (!leaf || at.o > leaf.o)) leaf = at; break; }
    }
  }
  if (!leaf) {
    for (const node of nodes.values()) if (node.k !== 'o') return undefined;
    return new Set();
  }
  const chain: FollowNode[] = [];
  const inChain = new Set<string>();
  for (let at: FollowNode | undefined = leaf; at && !inChain.has(at.u); at = at.p ? nodes.get(at.p) : undefined) { inChain.add(at.u); chain.push(at); }
  const rowsOf = new Map<string, FollowNode[]>();
  const resultsOf = new Map<string, FollowNode[]>();
  for (const node of nodes.values()) {
    const id = messageIdOf(node);
    if (id) rowsOf.set(id, [...rowsOf.get(id) ?? [], node]);
    else if (node.r && node.k === 'u' && node.p) resultsOf.set(node.p, [...resultsOf.get(node.p) ?? [], node]);
  }
  const members = new Set(inChain);
  const taken = new Set<string>();
  for (const node of chain.reverse()) {
    const id = messageIdOf(node);
    if (!id || taken.has(id)) continue;
    taken.add(id);
    const rows = rowsOf.get(id) ?? [node];
    const found: FollowNode[] = rows.filter(row => !members.has(row.u));
    for (const row of rows) for (const result of resultsOf.get(row.u) ?? []) if (!members.has(result.u)) found.push(result);
    for (const row of found) members.add(row.u);
  }
  return members;
}
