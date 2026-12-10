import type { AgentUsage } from '@orchardworks/agent-provider-sdk';
import { record } from './projector.js';

type Bucket = keyof typeof buckets;
/**
 * Native model accounting and cost are cumulative snapshots for one session, and a resumed process starts from the totals its session
 * restored. What this process reports leaves those restored totals out: its runtime totals count only the turns it ran.
 */
export class ClaudeUsage {
  private previousCost: number | undefined;
  private previousTokens: AgentUsage | undefined;
  private context: { model: string; usage: AgentUsage } | undefined;
  private readonly seenContext = new Set<string>();
  /** What the session had used before this process: its first result's totals less that turn's own usage. */
  private restored: { tokens: Partial<Record<Bucket, number>>; cost?: number } | undefined;

  startTurn(): void { this.context = undefined; }

  observe(message: unknown, model: string | undefined): AgentUsage | undefined {
    if (!record(message) || message.type !== 'assistant' || message.parent_tool_use_id || !record(message.context_usage)) return;
    const value = message.context_usage;
    if (!model || value.model !== model || !tokens(value.total_tokens) || !tokens(value.raw_max_tokens) || value.raw_max_tokens === 0) return;
    if (typeof message.uuid === 'string') {
      if (this.seenContext.has(message.uuid)) return;
      this.seenContext.add(message.uuid);
    }
    const usage: AgentUsage = { contextScope: 'current', contextWindowUsedTokens: value.total_tokens, contextWindowMaxTokens: value.raw_max_tokens };
    this.context = { model, usage };
    return usage;
  }

  result(message: unknown, model: string | undefined): AgentUsage {
    if (!record(message)) return {};
    const usage: AgentUsage = {};
    const failed = message.is_error === true || typeof message.subtype === 'string' && message.subtype.startsWith('error_');
    const native = modelAccounting(message.modelUsage, message.subtype === 'success' && !failed);
    // Fatal native results may contain a zeroed placeholder instead of an accounting snapshot.
    const accepted = native && !(failed && (zeroed(native) || regressed(native, this.previousTokens)));
    const cost = message.total_cost_usd;
    const costAccepted = typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 && !(failed && (cost === 0 || this.previousCost !== undefined && cost < this.previousCost));
    if (accepted && this.previousTokens === undefined) this.restored = restoredTotals(native, message.usage, costAccepted ? cost : undefined);
    // A clear empties the session's totals: nothing restored is left in them.
    if (accepted && this.restored && (Object.keys(this.restored.tokens) as Bucket[]).some(key => (native[key] ?? 0) < this.restored!.tokens[key]!)) this.restored = undefined;
    if (accepted) {
      Object.assign(usage, ownTotals(native, this.restored?.tokens));
      this.previousTokens = native;
    }
    if (costAccepted) {
      if (this.restored?.cost !== undefined && cost < this.restored.cost) this.restored = { ...this.restored, cost: 0 };
      // The first turn of a resumed process has no cost of its own the native result tells apart from the restored total.
      const own = this.restored?.cost !== undefined ? cost - this.restored.cost : cost;
      if (!(this.restored?.cost !== undefined && this.previousCost === undefined)) usage.totalCostUsd = Math.max(0, own);
      this.previousCost = cost;
    }
    if (this.context && this.context.model === model) Object.assign(usage, this.context.usage);
    return usage;
  }
}

const buckets = {
  inputTokens: 'inputTokens', outputTokens: 'outputTokens',
  cachedInputTokens: 'cacheReadInputTokens', cacheCreationInputTokens: 'cacheCreationInputTokens',
} as const;

function modelAccounting(value: unknown, successful: boolean): AgentUsage | undefined {
  if (!record(value)) return;
  const models = Object.values(value);
  if (!models.length && !successful) return;
  const usage: AgentUsage = {};
  for (const key of Object.keys(buckets) as (keyof typeof buckets)[]) {
    const counts = models.map((model) => record(model) ? model[buckets[key]] : undefined);
    if (!counts.every(tokens)) continue;
    const count = counts.reduce((sum, amount) => sum + amount, 0);
    if (tokens(count)) usage[key] = count;
  }
  if (!Object.keys(usage).length) return;
  usage.tokenScope = 'runtime';
  const counts = Object.keys(buckets).map((key) => usage[key as keyof typeof buckets]);
  if (counts.every(tokens)) {
    const total = counts.reduce((sum, count) => sum + count, 0);
    if (tokens(total)) usage.totalTokens = total;
  }
  return usage;
}

/** A turn's own usage as the native result gives it beside the totals: the same four buckets. */
const turnBuckets: Record<Bucket, string> = { inputTokens: 'input_tokens', outputTokens: 'output_tokens', cachedInputTokens: 'cache_read_input_tokens', cacheCreationInputTokens: 'cache_creation_input_tokens' };
/**
 * What the totals of a process's first result held before its turn: each bucket less the turn's own count. Nothing is restored when the
 * result does not give the turn's usage, or the totals hold no more than the turn; the cost restored is then unknown, and taken whole.
 */
function restoredTotals(totals: AgentUsage, turn: unknown, cost: number | undefined): ClaudeUsage['restored'] {
  if (!record(turn)) return undefined;
  const held: Partial<Record<Bucket, number>> = {};
  for (const key of Object.keys(buckets) as Bucket[]) {
    const total = totals[key], own = turn[turnBuckets[key]];
    if (total !== undefined && tokens(own) && total > own) held[key] = total - own;
  }
  return Object.keys(held).length ? { tokens: held, ...(cost !== undefined ? { cost } : {}) } : undefined;
}
/** The totals less what was restored, with the sum recounted from the buckets that remain. */
function ownTotals(totals: AgentUsage, restored: Partial<Record<Bucket, number>> | undefined): AgentUsage {
  if (!restored) return totals;
  const own: AgentUsage = { ...totals };
  for (const key of Object.keys(buckets) as Bucket[]) if (own[key] !== undefined) own[key] = own[key]! - (restored[key] ?? 0);
  if (own.totalTokens !== undefined) own.totalTokens = (Object.keys(buckets) as Bucket[]).reduce((sum, key) => sum + own[key]!, 0);
  return own;
}
function zeroed(usage: AgentUsage): boolean {
  return !Object.keys(buckets).some((key) => (usage[key as keyof typeof buckets] ?? 0) > 0);
}

function regressed(usage: AgentUsage, previous: AgentUsage | undefined): boolean {
  return previous !== undefined && Object.keys(buckets).some((key) => {
    const current = usage[key as keyof typeof buckets], before = previous[key as keyof typeof buckets];
    return current !== undefined && before !== undefined && current < before;
  });
}

function tokens(value: unknown): value is number { return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0; }
