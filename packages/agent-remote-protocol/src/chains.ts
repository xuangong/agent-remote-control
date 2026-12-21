import { Type, type Static } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';
import { LibraryAction, type LibraryView } from './account-library.js';
import type { ReviewLogEntry } from './review.js';
import { BoardItem, BoardItemEdit, BoardPlanEdit, BotId } from './bots.js';
import { Routine, ROUTINE_PROMPT_LIMIT, ROUTINE_RUNS_PER_DAY_LIMIT, ROUTINE_USD_PER_DAY_LIMIT } from './routines.js';
import { RoutineSchedule } from './routine-schedule.js';
import { ModelRates, UnattendedBudget, UnattendedSettings, UsageDay } from './unattended.js';

/**
 * A chain is the work one cause set off (bots design 7): an input the person sent to a bot, a routine's run coming due, or a bot's own
 * turn whose cause is not known. Every message between bots, bot created and turn that follows from it counts in the chain.
 */
const object = { additionalProperties: false } as const;
const count = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const time = count;
export const ChainId = Type.String({ pattern: '^c_[0-9a-f]{16}$' });
export type ChainId = Static<typeof ChainId>;
/** The bots one chain names, and the chains an account keeps. */
export const CHAIN_BOT_LIMIT = 32;
export const CHAIN_LIMIT = 100;
export const CHAIN_RETENTION_MS = 7 * 24 * 60 * 60_000;
/** The most standing approvals one chain holds. */
export const CHAIN_APPROVAL_LIMIT = 20;
/**
 * The choice a Controller adds to a bot's native tool approval, as a policy of the request: "for this chain in this folder". The person
 * choosing it allows the request once and records a standing approval in the chain (bots plan 9d).
 */
export const CHAIN_APPROVAL_POLICY = 'chain-folder';
/**
 * The same choice offered on a sub-session's request, where it is also kept on the sub-session: "this sub-session, this folder". It
 * holds for every later turn of the sub-session in that folder, whatever chain the turn belongs to, until the sub-session ends.
 */
export const SUB_SESSION_APPROVAL_POLICY = 'sub-session-folder';
/** Whether a policy of a tool approval is the chain choice, in either form. */
export const isChainApprovalPolicy = (policyId: string | undefined): boolean => policyId === CHAIN_APPROVAL_POLICY || policyId === SUB_SESSION_APPROVAL_POLICY;
/** Why the choice for a chain is refused without effect: the codes of the refusal, which the page tells the person in their words. */
export const CHAIN_APPROVAL_REFUSALS = ['chain_unknown', 'not_a_bot_session', 'chain_stopped', 'chain_approval_limit', 'chain_approval_unreachable', 'chain_approval_relay_refused', 'chain_folder_unknown', 'chain_approval_refused'] as const;
export type ChainApprovalRefusal = typeof CHAIN_APPROVAL_REFUSALS[number];

/**
 * What started the turn a bot calls from, as its Host sees it: the person's input (its message id), or input the Relay framed, whose
 * chain the Relay knows from what it delivered.
 */
export const TurnCause = Type.Union([
  Type.Object({ kind: Type.Literal('person'), messageId: Type.String({ minLength: 1, maxLength: 256 }) }, object),
  // answers: the one message from another bot that started the turn, which is not itself a reply, so the turn's final text answers it (bots design 3.3).
  Type.Object({ kind: Type.Literal('framed'), answers: Type.Optional(Type.String({ pattern: '^m[0-9a-f]{12}$' })),
    // asked: the turn answers what the person asked from another conversation; its final text is the answer (bots design 3.3, plan 8b).
    asked: Type.Optional(Type.Literal(true)) }, object),
]);
export type TurnCause = Static<typeof TurnCause>;
/** tokens: what the providers reported. costUsd: what a provider itself reported. estimatedUsd: ≈$ from the price table (routines design 11). */
export const ChainUsage = Type.Object({ tokens: count, costUsd: Type.Optional(Type.Number({ minimum: 0 })), estimatedUsd: Type.Optional(Type.Number({ minimum: 0 })) }, object);
export type ChainUsage = Static<typeof ChainUsage>;

