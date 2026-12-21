import { Type, type Static } from '@sinclair/typebox';
import { NativeSessionRef } from './session-succession.js';
import { Value } from '@sinclair/typebox/value';
import { checkTolerant, dropUnknown } from './tolerant-read.js';
import { BotId, BotGuidance, BotMission, BotName, Board, Page, PAGES_PER_BOT } from './bots.js';
import { ChainId } from './chains.js';
import { BotSaid } from './bot-thread.js';
import { Routine, ROUTINES_PER_BOT } from './routines.js';
import { MemoryShelf } from './memory-tiers.js';
import { BotMove, BOT_MOVES_KEPT } from './bot-migration.js';
import { FIRST_REPLY_KEPT, FirstReplyMs } from './first-reply.js';
import { ReviewCount, ReviewLogEntry, REVIEW_LOG_KEPT } from './review.js';
import { TaskBrief, ASK_LIMIT, WORK_LOG_KEEP, WORK_LOG_QUESTION_LIMIT, WORK_LOG_ANSWER_LIMIT, AssistantMessageId, ASSISTANT_MESSAGE_LIMIT, ROOM_TRANSCRIPT_LIMIT, ROOM_TURN_LIMIT, TaskTitle, TeamTask, SubSessionFork, isTeamTask } from './task.js';
import { withFallback } from './tolerant-read.js';
const object = { additionalProperties: false } as const;
const id = Type.String({ minLength: 1, maxLength: 256 });
const short = Type.String({ maxLength: 2048 });
const text = Type.String({ minLength: 1, maxLength: 16000 });
const enumOf = <T extends string>(...values: T[]) => Type.Union(values.map(value => Type.Literal(value)));
const gitObject = Type.String({ pattern: '^[0-9a-f]{7,64}$' });
export const TeamSource = Type.Object({ hostId: id, providerId: id, nativeSessionId: id, title: Type.String({ minLength: 1, maxLength: 256 }) }, object);
export type TeamSource = Static<typeof TeamSource>;
/** Where a sub-session works beside its bot: the same directory, its own worktree at a commit, or another machine's clone. */
export const TeamMemberWorkspace = Type.Union([
  Type.Object({ kind: Type.Literal('shared') }, object),
  Type.Object({ kind: Type.Literal('worktree'), commit: gitObject }, object),
  Type.Object({ kind: Type.Literal('remote'), commit: gitObject, repository: Type.String({ minLength: 1, maxLength: 2048 }),
    /** The bundle of the commit the worker's Host uploaded, granted to this member. */
    bundle: Type.Optional(id) }, object),
]);
export type TeamMemberWorkspace = Static<typeof TeamMemberWorkspace>;
export const TeamMember = Type.Object({
  /** requester: an existing main session, bound where it is (a task's owner, a link's or room's assistant, a bot's inbox). */
  id, hostId: id, providerId: id, role: enumOf('leader', 'member', 'requester'), name: Type.String({ minLength: 1, maxLength: 256 }),
  responsibility: short, cwd: Type.Optional(short), nativeSessionId: Type.Optional(NativeSessionRef.properties.nativeSessionId),
  creation: enumOf('reserved', 'ready', 'unknown', 'abandoned'), activity: enumOf('unknown', 'idle', 'busy'),
  summary: short, updatedAt: Type.Number(), error: Type.Optional(short),
  model: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })), reasoningEffort: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
  /** The session must not write its working directory. */
  access: Type.Optional(Type.Literal('read_only')), workspace: Type.Optional(TeamMemberWorkspace),
  /** The chain of the latest input the Relay delivered to this member's session, and when (bots design 7). */
  chain: Type.Optional(Type.Object({ id: ChainId, at: Type.Number() }, object)),
  /** The person stopped what this member's session runs: its Host stops a running turn once for each value. */
  interrupt: Type.Optional(Type.Number()),
  /** While its session is busy: when the turn started, and when its current step did (main-session-busy.ts). */
  busySince: Type.Optional(Type.Number()), stepSince: Type.Optional(Type.Number()),
  /**
   * Stop everything (coordination gaps design 1): its Host stops the session's background work once for each `at`, and its running turn too unless
   * `turn` is false (a bot that stops itself keeps the turn it asked in), then reports what it stopped with `stop_report`.
   */
  stopAll: Type.Optional(Type.Object({ at: Type.Number(), turn: Type.Boolean() }, object)),
}, object);
export type TeamMember = Static<typeof TeamMember>;
/** The bots one stop covers at most, the bot and its staff. */
export const STOP_ALL_BOTS = 50;
/** The stops a bot keeps a record of. */
export const STOPS_KEPT = 10;
const stopCount = Type.Integer({ minimum: 0, maximum: 100_000 });
/** One stop of a bot: who asked, why, what the Relay stopped, and what its Hosts confirmed (turns cancelled, background tasks stopped, seats that answered). */
export const BotStop = Type.Object({ at: Type.Number(), by: Type.String({ minLength: 1, maxLength: 60 }), reason: Type.Optional(Type.String({ minLength: 1, maxLength: 300 })),
  requested: Type.Object({ turns: stopCount, subSessions: stopCount, messages: stopCount, runs: stopCount, seats: stopCount }, object),
  confirmed: Type.Object({ seats: stopCount, turns: stopCount, tasks: stopCount }, object) }, object);
