/**
 * Routines (routines design 3): the work a bot does when its schedule says so, and what the Relay keeps of each run. A routine is stored
 * on the bot's inbox. Its due time is kept as `dueAt`, computed by `nextRun`; a run is one message to the bot's session, in a chain of
 * its own, and the routine keeps the last `ROUTINE_RUNS_KEPT` runs.
 */
import { Type, type Static } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';
import { RoutineSchedule } from './routine-schedule.js';

/** Durable marker for the one reminder when the main session has not reported a terminal outcome. */
export const MISSING_MAIN_REPORT = 'No main turn result yet. Check the original session and chain before retrying.';

// A Host without a model list accepts free text. Respect an explicit list when it has one.
export function defaultRoutineModel(providerId: string | undefined, offered?: readonly string[]): string | undefined {
  const model = 'gpt-6-luna';
  return providerId === 'codex' && (!offered?.length || offered.includes(model)) ? model : undefined;
}

const strict = { additionalProperties: false } as const;
const time = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const count = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
export const ROUTINE_RUNS_KEPT = 20;
export const isCommunicationReport = (routine: Pick<Routine, 'id' | 'by'>) => routine.by === 'system' && routine.id === 'communication';
export const COMMUNICATION_REPORT = 'Communication report';
export const ROUTINES_PER_BOT = 20;
export const ROUTINE_PROMPT_LIMIT = 2000;
/** The most runs one routine starts in a day unless its own limit is lower: a bound of the system, not a budget. */
export const ROUTINE_RUNS_PER_DAY_LIMIT = 200;
/** Webhooks: the body a call may carry, the events one run takes, how far apart event runs start, and the calls one URL answers in an hour. */
export const HOOK_BODY_LIMIT = 8192;
/** A GitHub delivery may be larger (a push lists its commits); it is reduced to a few fields before anything is kept. */
export const HOOK_GITHUB_BODY_LIMIT = 256 * 1024;
/** How far a signed call's timestamp may be from the Relay's clock. */
export const HOOK_SIGNATURE_WINDOW_MS = 5 * 60_000;
export const HOOK_BATCH_LIMIT = 20;
export const HOOK_EVENT_CHARS = 2000;
export const HOOK_MIN_GAP_MS = 5 * 60_000;
export const HOOK_CALLS_PER_HOUR = 60;
/** The work routine's heartbeat: its first interval, the floor while all open items wait, the longest it backs off to, and the days of cost it keeps. */
export const WORK_BASE_MINUTES = 5;
export const WORK_WAITING_MINUTES = 30;
export const WORK_MAX_MINUTES = 120;
export const WORK_USAGE_DAYS = 35;
/** Wakes of the main session the work routine asks for within this many minutes of its last one wait and go as one, unless a signal is urgent. */
export const WORK_BATCH_MINUTES = 30;
/** A routine's daily ≈$ cap when it sets none: the self-review's, and every other routine's. */
export const REVIEW_USD_PER_DAY = 1;
export const ROUTINE_USD_PER_DAY = 5;
export const ROUTINE_USD_PER_DAY_LIMIT = 10_000;
/** What a run carries to the next run of its routine: its summary, at most this long. */
export const ROUTINE_CARRY_CHARS = 1500;
/**
 * The marker a run in a sub-session of its own ends with when it found nothing that needs its bot: its result is kept on the run and never
 * reaches the bot (as Hermes Agent's cron does). It counts when it is the whole final text, or its first or last line.
 */
export const ROUTINE_SILENT = '[SILENT]';
export function routineSilent(text: string | undefined): boolean {
  const lines = (text ?? '').trim().split('\n').map(line => line.trim()).filter(Boolean);
  return lines.length > 0 && (lines[0] === ROUTINE_SILENT || lines.at(-1) === ROUTINE_SILENT);
}
/** The most items the heartbeat remembers as named: a board's open items. */
export const WORK_JUDGED_LIMIT = 50;
/** What a work run did: nothing (no signal), a triage that woke nobody, or woke the bot's main session. */
export const WorkOutcome = Type.Union([Type.Literal('skipped'), Type.Literal('triage'), Type.Literal('woke')]);
export type WorkOutcome = Static<typeof WorkOutcome>;
/** The interval of the work routine after `step` runs that woke nobody: it doubles from the floor and stops at the longest. */
export const workInterval = (step: number, floor: number): number => Math.min(WORK_MAX_MINUTES, floor * 2 ** Math.min(Math.max(0, step), 10));

