/**
 * Moving a bot to another Host (`docs/current/agent-remote/components/bot-migration.md`).
 *
 * The person, or the bot with the person's confirmation, moves a bot's main session to another Host and, if wanted, another provider. The bot
 * first reaches a checkpoint and reports it (`report_move_readiness`); then the Relay starts a new main session on the target, makes it the
 * bot's main session and tells it where it came from. The bot keeps its id, name, mission, memory, board, routines and group.
 *
 * This module holds what both the Relay and the page read: the one refusal rule (`moveRefusal`) with its vector table in
 * `testing/bot-migration.vectors.ts`, the limits, the wire shapes of the move routes and the texts the Relay frames for the bot.
 */
import { Type, type Static } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';
import { MoveReadiness } from './move-readiness.js';

const object = { additionalProperties: false } as const;
const ms = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const code = Type.String({ minLength: 1, maxLength: 256 });

/** One move per bot per hour. */
export const MOVE_COOLDOWN_MS = 60 * 60_000;
/** How long the Relay waits for the bot to report whether it reached its checkpoint. */
export const MOVE_READINESS_WAIT_MS = 10 * 60_000;
/** How long a ready bot's last turn may run before the move gives up waiting for it to end. */
export const MOVE_IDLE_WAIT_MS = 10 * 60_000;
/** The moves a bot keeps, oldest dropped first: the chain its main session reads its predecessors through. */
export const BOT_MOVES_KEPT = 20;
/** A bot's proposal waits this long for the person. */
export const MOVE_PROPOSAL_MS = 24 * 60 * 60_000;
export const MOVE_REASON_LIMIT = 500;
export const MOVE_HANDOFF_LIMIT = 4000;
/** How many of the predecessor's last turns the opening note quotes, and how much of each. */
export const MOVE_GIST_TURNS = 6;
export const MOVE_GIST_TEXT_LIMIT = 400;
/** One page of `read_predecessor`. */
export const PREDECESSOR_PAGE_LIMIT = 40;
export const PREDECESSOR_TEXT_LIMIT = 2000;

/** Where a bot's main session was or is: a session of a provider on a Host. */
export const MovePlace = Type.Object({ hostId: code, providerId: code, nativeSessionId: code }, object);
export type MovePlace = Static<typeof MovePlace>;
/** One move of a bot, kept with its board: from where, to where, when, and who asked for it. */
export const BotMove = Type.Object({ at: ms, from: MovePlace, to: MovePlace, by: Type.Union([Type.Literal('person'), Type.Literal('bot')]) }, object);
export type BotMove = Static<typeof BotMove>;

/** Why a move cannot start now; the page words each code, the Relay answers it with 409. */
export const MOVE_REFUSALS = ['move_in_progress', 'move_cooldown', 'target_same', 'target_unknown', 'target_offline', 'target_provider_missing', 'target_overloaded',
  'target_not_ready', 'bot_working', 'bot_needs_you', 'source_no_journal'] as const;
export type MoveRefusal = typeof MOVE_REFUSALS[number];

/** What the refusal rule reads. `target` is undefined for a Host the account does not have. */
export interface MoveFacts {
  now: number;
  /** A move of this bot has started and not ended. */
  active: boolean;
  /** When the bot last moved. */
  lastMoveAt?: number;
  /** The target is where the bot is now: the same Host and provider. */
  same: boolean;
  target?: { online: boolean; overloaded: boolean; providerPresent: boolean };
  /** The target folder passed its readiness check (`moveReadiness`); undefined when it was not checked. */
  targetReady?: boolean;
  /** What the bot's main session is doing now. */
  activity: 'idle' | 'working' | 'needs_you';
  /** The bot's main session has a journal head on the Relay, which its successor reads. */
  sourceJournal: boolean;
}

/** The one rule: the first refusal that applies, or undefined when the move may start. */
export function moveRefusal(facts: MoveFacts): MoveRefusal | undefined {
  if (facts.active) return 'move_in_progress';
  if (facts.lastMoveAt !== undefined && facts.now - facts.lastMoveAt < MOVE_COOLDOWN_MS) return 'move_cooldown';
  if (facts.same) return 'target_same';
  if (!facts.target) return 'target_unknown';
  if (!facts.target.online) return 'target_offline';
  if (!facts.target.providerPresent) return 'target_provider_missing';
  if (facts.target.overloaded) return 'target_overloaded';
  if (facts.targetReady === false) return 'target_not_ready';
  if (facts.activity === 'working') return 'bot_working';
  if (facts.activity === 'needs_you') return 'bot_needs_you';
  if (!facts.sourceJournal) return 'source_no_journal';
  return undefined;
}
/** The Relay's English for a refusal, for a bot and for a page that does not know the code. */
export const MOVE_REFUSAL_WORDS: Record<MoveRefusal, string> = {
  move_in_progress: 'A move of this bot is already under way.',
  move_cooldown: 'This bot moved less than an hour ago; a bot moves at most once an hour.',
  target_same: 'The bot already works there with that agent.',
  target_unknown: 'No computer of this account has that id.',
  target_offline: 'That computer is not connected.',
  target_provider_missing: 'That computer does not offer the chosen agent.',
  target_overloaded: 'That computer is overloaded (little free memory or busy CPU).',
  target_not_ready: 'The folder on that computer is not ready for the move.',
  bot_working: 'The bot is in the middle of a turn; move it once the turn ends.',
  bot_needs_you: 'The bot is waiting for you; answer or dismiss its request first.',
  source_no_journal: 'The Relay keeps no history of the bot\'s conversation yet, so its successor could not read it. Open the bot once and try again.',
};