export type BotStop = Static<typeof BotStop>;
/** A canceled delivery with this error is retained for receipt reconciliation after backup recovery. */
export const RESTORE_DELIVERY_HOLD = 'Restore canceled delivery pending receipt verification.';
export const TeamMessage = Type.Object({ id, from: id, to: id, text,
  status: enumOf('queued', 'dispatching', 'accepted', 'rejected', 'unknown', 'canceled'),
  resolvedTarget: Type.Optional(NativeSessionRef), acceptance: Type.Optional(withFallback(enumOf('started', 'queued', 'handled'), 'queued')), createdAt: Type.Number(), error: Type.Optional(short),
  /** The chain this message belongs to (bots design 7). */
  chain: Type.Optional(ChainId),
  /** Host poll only. This Relay can bind a single main routine input to its native terminal receipt. */
  routineTurn: Type.Optional(Type.Literal(true)),
  /** A bot's acknowledgement (message status `ack`): the Host is not given it until another input is queued for the same seat, and then it arrives with that input. */
  ack: Type.Optional(Type.Literal(true)),
  /**
   * A bot's message by priority (coordination gaps design 4; steer by default, 2026-12-10): `urgent`, the default, reaches the receiver now: it joins
   * the running turn of a bot's main session before its next step (steer), or starts a turn of an idle one, and is read first. `normal` (the tool's
   * `not_urgent`) is kept back, like an ack, until another input is queued for the same seat or `NORMAL_HOLD_MS` has passed. Other input has none
   * and is delivered between turns as it always was.
   */
  priority: Type.Optional(withFallback(enumOf('urgent', 'normal'), 'normal')),
  /** It joins the receiver's running turn before its next step (steer) where the receiver's agent takes input mid-turn, and starts a turn of an idle one; without it, input waits for the next turn. */
  steer: Type.Optional(Type.Literal(true)),
}, object);
export type TeamMessage = Static<typeof TeamMessage>;
/** The mission versions a bot's inbox keeps (operating model 2.7). */
export const MISSION_VERSIONS_KEPT = 5;
export const MISSION_WHY_LIMIT = 300;
/** One version of a bot's mission and guidance: who set it (`by`, a name; `byBot`, the bot that did, absent for the person), when, why, and the texts after it. */
export const MissionVersion = Type.Object({ at: Type.Number(), by: BotName, byBot: Type.Optional(BotId), why: Type.Optional(Type.String({ minLength: 1, maxLength: MISSION_WHY_LIMIT })),
  mission: Type.Optional(BotMission), guidance: Type.Optional(BotGuidance) }, object);
export type MissionVersion = Static<typeof MissionVersion>;
/** How long a normal message waits for the receiver's next turn before it is delivered by itself. */
export const NORMAL_HOLD_MS = 30 * 60_000;
/** Urgent messages one sender may send one receiver about one item in an hour; the next is sent as normal. A chief's messages to its staff and replies do not count. */
export const URGENT_PER_HOUR = 10;
export const MessagePriority = withFallback(Type.Union([Type.Literal('urgent'), Type.Literal('normal')]), 'normal');
export type MessagePriority = Static<typeof MessagePriority>;
export const TEAM_DELIVERY_RECEIPT_LIMIT = 200;
/** Recoverable legacy delivery evidence whose original body has already been compacted. */
export const TeamUnresolvedReceipt = Type.Object({ ...Type.Omit(TeamMessage, ['text', 'status', 'acceptance']).properties, status: Type.Literal('accepted') }, object);
export type TeamUnresolvedReceipt = Static<typeof TeamUnresolvedReceipt>;
/**
 * Two assistants' link: their keys in member order, and the latest messages between them with their hop along a reply chain,
 * so a reply names a message it answers; the chain records the depth.
 */