/**
 * One run. dueAt: when the schedule said it was due. waiting: due and queued for the bot, not yet taken. running: taken, the chain's turns
 * have not ended. done and failed: the first turn ended (failed carries a reason). skipped: not started, with the reason (overlap, paused,
 * budget, provider limit, absence). missed: how many earlier due times this run stands for (the Host was away).
 */
export const RoutineRun = Type.Object({
  n: Type.Integer({ minimum: 1 }), trigger: Type.Union([Type.Literal('schedule'), Type.Literal('event'), Type.Literal('test')]), dueAt: time,
  state: Type.Union([Type.Literal('waiting'), Type.Literal('running'), Type.Literal('done'), Type.Literal('failed'), Type.Literal('skipped')]),
  startedAt: Type.Optional(time), endedAt: Type.Optional(time), reason: Type.Optional(Type.String({ minLength: 1, maxLength: 120 })), chain: Type.Optional(Type.String({ pattern: '^c_[0-9a-f]{16}$' })),
  model: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })), missed: Type.Optional(Type.Integer({ minimum: 1 })),
  /** Why the run used `model`: the routine named it, the bot's override, the account's choice for the provider, the cheapest priced model, or none was found (the bot's own model). */
  modelSource: Type.Optional(Type.Union([Type.Literal('routine'), Type.Literal('bot'), Type.Literal('account'), Type.Literal('automatic'), Type.Literal('fallback')])),
  /** A run that goes to a sub-session and could not start yet (its Host is away): when the Relay last tried. */
  tried: Type.Optional(time),
  /** Aggregate-only input frozen until the reporting session starts, so retries have identical input. */
  reportFacts: Type.Optional(Type.String({ maxLength: 2048 })),
  /** How many webhook events this run carries. */
  events: Type.Optional(Type.Integer({ minimum: 1 })),
  /** The events themselves, kept only while the run waits for its sub-session to start, and how many more were left out. */
  payloads: Type.Optional(Type.Array(Type.String({ maxLength: HOOK_EVENT_CHARS }), { maxItems: HOOK_BATCH_LIMIT })), left: Type.Optional(Type.Integer({ minimum: 1 })),
  /** A work run only: what it did, and the signals that started it. */
  outcome: Type.Optional(WorkOutcome), signal: Type.Optional(Type.String({ minLength: 1, maxLength: 240 })),
  /** What the run's own turn used: tokens, the estimated cost in ≈$, and where the estimate is soft. */
  tokens: Type.Optional(count), usd: Type.Optional(Type.Number({ minimum: 0 })), flags: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 40 }), { maxItems: 6 })),
  /**
   * The run's follow-on work: the one turn it woke in the bot's main session, counted apart from the run's own turn and outside the routine's daily
   * tally (what that turn set other bots and sub-sessions to do is the bot's own work). Every run settled since the split has it, zero when nothing followed; a settled run with a cost and none recorded its whole chain.
   */
  followOn: Type.Optional(Type.Object({ turns: count, tokens: count, usd: Type.Number({ minimum: 0 }) }, strict)),
  /**
   * When the turn the run woke in its bot's main session ended (the run's own turn, or the turn that read its triage's wake or its sub-session's
   * result). The run's follow-on work ends there for that session: its later turns, whatever message starts them, are not the run's.
   */
  wokenTurnEndedAt: Type.Optional(time),
}, strict);
export type RoutineRun = Static<typeof RoutineRun>;