/**
 * What the person allowed for the rest of a chain: native tool approvals of any kind, from bots of the chain working in this directory,
 * are answered allow by their Controllers. at: when the person chose it. applied: how many requests it answered.
 */
export const StandingApproval = Type.Object({ cwd: Type.String({ minLength: 1, maxLength: 4096 }), at: time, applied: count }, object);
export type StandingApproval = Static<typeof StandingApproval>;

/**
 * One chain as the Relay keeps it. cause and bot: what started it and at which bot. bots: the bots it reached, in order. depth: the
 * longest run of replies along it. stopped: when the person stopped it.
 */
export const BotChain = Type.Object({ id: ChainId, cause: Type.Union([Type.Literal('person'), Type.Literal('routine'), Type.Literal('event'), Type.Literal('bot'), Type.Literal('timer'), Type.Literal('goal')]), bot: BotId,
  bots: Type.Array(BotId, { minItems: 1, maxItems: CHAIN_BOT_LIMIT }), messages: count, turns: count, created: count, subSessions: Type.Optional(count), depth: count, usage: ChainUsage,
  startedAt: time, updatedAt: time, stopped: Type.Optional(time),
  /** Bots whose part of the chain the person stopped. */
  stoppedBots: Type.Optional(Type.Array(BotId, { maxItems: CHAIN_BOT_LIMIT })),
  /** What the person allowed for this chain; it ends with the chain. */
  approvals: Type.Optional(Type.Array(StandingApproval, { maxItems: CHAIN_APPROVAL_LIMIT })),
  /** The person's thresholds this chain passed, each told to the person once. */
  passed: Type.Optional(Type.Array(Type.Union([Type.Literal('tokens'), Type.Literal('depth'), Type.Literal('minutes')]), { maxItems: 3, uniqueItems: true })) }, object);
export type BotChain = Static<typeof BotChain>;
export const isBotChain = (value: unknown): value is BotChain => Value.Check(BotChain, value);

/**
 * The person's thresholds for a chain (bots design 7): its usage in tokens, its reply depth, and how long it has run. Passing one
 * tells the person once, as a reminder that the chain's first bot needs them; nothing stops.
 */
export const ChainThresholds = Type.Object({ tokens: Type.Optional(Type.Integer({ minimum: 1 })), depth: Type.Optional(Type.Integer({ minimum: 1, maximum: 10_000 })),
  minutes: Type.Optional(Type.Integer({ minimum: 1, maximum: 7 * 24 * 60 })) }, object);
export type ChainThresholds = Static<typeof ChainThresholds>;
export const isChainThresholds = (value: unknown): value is ChainThresholds => Value.Check(ChainThresholds, value);

/** The page's original observation, checked against the active inbox at commit. */
const boardId = Type.String({ minLength: 1, maxLength: 256 });
export const BoardObservation = Type.Object({ teamId: boardId, seatId: boardId, hostId: boardId, providerId: boardId,
  nativeSessionId: Type.String({ minLength: 1, maxLength: 512 }), planVersion: count, item: BoardItem }, object);
export type BoardObservation = Static<typeof BoardObservation>;
export const BOARD_ITEM_CONFLICT = 'Board or item changed. Read the item again and reassess before retrying.';

/**
 * What the person does from the audit (bots design 7). stop: the chain's waiting messages are withdrawn, its running turns stopped and
 * its sub-sessions' running turns interrupted; a bot's later call in it is refused. stop_bot: the same for one bot's part. pause_bot and resume_bot: a
 * standing bot's inbox holds its messages until resumed.  update_board: the person edits a standing bot's items and plan note. set_chief: a standing bot moves to another standing bot as its chief, or to the person (null).
 */