export const TeamLink = Type.Object({ assistants: Type.Tuple([id, id]),
  recent: Type.Array(Type.Object({ id: AssistantMessageId, from: id, hop: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }), operationId: id }, object), { maxItems: 64 }) }, object);
export type TeamLink = Static<typeof TeamLink>;
/** One thing a bot's answer session did, for its main session: seq grows by one per entry; the log keeps the latest `WORK_LOG_KEEP`. */
export const WorkLogEntry = Type.Object({ seq: Type.Integer({ minimum: 1 }), at: Type.Number(), where: Type.String({ minLength: 1, maxLength: 256 }),
  question: Type.String({ minLength: 1, maxLength: WORK_LOG_QUESTION_LIMIT }), answer: Type.String({ minLength: 1, maxLength: WORK_LOG_ANSWER_LIMIT }) }, object);
export type WorkLogEntry = Static<typeof WorkLogEntry>;
/**
 * One bot's inbox (bots design 3): its main session as the only seat, bound where it is. Whatever reaches the bot arrives here as a
 * message the Relay framed, delivered between turns. `instructions`: the hash of the core of the standing instructions it was last sent.
 */
export const TeamInbox = Type.Object({ botId: BotId, instructions: Type.Optional(Type.String({ pattern: '^[0-9a-f]{64}$' })),
  /** What its session was told of the lists (memory, facts about the person, skills): a digest per item, so a change is sent as a note of what differs. */
  told: Type.Optional(Type.Object({ memory: Type.Record(Type.String({ maxLength: 60 }), Type.String({ pattern: '^[0-9a-f]{8}$' }), { maxProperties: 60 }),
    about: Type.Record(Type.String({ maxLength: 60 }), Type.String({ pattern: '^[0-9a-f]{8}$' }), { maxProperties: 60 }),
    skills: Type.Record(Type.String({ maxLength: 60 }), Type.String({ pattern: '^[0-9a-f]{8}$' }), { maxProperties: 60 }) }, object)),
  /** The latest messages other bots sent here, with their hop along a reply chain, so a reply names a message it answers. */
  recent: Type.Optional(Type.Array(Type.Object({ id: AssistantMessageId, from: BotId, hop: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }), operationId: id,
    /** The bot answered its sender during the turn this message started, so that turn's final text sends no reply. */
    answered: Type.Optional(Type.Literal(true)),
    /** When it arrived; a message of an earlier Relay has none. */
    at: Type.Optional(Type.Number()),
    /** The first message of its reply chain (its own id when it opens one); a message of an earlier Relay has none. `item`: the board item it is about. */
    root: Type.Optional(AssistantMessageId), item: Type.Optional(Type.Integer({ minimum: 1 })),
    /** The work routine signalled it once; it is not a signal again. */
    signalled: Type.Optional(Type.Literal(true)),
    /** It was sent urgent (the default); a message without it was sent not urgent, or is an ack. */
    urgent: Type.Optional(Type.Literal(true)),
    /** It counts toward the sender's hourly urgent limit: neither a chief's message to its staff nor a reply (operating model 2.4). */
    counted: Type.Optional(Type.Literal(true)),
    /** Read receipts: when the bot's Host gave it to the bot's session, and when the session took it in; `steered`: it joined a running turn rather than starting one. */
    delivered: Type.Optional(Type.Number()), seen: Type.Optional(Type.Number()), steered: Type.Optional(Type.Literal(true)),
    /** What the sender said, for the two-party thread (`bot-thread.ts`); a message the person wrote to a bot, and one of an earlier Relay, has none. */
    said: Type.Optional(BotSaid) }, object), { maxItems: 64 })),
  /** The turns of the main session since the last self-review, and the journal of what reviews wrote (the latest thirty). */
  review: Type.Optional(ReviewCount), reviewLog: Type.Optional(Type.Array(ReviewLogEntry, { maxItems: REVIEW_LOG_KEPT })),
  /** The work log: what its answer sessions did elsewhere, oldest first. `logSeen`: the last seq its main session was told of. */
  worklog: Type.Optional(Type.Array(WorkLogEntry, { maxItems: WORK_LOG_KEEP })), logSeen: Type.Optional(Type.Integer({ minimum: 0 })),
  /** The bot's memory past its profile: the log and the notes (coordination gaps design 3); the profile stays on the bot's record. */
  memory: Type.Optional(MemoryShelf),
  /** The person paused the bot: its messages wait until resumed (bots design 7). */
  paused: Type.Optional(Type.Literal(true)),
  /** The bot's session shows a pending approval or question that only the person answers; other bots read it in `list_bots`. */
  waiting: Type.Optional(Type.Literal(true)),
  /** The bot's board and timers (bots design 6). */
  board: Type.Optional(Board),
  /** The bot's pages (bots design: pages), at most PAGES_PER_BOT. */
  pages: Type.Optional(Type.Array(Page, { maxItems: PAGES_PER_BOT })),
  routines: Type.Optional(Type.Array(Routine, { maxItems: ROUTINES_PER_BOT })),
  /** The latest stops of everything this bot ran (coordination gaps design 1), oldest first. */
  stops: Type.Optional(Type.Array(BotStop, { maxItems: STOPS_KEPT })),
  /** The turn (its `busySince`) the bot was last told its main session was busy too long: once per turn. */
  busyNoted: Type.Optional(Type.Number()),
  busyAfterWait: Type.Optional(Type.Number()),
  busyRequired: Type.Optional(Type.Number()),
  /** Bounded reminder receipts for native child turns, separate from the main turn. */
  nativeNotices: Type.Optional(Type.Array(Type.Object({
    key: Type.String({ pattern: '^[a-f0-9]{32}$' }), violated: Type.Optional(Type.Boolean()), level: Type.Integer({ minimum: 0, maximum: 2 }),
  }, { additionalProperties: false }), { maxItems: 100 })),
  nativeViolations: Type.Optional(Type.Array(Type.Object({
    key: Type.String({ pattern: '^[a-f0-9]{32}$' }), at: Type.Number(),
  }, { additionalProperties: false }), { maxItems: 50 })),
  /** Start times of the last 50 main turns occupied for over two minutes. */
  busyViolations: Type.Optional(Type.Array(Type.Number(), { maxItems: 50 })),
  /** The latest versions of its mission and guidance, oldest first (operating model 2.7). */
  missions: Type.Optional(Type.Array(MissionVersion, { maxItems: MISSION_VERSIONS_KEPT })),
  /** Retired: the quiet timers of an earlier Relay. They are dropped when the state loads. */
  timers: Type.Optional(Type.Array(Type.Unknown())),
  /** The bot's moves between Hosts, oldest first: the chain its main session reads its predecessors through. */
  moves: Type.Optional(Type.Array(BotMove, { maxItems: BOT_MOVES_KEPT })),
  /** How long the person waited for the main session's first word, per turn they started, oldest first (`first-reply.ts`). */
  firstReplies: Type.Optional(Type.Array(FirstReplyMs, { maxItems: FIRST_REPLY_KEPT })),
  /**
   * A standing bot another bot created: its seat creates its session, then the Relay places it in its chief's group (bots design 2.2).
   * `model`: the model its session is created with; the seat itself carries none, as every inbox seat.
   */
  pending: Type.Optional(Type.Object({ name: BotName, mission: BotMission, chief: BotId, groupId: id, message: Type.Optional(Type.String({ minLength: 1, maxLength: 300 })),
    model: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })) }, object)) }, object);