/** The phases of a move: waiting for the bot's checkpoint, refused by the bot, moving, done, or failed with a code. */
export const MOVE_PHASES = ['checkpoint', 'not_ready', 'moving', 'moved', 'failed'] as const;
export type MovePhase = typeof MOVE_PHASES[number];
/** Codes a move fails with after it started. */
export const MOVE_FAILURES = ['readiness_timeout', 'idle_timeout', 'create_failed', 'rebind_failed', 'move_failed', 'bot_gone', 'target_not_ready'] as const;
export type MoveFailure = typeof MOVE_FAILURES[number];

export const MoveTarget = Type.Object({ hostId: code, providerId: code, cwd: Type.String({ minLength: 1, maxLength: 4096 }) }, object);
export type MoveTarget = Static<typeof MoveTarget>;
/** A bot's own proposal to move, waiting for the person to confirm it. */
export const MoveProposal = Type.Object({ at: ms, hostId: code, providerId: code, cwd: Type.Optional(Type.String({ minLength: 1, maxLength: 4096 })), reason: Type.String({ minLength: 1, maxLength: MOVE_REASON_LIMIT }),
  /** The target's readiness check when the bot proposed the move. */
  readiness: Type.Optional(MoveReadiness) }, object);
export type MoveProposal = Static<typeof MoveProposal>;
/** A bot's move as the page reads it: the one under way or the last one that ended, the bot's proposal, its moves (newest first) and when it may move again. */
export const MoveStatus = Type.Object({
  botId: code,
  /** Where the bot's main session is now, with its working directory when the Relay knows it. */
  current: Type.Object({ hostId: code, providerId: code, cwd: Type.Optional(Type.String({ minLength: 1, maxLength: 4096 })) }, object),
  move: Type.Optional(Type.Object({ phase: Type.Union(MOVE_PHASES.map(value => Type.Literal(value))), target: MoveTarget, by: Type.Union([Type.Literal('person'), Type.Literal('bot')]),
    startedAt: ms, updatedAt: ms, deadline: Type.Optional(ms),
    /** The bot's words for a checkpoint it could not reach, or the Relay's for a failure. */
    reason: Type.Optional(Type.String({ minLength: 1, maxLength: MOVE_REASON_LIMIT })), failure: Type.Optional(Type.Union(MOVE_FAILURES.map(value => Type.Literal(value)))),
    /** The target's last readiness check: at the start, and again with the branch once the bot reported ready. */
    readiness: Type.Optional(MoveReadiness) }, object)),
  proposal: Type.Optional(MoveProposal),
  moves: Type.Array(BotMove, { maxItems: BOT_MOVES_KEPT }),
  nextMoveAt: Type.Optional(ms),
}, object);
export type MoveStatus = Static<typeof MoveStatus>;
export const isMoveStatus = (value: unknown): value is MoveStatus => Value.Check(MoveStatus, value);
export const isMoveTarget = (value: unknown): value is MoveTarget => Value.Check(MoveTarget, value);

const line = (text: string) => text.replace(/[\r\n\]]+/g, ' ').trim() || '…';
const clip = (text: string, limit: number) => text.length > limit ? `${text.slice(0, limit - 1)}…` : text;

/** What the bot is asked before a move: reach a checkpoint, then report with `report_move_readiness`. */
export function moveCheckpointText(input: { target: string; provider: string; by: 'person' | 'bot' }): string {
  return [`[Move · checkpoint · ${input.by === 'person' ? 'the person moves you' : 'the person confirmed your proposal to move'} to ${line(input.target)} with ${line(input.provider)}]`,
    'Before your main session moves to that computer, reach a checkpoint:',
    '- let your native subagents finish, or stop them: they live in this process and cannot move;',
    '- leave your sub-sessions running where they are: they stay yours after the move;',
    '- commit your code and push it to a branch the other computer can fetch;',
    '- write a handoff note for your successor (what you were doing, what is next, where things are) and bring your board up to date.',
    'Then call report_move_readiness with ready true, your handoff note and the branch, or with ready false and the reason. Your next session starts from your note, your board and the gist of your last turns, and can read your whole conversation with read_predecessor.'].join('\n');
}

/** The first input of the bot's new main session. */
export function moveOpeningText(input: { name: string; from: { host: string; provider: string }; to: { host: string; provider: string }; at: string; handoff?: string; branch?: string;
  board: ReadonlyArray<{ key: number; title: string; status: string }>; gist: ReadonlyArray<{ role: 'person' | 'bot'; text: string }> }): string {
  const board = input.board.length ? input.board.map(item => `- ${item.key}. ${line(item.title)} (${item.status})`).join('\n') : '- (no open items)';
  const gist = input.gist.length ? input.gist.map(turn => `- ${turn.role === 'person' ? 'Person' : 'You'}: ${clip(line(turn.text), MOVE_GIST_TEXT_LIMIT)}`).join('\n') : '- (nothing was read)';
  return [`[Move · you moved here · ${line(input.name)} from ${line(input.from.host)} (${line(input.from.provider)}) to ${line(input.to.host)} (${line(input.to.provider)}) at ${input.at}]`,
    'You are the same bot, now in a new main session on this computer: your name, mission, memory, board, routines and sub-sessions are unchanged.',
    input.branch ? `Your code is on branch ${line(input.branch)}: fetch it and check it out in this folder before you work on it.` : 'Your predecessor named no branch; check the state of this folder before you work in it.',
    'Handoff note from your predecessor:', clip(input.handoff?.trim() || '(none was written)', MOVE_HANDOFF_LIMIT),
    'Your open board items:', board,
    'The gist of your last turns:', gist,
    'Read your predecessor\'s whole conversation with read_predecessor when you need more (paged, searchable, back through earlier moves). Then carry on.'].join('\n');
}
