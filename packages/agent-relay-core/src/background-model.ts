/**
 * The model policy of a bot's unattended work (component `background-model`): which model a review, a triage or a routine's sub-session runs on, and
 * why. Pure: the lists come from what the Host declares and the prices from the price table; nothing here knows a provider or a model by name.
 */
import { priceOf, type UnattendedSettings } from '@orchardworks/agent-remote-protocol';

type Prices = Pick<UnattendedSettings, 'prices' | 'defaultPrice'>;
/** Where a run's model came from: the routine's own, the bot's override, the account's choice for the provider, the cheapest priced one, or none was found. */
export type ModelSource = 'routine' | 'bot' | 'account' | 'automatic' | 'fallback';
/** The model a run uses, and why. With no model the run uses the bot's own, in a sub-session of its own; `flags` say what was skipped or missing. */
export interface BackgroundChoice { model?: string; source: ModelSource; flags?: string[] }

/** The reference run an option's cost is shown for, and the automatic rule compares models by: this many input and output tokens. */
const REFERENCE = { input: 20_000, output: 1_000 };
/** What a reference run costs on a model in ≈$, or undefined when the model has no price row (the default price does not count). */
export function referenceCostUsd(model: string, prices: Prices = {}): number | undefined {
  const { rates, source } = priceOf(model, prices);
  return source === 'default' ? undefined : (REFERENCE.input * rates.input + REFERENCE.output * rates.output) / 1e6;
}
/** The options a provider's list offers, each with the cost of a reference run when it has a price. */
export function backgroundOptions(models: readonly string[], prices: Prices = {}): Array<{ value: string; usd?: number }> {
  return models.map(value => { const usd = referenceCostUsd(value, prices); return { value, ...(usd !== undefined ? { usd: Math.round(usd * 1e9) / 1e9 } : {}) }; });
}
/** The cheapest priced model of a list, or why there is none. */
export function cheapestPriced(models: readonly string[] | undefined, prices: Prices = {}): { model: string } | { flag: 'no model list' | 'no priced model' } {
  if (!models?.length) return { flag: 'no model list' };
  let best: { model: string; cost: number } | undefined;
  for (const model of models) {
    const cost = referenceCostUsd(model, prices);
    if (cost !== undefined && (!best || cost < best.cost)) best = { model, cost };
  }
  return best ? { model: best.model } : { flag: 'no priced model' };
}

/**
 * The model of one run: the routine's own, then the bot's override, then the account's choice for the provider, then the cheapest priced model of the list.
 * A bot or account choice the list does not contain is skipped and flagged; while the list is unknown a choice cannot be judged and stands. With nothing priced the
 * answer is `fallback` and names no model: the run then uses the bot's own, in a sub-session of its own.
 */
export function resolveBackgroundModel(input: { models: readonly string[] | undefined; routine?: string | undefined; bot?: string | undefined; account?: string | undefined; prices?: Prices }): BackgroundChoice {
  const flags: string[] = [], known = input.models?.length ? input.models : undefined;
  for (const source of ['routine', 'bot', 'account'] as const) {
    const model = input[source];
    if (!model) continue;
    // Explicit routine models must reach worker validation unchanged, even after a provider switch.
    if (source !== 'routine' && known && !known.includes(model)) { flags.push(`${source} model not listed`); continue; }
    return { model, source, ...(flags.length ? { flags } : {}) };
  }
  const automatic = cheapestPriced(input.models, input.prices);
  if ('model' in automatic) return { model: automatic.model, source: 'automatic', ...(flags.length ? { flags } : {}) };
  return { source: 'fallback', flags: [...flags, automatic.flag] };
}