export type TeamInbox = Static<typeof TeamInbox>;
/** An answer session stays this long without a follow-up from the conversation it answers; then it is retired. */
export const ASK_IDLE_MS = 60 * 60_000;
/** Asks and answers one answer session keeps for the page. */
export const ASK_ENTRY_LIMIT = 20;
/**
 * A bot's answer session for one conversation of the person (bots plan 8b): the Team's only seat is a session of the bot's provider,
 * created for the mention. from: the conversation the person asks from, where the page shows the entries. Each entry is one ask and
 * the answer the session's final text gave, cut at 300 characters.
 */
export const TeamAsk = Type.Object({ botId: BotId,
  from: Type.Object({ hostId: id, providerId: id, nativeSessionId: NativeSessionRef.properties.nativeSessionId, name: Type.String({ minLength: 1, maxLength: 256 }) }, object),
  /** The latest ask: the session is retired an hour after it. */
  lastAt: Type.Number(),
  entries: Type.Array(Type.Object({ id, text: Type.String({ minLength: 1, maxLength: ASK_LIMIT }), at: Type.Number(),
    answer: Type.Optional(Type.Object({ text: Type.String({ minLength: 1, maxLength: ASSISTANT_MESSAGE_LIMIT }), at: Type.Number() }, object)) }, object), { maxItems: ASK_ENTRY_LIMIT }) }, object);