export const ChainAction = Type.Union([
  Type.Object({ action: Type.Literal('stop'), chainId: ChainId }, object),
  Type.Object({ action: Type.Literal('stop_bot'), chainId: ChainId, botId: BotId }, object),
  Type.Object({ action: Type.Literal('pause_bot'), botId: BotId }, object),
  // Stop everything a standing bot runs: its turn, its sub-sessions, their and its background work, its routine runs; with staff, its staff's too.
  Type.Object({ action: Type.Literal('stop_all'), botId: BotId, staff: Type.Optional(Type.Boolean()), reason: Type.Optional(Type.String({ minLength: 1, maxLength: 300 })) }, object),
  Type.Object({ action: Type.Literal('resume_bot'), botId: BotId }, object),
  Type.Object({ action: Type.Literal('set_chief'), botId: BotId, chief: Type.Union([BotId, Type.Null()]) }, object),
  // The person marks a standing bot that reports to them as their primary bot (replacing the one before), or clears the mark.
  Type.Object({ action: Type.Literal('set_primary'), botId: BotId, primary: Type.Boolean() }, object),
  // The person writes a standing bot's board as the person; the bots the write changes are told, as when a bot writes it.
  Type.Object({ action: Type.Literal('update_board'), botId: BotId, items: Type.Optional(Type.Array(BoardItemEdit, { minItems: 1, maxItems: 10 })), plan: Type.Optional(BoardPlanEdit) }, object),
  Type.Object({ action: Type.Literal('update_board'), botId: BotId, ifItem: BoardObservation, items: Type.Array(
    Type.Object({ ...BoardItemEdit.properties, key: BoardItem.properties.key, version: BoardItem.properties.version }, object), { minItems: 1, maxItems: 1 }) }, object),
  Type.Object({ action: Type.Literal('set_thresholds'), thresholds: ChainThresholds }, object),
  Type.Object({ action: Type.Literal('revoke_approval'), chainId: ChainId, cwd: StandingApproval.properties.cwd }, object),
  // The person's own routines of a standing bot (routines design 6, 10): set one by name, pause or resume it, delete it, or run it now as a test.
  Type.Object({ action: Type.Literal('routine_set'), botId: BotId, name: Type.String({ minLength: 1, maxLength: 60 }), schedule: RoutineSchedule, prompt: Type.Optional(Type.String({ minLength: 1, maxLength: ROUTINE_PROMPT_LIMIT })),
    // null explicitly selects the bot's own session even when new routines default to another model.
    model: Type.Optional(Type.Union([Type.String({ minLength: 1, maxLength: 256 }), Type.Null()])), timeZone: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })), maxRunsPerDay: Type.Optional(Type.Integer({ minimum: 1, maximum: ROUTINE_RUNS_PER_DAY_LIMIT })),
    maxUsdPerDay: Type.Optional(Type.Number({ minimum: 0.01, maximum: ROUTINE_USD_PER_DAY_LIMIT })),
    untilMinutes: Type.Optional(Type.Integer({ minimum: 1, maximum: 30 * 24 * 60 })), paused: Type.Optional(Type.Boolean()), workspace: Type.Optional(Type.Literal('same')) }, object),
  // The person replaces a webhook routine's secret: the old address stops working, and the answer carries the new one once.
  Type.Object({ action: Type.Literal('routine_rotate_hook'), botId: BotId, name: Type.String({ minLength: 1, maxLength: 60 }) }, object),
  // The person changes the unattended settings: the fields given are replaced, null removes one; bots and prices are merged by key.
  Type.Object({ action: Type.Literal('set_unattended'), patch: Type.Object({
    timeZone: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })), paused: Type.Optional(Type.Boolean()), reflection: Type.Optional(Type.Boolean()), absenceDays: Type.Optional(Type.Integer({ minimum: 0, maximum: 365 })),
    budget: Type.Optional(Type.Union([UnattendedBudget, Type.Null()])), defaultPrice: Type.Optional(Type.Union([ModelRates, Type.Null()])),
    prices: Type.Optional(Type.Record(Type.String({ minLength: 1, maxLength: 256 }), Type.Union([ModelRates, Type.Null()]), { maxProperties: 50 })),
    bots: Type.Optional(Type.Record(Type.String({ minLength: 1, maxLength: 64 }), Type.Object({ paused: Type.Optional(Type.Boolean()), budget: Type.Optional(Type.Union([UnattendedBudget, Type.Null()])),
      model: Type.Optional(Type.Union([Type.String({ minLength: 1, maxLength: 256 }), Type.Null()])) }, object), { maxProperties: 50 })),
    backgroundModels: Type.Optional(Type.Record(Type.String({ minLength: 1, maxLength: 128 }), Type.Union([Type.String({ minLength: 1, maxLength: 256 }), Type.Null()]), { maxProperties: 20 })),
    allowMoreToday: Type.Optional(Type.Number({ minimum: 0, maximum: 1_000_000 })) }, object) }, object),
  Type.Object({ action: Type.Literal('routine_pause'), botId: BotId, name: Type.String({ minLength: 1, maxLength: 60 }), paused: Type.Boolean() }, object),
  Type.Object({ action: Type.Literal('routine_delete'), botId: BotId, name: Type.String({ minLength: 1, maxLength: 60 }) }, object),
  Type.Object({ action: Type.Literal('routine_test'), botId: BotId, name: Type.String({ minLength: 1, maxLength: 60 }) }, object),
  // The person undoes one entry of a review's journal: the item goes back to what it read before, unless it changed since.
  Type.Object({ action: Type.Literal('review_undo'), botId: BotId, entry: Type.Integer({ minimum: 0, maximum: 1000 }) }, object),
  ...LibraryAction.anyOf,
]);
export type ChainAction = Static<typeof ChainAction>;
export const isChainAction = (value: unknown): value is ChainAction => Value.Check(ChainAction, value);
/**
 * The background model of one provider as the Hosts list it: the options with the cost of a reference run, the model automatic would choose, and why there is none
 * (`no priced model`, `no model list`), and what the account's setting resolves to. `label` is the provider's name as its Host declares it; `listed` is false while no Host has said what the provider offers.
 */