/**
 * A routine. by: who made it (the person, the bot itself, or the Relay for the work routine). work: the quiet routine the Relay keeps while the bot
 * has open board items. model: the model its runs use, the bot's own when empty. timeZone: where daily and weekdays times are read, the account's
 * when empty. anchor: when it began counting (for `every`). dueAt: the next time it is due; none for an event routine or a once routine that ran.
 * finished: a once routine that ran. missed: due times that passed while the bot could not be reached, delivered as one run.
 */
export const Routine = Type.Object({
  id: Type.String({ minLength: 1, maxLength: 40 }), name: Type.String({ minLength: 1, maxLength: 60 }), prompt: Type.Optional(Type.String({ minLength: 1, maxLength: ROUTINE_PROMPT_LIMIT })),
  schedule: RoutineSchedule, by: Type.Union([Type.Literal('person'), Type.Literal('bot'), Type.Literal('system')]),
  model: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })), timeZone: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
  paused: Type.Optional(Type.Literal(true)), work: Type.Optional(Type.Literal(true)), review: Type.Optional(Type.Literal(true)), finished: Type.Optional(Type.Literal(true)),
  /** A webhook routine's address: its id (in the URL) and the hash of its secret, which is never kept. */
  hook: Type.Optional(Type.Object({ id: Type.String({ pattern: '^[0-9a-f]{12}$' }), hash: Type.String({ pattern: '^[0-9a-f]{64}$' }),
    /** The signing secret of a signed or GitHub routine, encrypted with a key only its address's secret gives, so the Relay reads it only on a call to that address. */
    signing: Type.Optional(Type.String({ pattern: '^[A-Za-z0-9_-]{16}\\.[A-Za-z0-9_-]{40,64}\\.[A-Za-z0-9_-]{22}$' })) }, strict)),
  /** Events received and not yet run (at most HOOK_BATCH_LIMIT), how many more were left out, and when the last event run started. */
  events: Type.Optional(Type.Array(Type.String({ maxLength: HOOK_EVENT_CHARS }), { maxItems: HOOK_BATCH_LIMIT })), eventsDropped: Type.Optional(Type.Integer({ minimum: 1 })), lastEventAt: Type.Optional(time),
  /** Where an event routine's sub-session works: read only unless the person allows changes. */
  workspace: Type.Optional(Type.Literal('same')),
  /**
   * The work routine's heartbeat: a digest of the board as the last check saw it, the runs since that woke nobody, when a signal last started a run, when a
   * run last woke the main session, and the items a check named (with when each had last changed and the run that named it), which are no signal again until they change.
   */
  beat: Type.Optional(Type.Object({ watch: Type.String({ pattern: '^[0-9a-f]{16}$' }), step: Type.Integer({ minimum: 0, maximum: 10 }), checkedAt: Type.Optional(time), wokeAt: Type.Optional(time),
    judged: Type.Optional(Type.Array(Type.Object({ key: Type.Integer({ minimum: 1 }), at: time, run: Type.Integer({ minimum: 1 }) }, strict), { maxItems: WORK_JUDGED_LIMIT })) }, strict)),
  /** What the routine's runs' own turns cost by local day (the latest WORK_USAGE_DAYS), from recorded usage and the price table: every routine keeps one, for its daily cap. */
  usage: Type.Optional(Type.Array(Type.Object({ day: Type.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' }), usd: Type.Number({ minimum: 0 }), tokens: count, runs: count }, strict), { maxItems: WORK_USAGE_DAYS })),
  anchor: time, dueAt: Type.Optional(time), endsAt: Type.Optional(time), missed: Type.Optional(Type.Integer({ minimum: 1 })),
  maxRunsPerDay: Type.Optional(Type.Integer({ minimum: 1, maximum: ROUTINE_RUNS_PER_DAY_LIMIT })),
  /** The routine's own daily ≈$ cap: once its tally for the local day reaches it, its due times are skipped until the next day. `routineDailyCap` when none is set. */
  maxUsdPerDay: Type.Optional(Type.Number({ minimum: 0.01, maximum: ROUTINE_USD_PER_DAY_LIMIT })),
  /**
   * What the last finished run carries to the next one (design E): its summary and the time it read up to. The next run reads only what changed
   * since then (board since, unread content of sessions) and builds on the summary instead of reading everything again.
   */
  carry: Type.Optional(Type.Object({ run: Type.Integer({ minimum: 1 }), at: time, summary: Type.String({ minLength: 1, maxLength: ROUTINE_CARRY_CHARS }) }, strict)),
  runCount: count, runs: Type.Array(RoutineRun, { maxItems: ROUTINE_RUNS_KEPT }),
}, strict);
export type Routine = Static<typeof Routine>;
export const isRoutine = (value: unknown): value is Routine => Value.Check(Routine, value);
/** A routine's daily ≈$ cap: its own, else the self-review's or every other routine's default. */
export const routineDailyCap = (routine: Pick<Routine, 'maxUsdPerDay' | 'review'>): number => routine.maxUsdPerDay ?? (routine.review ? REVIEW_USD_PER_DAY : ROUTINE_USD_PER_DAY);
/** What a routine spent on a local day, from its tally. */
export const routineSpent = (routine: Pick<Routine, 'usage'>, day: string): number => routine.usage?.find(row => row.day === day)?.usd ?? 0;

/**
 * When the Relay began to keep a run's own turn apart from its chain's follow-on work: 0.3.49 reached the Relay at 2026-12-11 11:42:34 UTC.
 * A run settled before then recorded its whole chain (up to then) as its own figures, and the turns after then as follow-on work.
 */
export const FOLLOW_ON_SINCE = Date.UTC(2026, 11, 11, 11, 42, 34);
/** What a run cost, as it is shown: its own turn and its follow-on work, or for a run settled before the split one figure for its whole chain. */
export type RunCost = { own?: { tokens?: number; usd?: number }; followOn?: { turns: number; tokens: number; usd: number }; wholeChain?: { tokens: number; usd: number } };
export function runCost(run: RoutineRun): RunCost {
  if (run.tokens === undefined && run.usd === undefined && !run.followOn) return {};
  if (run.endedAt !== undefined && run.endedAt < FOLLOW_ON_SINCE) return { wholeChain: { tokens: (run.tokens ?? 0) + (run.followOn?.tokens ?? 0), usd: (run.usd ?? 0) + (run.followOn?.usd ?? 0) } };
  return { ...(run.tokens !== undefined || run.usd !== undefined ? { own: { ...(run.tokens !== undefined ? { tokens: run.tokens } : {}), ...(run.usd !== undefined ? { usd: run.usd } : {}) } } : {}), ...(run.followOn?.turns ? { followOn: run.followOn } : {}) };
}

type WorkUsage = NonNullable<Routine['usage']>;
/** Adds what a run used to its day in the work routine's tally, keeping the latest `WORK_USAGE_DAYS` days. */
export function addWorkUsage(usage: WorkUsage | undefined, day: string, add: { usd?: number; tokens?: number; runs?: number }): WorkUsage {
  const next = (usage ?? []).map(row => ({ ...row })), row = next.find(item => item.day === day) ?? (next.push({ day, usd: 0, tokens: 0, runs: 0 }), next.at(-1)!);
  row.usd += add.usd ?? 0; row.tokens += add.tokens ?? 0; row.runs += add.runs ?? 0;
  return next.sort((a, b) => a.day.localeCompare(b.day)).slice(-WORK_USAGE_DAYS);
}
/** What the work routine cost on a day (a local day key) and in that day's month. */
export function workUsageTotals(usage: WorkUsage | undefined, day: string): { today: { usd: number; tokens: number; runs: number }; month: { usd: number; tokens: number; runs: number } } {
  const out = { today: { usd: 0, tokens: 0, runs: 0 }, month: { usd: 0, tokens: 0, runs: 0 } };
  for (const row of usage ?? []) {
    if (row.day.slice(0, 7) !== day.slice(0, 7)) continue;
    for (const part of row.day === day ? [out.today, out.month] : [out.month]) { part.usd = Math.round((part.usd + row.usd) * 1e9) / 1e9; part.tokens += row.tokens; part.runs += row.runs; }
  }
  return out;
}