export type TeamAsk = Static<typeof TeamAsk>;
const roomText = Type.String({ minLength: 1, maxLength: ASSISTANT_MESSAGE_LIMIT });
/**
 * A room: assistants' main sessions, bound where they are, and the people of the account, talking one member at a time. speaker: the
 * member asked to speak now; seen: how many transcript entries each member was given; passed: members that passed since the last
 * message. open until a member says it is done, the person ends it, or its turns or time run out (closed).
 */
export const TeamRoom = Type.Object({ name: Type.String({ minLength: 1, maxLength: 120 }), topic: roomText, state: Type.Union([Type.Literal('open'), Type.Literal('done'), Type.Literal('closed')]),
  deadline: Type.Number(), turns: Type.Integer({ minimum: 0, maximum: ROOM_TURN_LIMIT }), speaker: Type.Optional(id), askedAt: Type.Optional(Type.Number()),
  seen: Type.Record(id, Type.Integer({ minimum: 0 })), passed: Type.Array(id, { maxItems: 12 }),
  transcript: Type.Array(Type.Object({ id, from: id, name: Type.String({ minLength: 1, maxLength: 120 }), text: roomText, at: Type.Number() }, object), { maxItems: ROOM_TRANSCRIPT_LIMIT }),
  result: Type.Optional(Type.Object({ from: id, text: roomText }, object)) }, object);
export type TeamRoom = Static<typeof TeamRoom>;
export const Team = Type.Object({ id, operationId: id, revision: Type.Integer({ minimum: 1 }), source: TeamSource,
  title: Type.String({ minLength: 1, maxLength: 256 }), status: enumOf('active', 'archiving', 'archived'),
  members: Type.Array(TeamMember, { minItems: 1, maxItems: 12 }), messages: Type.Array(TeamMessage, { maxItems: 200 }),
  /** Host poll only. A reconnect must confirm the Relay still understands durable main turn reports. */
  routineReports: Type.Optional(Type.Literal(true)),
  unresolvedReceipts: Type.Optional(Type.Array(TeamUnresolvedReceipt, { maxItems: TEAM_DELIVERY_RECEIPT_LIMIT })),
  createdAt: Type.Number(), updatedAt: Type.Number(),
  /** Set for a task: the Leader is the worker session and the requester is the main session that owns the task. */
  task: Type.Optional(TeamTask),
  /** Set for the link between two assistants: each member is one assistant's main session, bound where it is. */
  link: Type.Optional(TeamLink),
  inbox: Type.Optional(TeamInbox),
  /** Set for a room of assistants and people; every member is an assistant's main session. */
  room: Type.Optional(TeamRoom),
  /** Set for a bot's answer session for one conversation of the person. */
  ask: Type.Optional(TeamAsk),
}, object);
export type Team = Static<typeof Team>;
/** The person starts a sub-session beside the source conversation (`/side`): its name and its first work. */
export const TeamCreate = Type.Object({ operationId: id, source: TeamSource, bot: Type.Object({ name: TaskTitle, mission: TaskBrief }, object),
  /** The conversation it starts with, captured by the page. */
  fork: Type.Optional(SubSessionFork) }, object);
export type TeamCreate = Static<typeof TeamCreate>;
/** The person mentions a bot (`@Name text`) in the conversation `source`: the bot answers in a session of its own for it. `bot`: the bot's id or name. */
export const TeamAskRequest = Type.Object({ operationId: id, source: TeamSource, bot: Type.String({ minLength: 1, maxLength: 300 }), text: Type.String({ minLength: 1, maxLength: ASK_LIMIT }) }, object);
export type TeamAskRequest = Static<typeof TeamAskRequest>;
export const TeamAction = Type.Union([
  // The person ends a sub-session: its running turn stops and its session is released.
  Type.Object({ teamId: id, action: Type.Literal('stop_sub_session') }, object),
  // The person writes in a room, or ends it.
  Type.Object({ teamId: id, action: Type.Literal('room_post'), operationId: id, text: Type.String({ minLength: 1, maxLength: ASSISTANT_MESSAGE_LIMIT }) }, object),
  Type.Object({ teamId: id, action: Type.Literal('close_room') }, object),
]);
export type TeamAction = Static<typeof TeamAction>;