export interface BackgroundModelChoices {
  label?: string; listed: boolean; models: Array<{ value: string; usd?: number }>; automatic?: string; flag?: 'no priced model' | 'no model list';
  /** What the account's setting resolves to for this provider now (no bot or routine choice applied): the model or none (the bot's own), why, and what was skipped. */
  resolved: { model?: string; source: 'account' | 'automatic' | 'fallback'; flags?: string[] };
}
/**
 * What the person sees of unattended work: the settings, today's and the month's usage by bot, the provider limits that stand, the scopes
 * that reached a cap (`account` or a bot id, for `day` or `month`), and the models priced by the default price.
 */
export interface UnattendedView {
  settings: UnattendedSettings; timeZone: string; day: string;
  today: { usd: number; bots: Record<string, UsageDay> }; month: { usd: number; bots: Record<string, UsageDay> };
  limits: Array<{ provider: string; resetsAt?: number }>; tripped: Array<{ scope: string; period: 'day' | 'month' }>; unpriced: string[]; absent?: true;
  /** What each provider of the account's bots offers for background work, by provider id. */
  backgroundModels?: Record<string, BackgroundModelChoices>;
  /** When present, background sub-sessions run on this provider regardless of the owner. */
  workerProvider?: string;
}
/** The audit's view: the account's chains, newest first, the names of their bots, and which standing bots are paused. */
export interface ChainView { chains: BotChain[]; names: Record<string, string>; paused: string[]; thresholds: ChainThresholds; routines?: Record<string, Routine[]>; unattended?: UnattendedView; library?: LibraryView;
  /** What each bot's self-reviews wrote, newest last, as the person undoes it. */
  reviews?: Record<string, ReviewLogEntry[]> }
