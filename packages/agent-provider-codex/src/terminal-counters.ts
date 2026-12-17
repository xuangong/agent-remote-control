/** Read a complete, stable Codex rollout without resuming its thread. Partial records cannot prove a baseline. */
import { open } from 'node:fs/promises';
import { codexUsage } from './usage.js';
import type { AgentTurnCounter } from '@orchardworks/agent-provider-sdk';

export function terminalCounters(text: string, session: string): AgentTurnCounter[] | undefined {
  if (!text.endsWith('\n')) return;
  const turns: AgentTurnCounter[] = [], ids = new Set<string>();
  let active: string | undefined, last: AgentTurnCounter | undefined;
  try {
    const rows = text.slice(0, -1).split('\n');
    const header = JSON.parse(rows.shift()!);
    if (header.type !== 'session_meta' || header.payload.id !== session || header.payload.forked_from_id) return;
    for (const line of rows) {
      const row = JSON.parse(line), p = row.payload;
      if (row.type === 'session_meta' || row.type === 'compacted') return;
      if (row.type === 'turn_context' && p.turn_id !== active) return;
      if (row.type !== 'event_msg') continue;
      if (p.type === 'task_started') {
        if (active || typeof p.turn_id !== 'string' || !p.turn_id || ids.has(p.turn_id)) return;
        active = p.turn_id; ids.add(p.turn_id); last = undefined;
      } else if (p.type === 'token_count' && p.info) {
        if (!active || p.turn_id && p.turn_id !== active) return;
        const data = p.info.total_token_usage;
        const u = codexUsage({ total: { inputTokens: data.input_tokens, cachedInputTokens: data.cached_input_tokens,
          cacheWriteInputTokens: data.cache_write_input_tokens, outputTokens: data.output_tokens, totalTokens: data.total_tokens } });
        if (!u || u.inputTokens === undefined || u.cachedInputTokens === undefined || u.cacheCreationInputTokens === undefined ||
          u.outputTokens === undefined || u.totalTokens === undefined || u.totalTokens !== data.input_tokens + u.outputTokens) return;
        const parts = { input: u.inputTokens, cachedInput: u.cachedInputTokens, cacheCreation: u.cacheCreationInputTokens, output: u.outputTokens };
        const before = last ?? turns.at(-1);
        if (before && Object.entries(parts).some(([key, value]) => value < before.parts[key as keyof typeof parts])) return;
        last = { id: active, tokens: u.totalTokens, parts };
      } else if (p.type === 'task_complete' || p.type === 'turn_aborted') {
        if (!active || active !== p.turn_id || !last) return;
        turns.push(last); active = undefined;
      } else if (p.type === 'thread_rolled_back' || p.type === 'context_compacted') return;
    }
    if (!active && turns.length) return turns;
  } catch { return; }
}

export async function readTerminalCounters(path: string, session: string) {
  const file = await open(path, 'r');
  try {
    const before = await file.stat();
    if (!before.isFile() || before.size > 32 * 1024 * 1024) return;
    const counters = terminalCounters(await file.readFile('utf8'), session);
    const after = await file.stat();
    if (after.size === before.size && after.mtimeMs === before.mtimeMs && after.ctimeMs === before.ctimeMs) return counters;
  } finally { await file.close(); }
}