/** What a member of a temporary bot's Team may carry about how its session works; any other member carries none. */
const workerFields = ['model', 'reasoningEffort', 'access', 'workspace'] as const;
const plainMember = (member: TeamMember) => workerFields.every(field => member[field] === undefined);
/** A task has its worker and then its owner; an inbox, a link and a room bind main sessions; an answer session is one seat. A Team is one of these five. */
const validShape = (value: Team) => {
  if (value.ask) return !value.task && !value.link && !value.room && !value.inbox && value.members.length === 1 && value.members[0]!.role === 'leader'
    && value.members[0]!.workspace === undefined;
  if (value.inbox) return !value.task && !value.link && !value.room && value.members.length === 1
    // Bound where the bot already is (requester), or created for a bot another bot made (leader).
    && (value.members[0]!.role === 'requester' || value.members[0]!.role === 'leader') && plainMember(value.members[0]!);
  if (value.room) return !value.task && !value.link && value.members.length >= 2 && value.members.every(member => member.role === 'requester' && plainMember(member));
  if (value.link) return !value.task && value.members.length === 2 && value.members.every(member => member.role === 'requester' && plainMember(member));
  if (value.task) return isTeamTask(value.task) && value.members.length === 2 && value.members[1]!.role === 'requester' && plainMember(value.members[1]!)
    && (value.members[0]!.workspace === undefined || value.members[0]!.workspace.kind === 'worktree');
  return false;
};
/**
 * A Team as a Controller reads it from its Relay (`tolerant-read.ts`): fields the schema does not name are dropped, so a field a newer Relay adds
 * never stops a Host's deliveries; a team that is still not a Team is undefined, and the Host reads the others.
 */
export function readTeam(value: unknown): Team | undefined {
  if (!checkTolerant(Team, value)) return undefined;
  const team = dropUnknown(Team, value as Team);
  return isTeam(team) ? team : undefined;
}
/** Why a value is not a Team: the first field its schema refuses (its path and the rule), or the invariant it breaks; undefined for a Team. */
export function teamProblem(value: unknown): string | undefined {
  for (const error of Value.Errors(Team, value)) return `${error.path || '/'}: ${error.message}`;
  return isTeam(value) ? undefined : 'it breaks a Team invariant (member roles, member or message ids, or the Host of its members)';
}
export const isTeam = (value: unknown): value is Team => Value.Check(Team, value)
  // A link binds two main sessions; every other Team starts with its Leader.
  && (value.link || value.room || value.inbox ? true : value.members[0]?.role === 'leader' && value.members.slice(1).every(member => member.role === 'member' || member.role === 'requester')) && validShape(value)
  // A task's worker and an inbox's seat may run on another Host than the session that made them (source); any other Team lives on one Host.
  && (value.task !== undefined || value.inbox !== undefined || value.members[0]!.hostId === value.source.hostId)
  && new Set(value.members.map(member => member.id)).size === value.members.length
  && new Set([...value.messages, ...(value.unresolvedReceipts ?? [])].map(message => message.id)).size === value.messages.length + (value.unresolvedReceipts?.length ?? 0)
  && (value.unresolvedReceipts ?? []).every(receipt => value.members.some(member => member.id === receipt.from) && value.members.some(member => member.id === receipt.to && (!receipt.resolvedTarget || member.providerId === receipt.resolvedTarget.providerId)))
  && value.messages.every(message => !message.resolvedTarget || value.members.some(member => member.id === message.to && member.providerId === message.resolvedTarget!.providerId))
  && value.messages.every(message => value.members.some(member => member.id === message.from) && value.members.some(member => member.id === message.to));
export const isTeamAskRequest = (value: unknown): value is TeamAskRequest => Value.Check(TeamAskRequest, value);
export const isTeamCreate = (value: unknown): value is TeamCreate => Value.Check(TeamCreate, value);
export const isTeamAction = (value: unknown): value is TeamAction => Value.Check(TeamAction, value);

export const isTeamMember = (value: unknown): value is TeamMember => Value.Check(TeamMember, value);

