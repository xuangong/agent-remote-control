/** Read a complete, stable Codex rollout without resuming its thread. Partial records cannot prove a baseline. */
import { open } from 'node:fs/promises';
import { codexUsage } from './usage.js';
import type { AgentTurnCounter } from '@orchardworks/agent-provider-sdk';

export function terminalCounters(text: string, session: string): AgentTurnCounter[] | undefined {
  return parseCounters(text, session, false);
}

const usageFields = ['input_tokens', 'cached_input_tokens', 'cache_write_input_tokens', 'output_tokens', 'total_tokens'];
function parseCounters(text: string, session: string, live: boolean): AgentTurnCounter[] | undefined {
  let checkpoint: Record<string, number> | undefined;
  const matches = (data: Record<string, number>) => usageFields.every(field => data?.[field] === checkpoint?.[field]);
  let awaitingEcho = false;
  if (!text.endsWith('\n')) return;
  const turns: AgentTurnCounter[] = [], ids = new Set<string>();
  let input: string | undefined, model: string | undefined, ambiguous = false;
  let active: string | undefined, last: AgentTurnCounter | undefined;
  try {
    const rows = text.slice(0, -1).split('\n');
    const header = JSON.parse(rows.shift()!);
    if (header.type !== 'session_meta' || header.payload.id !== session || header.payload.forked_from_id) return;
    for (const line of rows) {
      const row = JSON.parse(line), p = row.payload;
      if (row.type === 'session_meta') return;
      // Codex can replace context mid-turn while preserving the thread's cumulative usage.
      // Require the same totals before, inside and after the marker, only for live accounting.
      if (row.type === 'compacted') {
        const record = p?.latest_token_usage_record;
        if (!live || awaitingEcho || !active || !last || record?.thread_id !== session ||
            record.turn_id !== active || !matches(record.thread_token_usage)) return;
        awaitingEcho = ambiguous = true;
        continue;
      }
      if (row.type === 'turn_context' && p.turn_id !== active) return;
      if (row.type === 'turn_context' && typeof p.model === 'string') model = p.model;
      if (row.type !== 'event_msg') continue;
      if (p.type === 'task_started') {
        if (active || typeof p.turn_id !== 'string' || !p.turn_id || ids.has(p.turn_id)) return;
        active = p.turn_id; ids.add(p.turn_id); last = undefined;
        input = model = undefined; ambiguous = false;
      } else if (p.type === 'user_message' || p.type === 'item_completed' && p.item?.type === 'UserMessage') {
        const content = p.item?.content;
        const message = p.type === 'user_message' ? p.message :
          Array.isArray(content) && content.length === 1 && content[0]?.type === 'text' && p.thread_id === session ? content[0].text : undefined;
        if (!active || input !== undefined || p.turn_id && p.turn_id !== active || typeof message !== 'string') ambiguous = true;
        else input = message;
      } else if (p.type === 'token_count' && p.info) {
        if (!active || p.turn_id && p.turn_id !== active) return;
        const data = p.info.total_token_usage;
        if (awaitingEcho && !matches(data)) return;
        awaitingEcho = false;
        checkpoint = data;
        const u = codexUsage({ total: { inputTokens: data.input_tokens, cachedInputTokens: data.cached_input_tokens,
          cacheWriteInputTokens: data.cache_write_input_tokens, outputTokens: data.output_tokens, totalTokens: data.total_tokens } });
        if (!u || u.inputTokens === undefined || u.cachedInputTokens === undefined || u.cacheCreationInputTokens === undefined ||
          u.outputTokens === undefined || u.totalTokens === undefined || u.totalTokens !== data.input_tokens + u.outputTokens) return;
        const parts = { input: u.inputTokens, cachedInput: u.cachedInputTokens, cacheCreation: u.cacheCreationInputTokens, output: u.outputTokens };
        const before = last ?? turns.at(-1);
        if (before && Object.entries(parts).some(([key, value]) => value < before.parts[key as keyof typeof parts])) return;
        last = { id: active, tokens: u.totalTokens, parts };
      } else if (p.type === 'task_complete' || p.type === 'turn_aborted') {
        if (awaitingEcho || !active || active !== p.turn_id || !last) return;
        if (p.type === 'task_complete' && !ambiguous && input && typeof p.last_agent_message === 'string' && p.last_agent_message.trim())
          last.completion = { input, text: p.last_agent_message.trim(), ...(model ? { model } : {}) };
        turns.push(last); active = undefined;
      } else if (p.type === 'thread_rolled_back' || p.type === 'context_compacted') return;
    }
    if (!active && turns.length) return turns;
  } catch { return; }
}

/** A live turn only needs the adjacent terminal pair. Never infer a zero baseline from a truncated prefix. */
export function adjacentCounters(header: string, rows: string, session: string, endingAt: string, truncated: boolean) {
  if (!rows.endsWith('\n')) return;
  try {
    const lines = rows.trimEnd().split('\n');
    const starts: number[] = [];
    let end = -1, begin = -1;
    for (const [i, line] of lines.entries()) {
      const { type, payload: p } = JSON.parse(line);
      if (type === 'session_meta' || type === 'event_msg' && p.type === 'thread_rolled_back') return;
      if (type !== 'event_msg') continue;
      if (p.type === 'task_started') {
        starts.push(i);
        if (p.turn_id === endingAt) {
          if (begin !== -1) return;
          begin = starts.at(-2) ?? (truncated ? -1 : 0);
          if (begin === -1) return;
        }
      }
      if ((p.type === 'task_complete' || p.type === 'turn_aborted') && p.turn_id === endingAt) {
        if (end !== -1) return;
        end = i;
      }
    }
    if (begin < 0 || end < begin) return;
    const pair = parseCounters([header, ...lines.slice(begin, end + 1)].join('\n') + '\n', session, true);
    if (pair?.at(-1)?.id === endingAt && (!truncated || pair.length === 2)) return pair;
  } catch { return; }
}

export async function readTerminalCounters(path: string, session: string, endingAt?: string) {
  const file = await open(path, 'r');
  try {
    const before = await file.stat(), limit = 32 * 1024 * 1024;
    if (!before.isFile() || before.size > limit && !endingAt) return;
    const offset = Math.max(0, before.size - limit);
    const read = async (position: number, size: number) => {
      const buffer = Buffer.alloc(size);
      if ((await file.read(buffer, 0, size, position)).bytesRead !== size) throw new Error('Incomplete native history.');
      return buffer.toString('utf8');
    };
    const text = await read(offset, before.size - offset);
    const head = offset ? await read(0, 1024 * 1024) : text;
    if (!head.includes('\n') || !text.includes('\n')) return;
    const counters = endingAt
      ? adjacentCounters(head.slice(0, head.indexOf('\n')), text.slice(text.indexOf('\n') + 1), session, endingAt, offset > 0)
      : terminalCounters(text, session);
    const after = await file.stat();
    if (after.size === before.size && after.mtimeMs === before.mtimeMs && after.ctimeMs === before.ctimeMs) return counters;
  } finally { await file.close(); }
}
