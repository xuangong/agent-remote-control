import { Type, type Static } from '@sinclair/typebox';
import { NativeSessionRef } from './session-succession.js';
import { SkillBody, SkillDescription, SkillFiles, SkillName } from './account-library.js';
import { Value } from '@sinclair/typebox/value';
import { checkTolerant, dropUnknown } from './tolerant-read.js';
import { HOST_NOTE_LIMIT, HOST_NOTE_WHY_LIMIT } from './host-notes.js';
import { ATTACHMENT_CHUNK_BYTES, ATTACHMENTS_PER_MESSAGE, AttachmentId, BotAttachment, BotId, BotFact, BotGuidance, BotMission, BotName, BotPersonality, STYLE_LIMIT, Board, BOARD_ITEM_LIMIT, BOARD_PLAN_LIMIT, BoardItem, BoardItemEdit, BoardPlanEdit, Page, PageId, PAGES_PER_BOT } from './bots.js';
import { ChainId, StandingApproval, TurnCause } from './chains.js';
import { BotSaid } from './bot-thread.js';
import { Routine, ROUTINES_PER_BOT, ROUTINE_PROMPT_LIMIT, ROUTINE_RUNS_PER_DAY_LIMIT, ROUTINE_USD_PER_DAY_LIMIT } from './routines.js';
import { RoutineSchedule } from './routine-schedule.js';
import { MemoryShelf, MemoryTier, NOTE_DAYS_MAX, RECALL_MAX } from './memory-tiers.js';
import { BotMove, BOT_MOVES_KEPT, MOVE_HANDOFF_LIMIT, MOVE_REASON_LIMIT } from './bot-migration.js';
import { TurnUsage } from './unattended.js';
import { FIRST_REPLY_KEPT, FirstReplyMs } from './first-reply.js';
import { ReviewAboutWrite, ReviewCount, ReviewLogEntry, ReviewSkillWrite, RecordReview, REVIEW_LOG_KEPT, REVIEW_WRITES } from './review.js';
import { TaskBrief, ASK_LIMIT, WORK_LOG_KEEP, WORK_LOG_QUESTION_LIMIT, WORK_LOG_ANSWER_LIMIT, TaskOwner, TaskWorkspace, AssistantMessageId, ASSISTANT_MESSAGE_LIMIT, ROOM_MINUTES_LIMIT, ROOM_TRANSCRIPT_LIMIT, ROOM_TURN_LIMIT, TaskOutcome, TaskGoalAsk, TaskGoalReport, SUB_GOAL_REASON_LIMIT, TaskTitle, TeamTask, SubSessionFork, TASK_BRIEF_LIMIT, TASK_SUMMARY_LIMIT, TASK_TOLD_LIMIT, SUB_SESSION_LINE_LIMIT, SUB_SESSION_NAME_LIMIT, isTeamTask } from './task.js';
import { withFallback } from './tolerant-read.js';
const object = { additionalProperties: false } as const;
/** The tier of a memory write and, for a note, how many days it lasts. */
const memoryWrite = { tier: Type.Optional(MemoryTier), days: Type.Optional(Type.Integer({ minimum: 1, maximum: NOTE_DAYS_MAX })) };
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
export const TeamMessage = Type.Object({ id, from: id, to: id, text,
  status: enumOf('queued', 'dispatching', 'accepted', 'rejected', 'unknown', 'canceled'),
  resolvedTarget: Type.Optional(NativeSessionRef), acceptance: Type.Optional(withFallback(enumOf('started', 'queued', 'handled'), 'handled')), createdAt: Type.Number(), error: Type.Optional(short),
  /** The chain this message belongs to (bots design 7). */
  chain: Type.Optional(ChainId),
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
  /** The latest versions of its mission and guidance, oldest first (operating model 2.7). */
  missions: Type.Optional(Type.Array(MissionVersion, { maxItems: MISSION_VERSIONS_KEPT })),
  /** Retired: the quiet timers of an earlier Relay. They are dropped when the state loads. */
  timers: Type.Optional(Type.Array(Type.Unknown())),
  /** The bot's moves between Hosts, oldest first: the chain its main session reads its predecessors through. */
  moves: Type.Optional(Type.Array(BotMove, { maxItems: BOT_MOVES_KEPT })),
  /** How long the person waited for the main session's first word, per turn they started, oldest first (`first-reply.ts`). */
  firstReplies: Type.Optional(Type.Array(FirstReplyMs, { maxItems: FIRST_REPLY_KEPT })),
  /** A standing bot another bot created: its seat creates its session, then the Relay places it in its chief's group (bots design 2.2). */
  pending: Type.Optional(Type.Object({ name: BotName, mission: BotMission, chief: BotId, groupId: id, message: Type.Optional(Type.String({ minLength: 1, maxLength: 300 })) }, object)) }, object);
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
/** A bot calling as its own main session. */
const BotCaller = Type.Object({ providerId: id, nativeSessionId: NativeSessionRef.properties.nativeSessionId }, object);
/** A message that crosses from one bot to another (bots design 3.4). */
export const BOT_MESSAGE_LIMIT = 300;
const BotText = Type.String({ minLength: 1, maxLength: BOT_MESSAGE_LIMIT });
export const TeamHostCall = Type.Union([
  Type.Object({ action: Type.Literal('poll') }, object),
  Type.Object({ action: Type.Literal('read'), teamId: id, memberId: id }, object),
  Type.Object({ action: Type.Literal('presence'), teamId: id, memberId: id, activity: withFallback(enumOf('idle', 'busy', 'unknown'), 'unknown'),
    // A task worker's pending native interaction, which only the person answers.
    interaction: Type.Optional(Type.String({ minLength: 1, maxLength: TASK_TOLD_LIMIT })),
    // While busy: how long since the session last did anything, the length of its current step so far.
    stepForMs: Type.Optional(Type.Integer({ minimum: 0, maximum: 7 * 24 * 60 * 60_000 })) }, object),
  Type.Object({ action: Type.Literal('claim'), teamId: id, memberId: id, messageId: id, expectedNativeSessionId: Type.Optional(NativeSessionRef.properties.nativeSessionId) }, object),
  Type.Object({ action: Type.Literal('settle'), teamId: id, memberId: id, messageId: id, resolvedTarget: Type.Optional(NativeSessionRef), outcome: withFallback(enumOf('accepted', 'rejected', 'unknown'), 'unknown'), acceptance: Type.Optional(withFallback(enumOf('started', 'queued', 'handled'), 'handled')), error: Type.Optional(short) }, object),
  // The calling Host's sessions that are bots, with their missions: they get the bots' tools and standing instructions.
  Type.Object({ action: Type.Literal('bot_enablement') }, object),
  // A bot's sub-session tools, called as its main session (bots design 5.1). Work reaches a sub-session as input; its results come from its turns.
  // workspace: where it works (default same); worktree needs the commit it starts from. provider and model choose its agent.
  Type.Object({ action: Type.Literal('create_sub_session'), owner: TaskOwner, operationId: id, name: Type.String({ minLength: 1, maxLength: SUB_SESSION_NAME_LIMIT, pattern: '\\S' }), prompt: TaskBrief,
    workspace: Type.Optional(TaskWorkspace), commit: Type.Optional(gitObject), provider: Type.Optional(id), model: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })),
    /** The board items it takes up: it becomes their owner. */
    trackedTaskKeys: Type.Optional(Type.Array(BoardItem.properties.key, { maxItems: 10, uniqueItems: true })), cause: Type.Optional(TurnCause),
    /** The last turns of the caller's main conversation, which the Controller read: the sub-session's first input quotes them. */
    fork: Type.Optional(SubSessionFork),
    /** A goal it works toward from its first turn until it is met. */
    goal: Type.Optional(TaskGoalAsk),
    /** Where it works: a Host the caller read from `list_hosts` (default: the caller's own), and in it one existing folder, or a new folder created under a workspace of that Host. */
    /** `host: 'auto'` lets the Relay pick the Host with the most spare capacity that runs `os` and `provider`. */
    host: Type.Optional(id), os: Type.Optional(withFallback(Type.Union([Type.Literal('macos'), Type.Literal('linux'), Type.Literal('windows')]), 'linux')), cwd: Type.Optional(Type.String({ minLength: 1, maxLength: 4096 })),
    newFolder: Type.Optional(Type.Object({ name: Type.String({ minLength: 1, maxLength: 255 }), under: Type.Optional(Type.String({ minLength: 1, maxLength: 4096 })) }, object)) }, object),
  // More work for a sub-session of the caller. title: one line naming this piece of work. delivery: queue (between turns) or interrupt (stop the running turn first).
  Type.Object({ action: Type.Literal('send_to_sub_session'), owner: BotCaller, subSessionId: id, operationId: id, text: Type.String({ minLength: 1, maxLength: TASK_BRIEF_LIMIT }),
    // steer (the default) joins the running turn before its next step; queue waits for the turn to end; interrupt stops the running turn first.
    title: Type.String({ minLength: 1, maxLength: SUB_SESSION_LINE_LIMIT }), delivery: Type.Optional(withFallback(enumOf('steer', 'queue', 'interrupt'), 'queue')),
    trackedTaskKeys: Type.Optional(Type.Array(BoardItem.properties.key, { maxItems: 10, uniqueItems: true })), cause: Type.Optional(TurnCause) }, object),
  Type.Object({ action: Type.Literal('get_sub_session_status'), owner: BotCaller, subSessionIds: Type.Optional(Type.Array(id, { maxItems: 20 })),
    /** Another bot's sub-sessions, which only the primary bot reads. */
    bot: Type.Optional(Type.String({ minLength: 1, maxLength: 300 })) }, object),
  Type.Object({ action: Type.Literal('stop_sub_session'), owner: BotCaller, subSessionId: id }, object),
  // Stop everything a bot runs: itself (bot absent) or one of the staff below it, and with staff the staff below that bot too (coordination gaps design 1).
  Type.Object({ action: Type.Literal('stop_all'), owner: BotCaller, bot: Type.Optional(Type.String({ minLength: 1, maxLength: 300 })), staff: Type.Optional(Type.Boolean()),
    reason: Type.Optional(Type.String({ minLength: 1, maxLength: 300 })) }, object),
  // The Host did what a member's stopAll asked: whether it cancelled a running turn, and how many background tasks it stopped.
  Type.Object({ action: Type.Literal('stop_report'), teamId: id, memberId: id, at: Type.Number(), turn: Type.Boolean(), tasks: Type.Integer({ minimum: 0, maximum: 1000 }) }, object),
  // A bot's goal on one of its own sub-sessions, called as its main session: set (with its limits), clear, pause or resume.
  Type.Object({ action: Type.Literal('sub_session_goal'), owner: BotCaller, subSessionId: id, op: withFallback(enumOf('set', 'clear', 'pause', 'resume'), 'pause'), operationId: Type.Optional(id),
    goal: Type.Optional(TaskGoalAsk), cause: Type.Optional(TurnCause) }, object),
  // A sub-session's own report on its goal (update_goal): met, or blocked.
  Type.Object({ action: Type.Literal('sub_goal_update'), owner: BotCaller, status: withFallback(enumOf('complete', 'blocked'), 'blocked'), reason: Type.String({ minLength: 1, maxLength: SUB_GOAL_REASON_LIMIT }) }, object),
  // The Host could not make the CLI's own goal what the Relay asked (revision names the ask).
  Type.Object({ action: Type.Literal('sub_goal_failed'), teamId: id, memberId: id, revision: Type.Integer({ minimum: 1 }), reason: Type.String({ minLength: 1, maxLength: SUB_GOAL_REASON_LIMIT }) }, object),
  // Where one of the caller's own sub-sessions is, so its Host reads a page of its conversation (read_sub_session); bots are read with bot_session.
  Type.Object({ action: Type.Literal('read_sub_session'), owner: BotCaller, subSessionId: Type.String({ minLength: 1, maxLength: 300 }) }, object),
  // A review sub-session's one tool: the writes it asks for; `verified` lists the facts about the person whose quote the Host found in what the person wrote (the model cannot set it).
  Type.Object({ action: Type.Literal('record_review'), owner: BotCaller, memory: RecordReview.properties.memory, about: Type.Optional(Type.Array(Type.Object({ ...ReviewAboutWrite.properties, verified: Type.Optional(Type.Boolean()) }, object), { maxItems: REVIEW_WRITES.about })), skill: Type.Optional(ReviewSkillWrite) }, object),
  // A work triage's one tool: wake the bot's main session, with the reason.
  Type.Object({ action: Type.Literal('wake_main'), owner: BotCaller, reason: Type.String({ minLength: 1, maxLength: 300 }),
    /** An event run's finding for the bot, at most 1,000 characters (coordination gaps design 6). */
    text: Type.Optional(Type.String({ minLength: 1, maxLength: 1000 })) }, object),
  // A sub-session's own report (communicate_update): what it is doing now, and the result of the piece of work it finished.
  Type.Object({ action: Type.Literal('sub_update'), owner: BotCaller, currentStep: Type.Optional(Type.String({ minLength: 1, maxLength: SUB_SESSION_LINE_LIMIT })),
    finalSummary: Type.Optional(Type.String({ minLength: 1, maxLength: TASK_SUMMARY_LIMIT })) }, object),
  // A sub-session's turn ended: its Host sends the outcome and the final text, never the model.
  Type.Object({ action: Type.Literal('sub_turn_end'), teamId: id, memberId: id, outcome: TaskOutcome, text: Type.Optional(Type.String({ minLength: 1, maxLength: TASK_SUMMARY_LIMIT })),
    /** What the turn used: it counts in the chain the turn belongs to (a routine's run in this sub-session is priced by it). */
    tokens: Type.Optional(Type.Integer({ minimum: 0 })), usage: Type.Optional(TurnUsage),
    /** What started the turn: the person's own words put it in their chain, framed input in the chain of the work the sub-session was handed. */
    cause: Type.Optional(TurnCause),
    /** How many tool calls the turn made (a goal that makes none is not moving), and, where the CLI keeps its own goal, where that goal stands now. */
    tools: Type.Optional(Type.Integer({ minimum: 0 })), goal: Type.Optional(TaskGoalReport),
    /** Background work it started still runs at the turn's end (coordination gaps design 5): how many, as the agent counts them. */
    background: Type.Optional(Type.Integer({ minimum: 0, maximum: 1000 })) }, object),
  // A sub-session's background work ended and it started no turn of its own within a minute (it is told to deliver its result), or ran past two hours (expired).
  Type.Object({ action: Type.Literal('sub_background'), teamId: id, memberId: id, ended: withFallback(Type.Union([Type.Literal('quiet'), Type.Literal('expired')]), 'expired') }, object),
  // The Controller restarted (it runs again since `at`, its own clock) and a sub-session it kept from its earlier run has no turn running now: a turn
  // or background work the Relay still holds as running ended with that run. Sent once per sub-session per run.
  Type.Object({ action: Type.Literal('sub_restarted'), teamId: id, memberId: id, at: Type.Integer({ minimum: 0 }) }, object),
  // The Controller restarted (it runs again since `at`, its own clock) and a bot's main session ran a turn, or had background work its last turn left,
  // in the earlier run: that work ended with the run. Sent once per session per restart; the Relay wakes the bot with what ended and tells its chief.
  Type.Object({ action: Type.Literal('bot_restarted'), owner: BotCaller, at: Type.Integer({ minimum: 0 }), turn: Type.Boolean(), background: Type.Integer({ minimum: 0, maximum: 1000 }) }, object),
  // The person wrote to a sub-session directly: its Host says so.
  Type.Object({ action: Type.Literal('sub_told'), teamId: id, memberId: id, operationId: id, text: Type.String({ minLength: 1, maxLength: TASK_TOLD_LIMIT }) }, object),
  // Every bot's own calls, made as its main session (bots design 5.1). A bot creates standing bots: its recruits.
  Type.Object({ action: Type.Literal('create_bot'), owner: TaskOwner, operationId: id, name: TaskTitle, mission: TaskBrief,
    message: Type.Optional(BotText), provider: Type.Optional(id), model: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })),
    /** The item of the caller's board this bot is created for: it records the assignee and the brief, and the bot's input names it. */
    item: Type.Optional(BoardItem.properties.key), cause: Type.Optional(TurnCause),
    /** Where the bot works: a Host the caller read from `list_hosts` (default: the caller's own), and in it one existing folder, or a new folder created under a workspace of that Host. */
    /** `host: 'auto'` lets the Relay pick the Host with the most spare capacity that runs `os` and `provider`. */
    host: Type.Optional(id), os: Type.Optional(withFallback(Type.Union([Type.Literal('macos'), Type.Literal('linux'), Type.Literal('windows')]), 'linux')), cwd: Type.Optional(Type.String({ minLength: 1, maxLength: 4096 })),
    newFolder: Type.Optional(Type.Object({ name: Type.String({ minLength: 1, maxLength: 255 }), under: Type.Optional(Type.String({ minLength: 1, maxLength: 4096 })) }, object)) }, object),
  Type.Object({ action: Type.Literal('bot_message'), owner: BotCaller, operationId: id, to: Type.String({ minLength: 1, maxLength: 300 }), text: BotText, cause: Type.Optional(TurnCause),
    replyTo: Type.Optional(AssistantMessageId), status: Type.Optional(withFallback(Type.Union([Type.Literal('progress'), Type.Literal('done'), Type.Literal('failed'), Type.Literal('needs_input'), Type.Literal('ack')]), 'progress')),
    /** In a room: pass this turn instead of speaking. */
    pass: Type.Optional(Type.Boolean()),
    /** urgent (absent: urgent) reaches the receiver now, in its running turn or by starting one; normal waits for its next turn. Ignored on an ack. */
    priority: Type.Optional(MessagePriority),
    /** Files already uploaded with attachment_finish, which the message carries (bots design 3.4). */
    attachments: Type.Optional(Type.Array(AttachmentId, { minItems: 1, maxItems: ATTACHMENTS_PER_MESSAGE, uniqueItems: true })),
    /** Sent to a bot: the item of the sender's board it serves. Sent to the sender's chief with a status: the item of the chief's board it reports on. */
    item: Type.Optional(BoardItem.properties.key),
    /** A worktree bot's result: where its patch was saved on its Host, added to the report by the Relay. */
    patch: Type.Optional(Type.String({ minLength: 1, maxLength: 4096 })) }, object),
  // A standing bot's turn ended: its final text answers the one message that started it (bots design 3.3). The Host sends it, never the model.
  Type.Object({ action: Type.Literal('bot_reply'), owner: BotCaller, text: Type.String({ minLength: 1, maxLength: ASSISTANT_MESSAGE_LIMIT }),
    cause: Type.Object({ kind: Type.Literal('framed'), answers: AssistantMessageId }, object) }, object),
  // An answer session's turn ended: its final text answers what the person asked (bots plan 8b). The Host sends it, never the model.
  Type.Object({ action: Type.Literal('bot_answer'), owner: BotCaller, text: Type.String({ minLength: 1, maxLength: ASSISTANT_MESSAGE_LIMIT }),
    cause: Type.Object({ kind: Type.Literal('framed'), asked: Type.Literal(true) }, object) }, object),
  // The person wrote into a standing bot's session: its chief, if a bot, hears it (bots design 3.5). The Host sends it from its record of the input.
  Type.Object({ action: Type.Literal('bot_told'), owner: BotCaller, text: Type.String({ minLength: 1, maxLength: ASSISTANT_MESSAGE_LIMIT }),
    cause: Type.Object({ kind: Type.Literal('person'), messageId: Type.String({ minLength: 1, maxLength: 256 }) }, object) }, object),
  // A bot's files: uploaded in order in chunks and finished, then named by a message; downloaded by the receiver chunk by chunk (bots design 3.4).
  Type.Object({ action: Type.Literal('attachment_begin'), owner: BotCaller, name: BotAttachment.properties.name, mediaType: BotAttachment.properties.mediaType,
    byteLength: BotAttachment.properties.byteLength, sha256: BotAttachment.properties.sha256 }, object),
  Type.Object({ action: Type.Literal('attachment_chunk'), owner: BotCaller, attachment: AttachmentId, offset: Type.Integer({ minimum: 0 }),
    contentBase64: Type.String({ minLength: 4, maxLength: Math.ceil(ATTACHMENT_CHUNK_BYTES / 3) * 4 }) }, object),
  Type.Object({ action: Type.Literal('attachment_finish'), owner: BotCaller, attachment: AttachmentId }, object),
  Type.Object({ action: Type.Literal('attachment_read'), owner: BotCaller, attachment: AttachmentId, offset: Type.Integer({ minimum: 0 }) }, object),
  Type.Object({ action: Type.Literal('list_bots'), owner: BotCaller }, object),
  /** The Hosts the caller's account runs, with what each reports and its workspaces' folders, for choosing where a bot works. */
  Type.Object({ action: Type.Literal('list_hosts'), owner: BotCaller, /** Only the Hosts that run this system and this agent, best spare capacity first. */ os: Type.Optional(withFallback(Type.Union([Type.Literal('macos'), Type.Literal('linux'), Type.Literal('windows')]), 'linux')), provider: Type.Optional(id) }, object),
  /** One Host with its whole environment note, its last editor and when; the note is information, never permission. */
  Type.Object({ action: Type.Literal('read_host'), owner: BotCaller, host: id }, object),
  /** The bot reports whether it reached the checkpoint a move asked for: ready with its handoff note and the branch its code is on, or not ready and why. */
  Type.Object({ action: Type.Literal('report_move_readiness'), owner: BotCaller, ready: Type.Boolean(), reason: Type.Optional(Type.String({ minLength: 1, maxLength: MOVE_REASON_LIMIT })),
    handoff: Type.Optional(Type.String({ minLength: 1, maxLength: MOVE_HANDOFF_LIMIT })), branch: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })) }, object),
  /** The bot proposes to the person that it move to another Host; the person confirms it in the bot's details. */
  Type.Object({ action: Type.Literal('propose_move'), owner: BotCaller, host: id, provider: Type.Optional(id), cwd: Type.Optional(Type.String({ minLength: 1, maxLength: 4096 })), reason: Type.String({ minLength: 1, maxLength: MOVE_REASON_LIMIT }) }, object),
  /** A page of the conversation of the bot's main session before a move: back 1 is the session it moved from, 2 the one before; before pages further back; query keeps the turns that contain it. */
  Type.Object({ action: Type.Literal('read_predecessor'), owner: BotCaller, back: Type.Optional(Type.Integer({ minimum: 1, maximum: BOT_MOVES_KEPT })),
    before: Type.Optional(Type.Object({ epoch: Type.String({ minLength: 1, maxLength: 256 }), seq: Type.Integer({ minimum: 0 }) }, object)), query: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })) }, object),
  /** Replaces the Host's environment note; lengths are counted in characters by the Relay, so the wire bound allows two code units each and an over-long note gets its clear refusal instead of a dropped call; the reason is kept in its history beside the writer. Empty text clears the note. */
  Type.Object({ action: Type.Literal('update_host_note'), owner: BotCaller, host: id, text: Type.String({ maxLength: HOST_NOTE_LIMIT * 2 }), why: Type.String({ minLength: 1, maxLength: HOST_NOTE_WHY_LIMIT * 2 }) }, object),
  // A bot's turn ended: its Host counts the turn and its usage in the turn's chain.
  Type.Object({ action: Type.Literal('chain_turn'), owner: BotCaller, cause: TurnCause, tokens: Type.Integer({ minimum: 0 }), costUsd: Type.Optional(Type.Number({ minimum: 0 })), usage: Type.Optional(TurnUsage),
    /** A turn the person's message started: how long from that message to the bot's first visible text, when it wrote any (`first-reply.ts`). */
    firstReplyMs: Type.Optional(FirstReplyMs) }, object),
  // A bot's provider reported a usage limit (the CLI's own window), until `resetsAt` when it says: unattended work of that provider waits.
  Type.Object({ action: Type.Literal('provider_limit'), owner: BotCaller, resetsAt: Type.Optional(Type.Integer({ minimum: 0 })) }, object),
  // A bot's native tool approval is pending, or the person chose "for this chain in this folder" for it: the Host asks whether a standing approval of the turn's chain covers the folder
  // (counting the use), or, with `grant`, records the person's choice. Only the person's recorded choice ever answers.
  Type.Object({ action: Type.Literal('chain_approval'), owner: BotCaller, cause: Type.Optional(TurnCause), cwd: StandingApproval.properties.cwd, grant: Type.Optional(Type.Literal(true)) }, object),
  // A bot sets its own mission or guidance, or, with `bot`, those of a bot below it in its chief line (operating model 2.7). At least one of mission and guidance.
  Type.Object({ action: Type.Literal('update_mission'), owner: BotCaller, mission: Type.Optional(BotMission), guidance: Type.Optional(Type.Union([BotGuidance, Type.Literal('')])),
    bot: Type.Optional(Type.String({ minLength: 1, maxLength: 300 })), why: Type.Optional(Type.String({ minLength: 1, maxLength: MISSION_WHY_LIMIT * 2 })), interrupt: Type.Optional(Type.Boolean()) }, object),
  // A bot keeps its own memory, and no one else's: the caller is the only bot a call names. `replace` is the id or the exact text of the fact the new text takes the place of.
  // `tier`: profile, log or note (the default); `days`: how long a note lasts. `recall` searches every tier, the bot's own and, with `about`, the person's.
  Type.Object({ action: Type.Literal('remember'), owner: BotCaller, text: BotFact.properties.text, replace: Type.Optional(Type.String({ minLength: 1, maxLength: 300 })), ...memoryWrite }, object),
  Type.Object({ action: Type.Literal('recall'), owner: BotCaller, query: Type.String({ maxLength: 200 }), tier: Type.Optional(MemoryTier),
    about: Type.Optional(withFallback(Type.Union([Type.Literal('self'), Type.Literal('person'), Type.Literal('both')]), 'both')), limit: Type.Optional(Type.Integer({ minimum: 1, maximum: RECALL_MAX })) }, object),
  Type.Object({ action: Type.Literal('forget'), owner: BotCaller, fact: Type.String({ minLength: 1, maxLength: 300 }) }, object),
  // The account's shared memory of the person and its skill library: any standing bot of the account writes them. The Host reads the active skills with skill_library to place them where its native CLIs load them.
  Type.Object({ action: Type.Literal('remember_about_person'), owner: BotCaller, text: BotFact.properties.text, replace: Type.Optional(Type.String({ minLength: 1, maxLength: 300 })), ...memoryWrite }, object),
  Type.Object({ action: Type.Literal('forget_about_person'), owner: BotCaller, fact: Type.String({ minLength: 1, maxLength: 300 }) }, object),
  Type.Object({ action: Type.Literal('list_skills'), owner: BotCaller, name: Type.Optional(SkillName), query: Type.Optional(Type.String({ minLength: 1, maxLength: 120 })) }, object),
  // baseVersion: the version an update read; a stale one is refused with the current version.
  Type.Object({ action: Type.Literal('save_skill'), owner: BotCaller, name: SkillName, description: SkillDescription, body: SkillBody, files: Type.Optional(SkillFiles), baseVersion: Type.Optional(Type.Integer({ minimum: 1 })) }, object),
  Type.Object({ action: Type.Literal('skill_library') }, object),
  // A standing bot's chief moves it to another standing bot, or to the person (`chief` person).
  Type.Object({ action: Type.Literal('set_chief'), owner: BotCaller, bot: Type.String({ minLength: 1, maxLength: 300 }), chief: Type.String({ minLength: 1, maxLength: 300 }) }, object),
  // A bot reads its own board, or the board of a standing bot it is chief of (read only); item names one item with its whole brief.
  // since: only the items and plan that changed after this time (ms), with how many others stand unchanged.
  Type.Object({ action: Type.Literal('board'), owner: BotCaller, bot: Type.Optional(Type.String({ minLength: 1, maxLength: 300 })), item: Type.Optional(BoardItem.properties.key), workLog: Type.Optional(Type.Literal(true)),
    since: Type.Optional(Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })) }, object),
  // Every write names the version it read (bots design 6.1). A new item names none; `assignee` is a bot by name or id, or self. parent null clears it.
  Type.Object({ action: Type.Literal('update_board'), owner: BotCaller,
    items: Type.Optional(Type.Array(BoardItemEdit, { minItems: 1, maxItems: 10 })), plan: Type.Optional(BoardPlanEdit) }, object),
  // A bot's pages: it writes its own (omit pageId to create; team marks the one shown in its conversation and its chief's), and reads any bot's of the account.
  Type.Object({ action: Type.Literal('write_page'), owner: BotCaller, title: Page.properties.title, contents: Page.properties.contents, pageId: Type.Optional(PageId), team: Type.Optional(Type.Literal(true)) }, object),
  Type.Object({ action: Type.Literal('read_page'), owner: BotCaller, pageId: Type.Optional(PageId), bot: Type.Optional(Type.String({ minLength: 1, maxLength: 300 })) }, object),
  // A bot sets one of its routines by name (replacing the one of that name); a bot's routine runs in its own session, or in a sub-session when it names another model.
  Type.Object({ action: Type.Literal('set_routine'), owner: BotCaller, name: Routine.properties.name, schedule: RoutineSchedule, prompt: Type.Optional(Type.String({ minLength: 1, maxLength: ROUTINE_PROMPT_LIMIT })),
    model: Type.Optional(Type.String({ minLength: 1, maxLength: 256 })), maxRunsPerDay: Type.Optional(Type.Integer({ minimum: 1, maximum: ROUTINE_RUNS_PER_DAY_LIMIT })),
    maxUsdPerDay: Type.Optional(Type.Number({ minimum: 0.01, maximum: ROUTINE_USD_PER_DAY_LIMIT })),
    /** The routine ends by itself after this many minutes from now. */
    untilMinutes: Type.Optional(Type.Integer({ minimum: 1, maximum: 30 * 24 * 60 })),
    /** What started the turn the call is made in: an unattended chain sets no routines. */
    cause: Type.Optional(TurnCause) }, object),
  // bot: another bot's routines, which only the primary bot reads.
  Type.Object({ action: Type.Literal('list_routines'), owner: BotCaller, bot: Type.Optional(Type.String({ minLength: 1, maxLength: 300 })) }, object),
  // A bot reads its own unattended usage; the primary bot also reads one other bot's (bot: its name or id) or every bot's (bot: all).
  Type.Object({ action: Type.Literal('read_usage'), owner: BotCaller, bot: Type.Optional(Type.String({ minLength: 1, maxLength: 300 })) }, object),
  Type.Object({ action: Type.Literal('pause_routine'), owner: BotCaller, name: Routine.properties.name, paused: Type.Boolean() }, object),
  Type.Object({ action: Type.Literal('delete_routine'), owner: BotCaller, name: Routine.properties.name }, object),
  Type.Object({ action: Type.Literal('bot_session'), owner: BotCaller, bot: Type.String({ minLength: 1, maxLength: 300 }) }, object),
  // An assistant's main session lists the account's other assistants, and messages one.
  Type.Object({ action: Type.Literal('list_assistants'), owner: Type.Object({ providerId: id, nativeSessionId: NativeSessionRef.properties.nativeSessionId }, object) }, object),
  Type.Object({ action: Type.Literal('message_assistant'), owner: Type.Object({ providerId: id, nativeSessionId: NativeSessionRef.properties.nativeSessionId }, object),
    to: Type.String({ minLength: 1, maxLength: 300 }), operationId: id, text: Type.String({ minLength: 1, maxLength: ASSISTANT_MESSAGE_LIMIT }), replyTo: Type.Optional(AssistantMessageId) }, object),
  // An assistant opens a room with others, and speaks or passes when the room asks it.
  Type.Object({ action: Type.Literal('open_room'), owner: Type.Object({ providerId: id, nativeSessionId: NativeSessionRef.properties.nativeSessionId }, object), operationId: id,
    name: Type.String({ minLength: 1, maxLength: 120 }), topic: roomText, members: Type.Array(Type.String({ minLength: 1, maxLength: 300 }), { minItems: 1, maxItems: 7 }),
    minutes: Type.Integer({ minimum: 1, maximum: ROOM_MINUTES_LIMIT }), cause: Type.Optional(TurnCause) }, object),
  Type.Object({ action: Type.Literal('room_say'), owner: Type.Object({ providerId: id, nativeSessionId: NativeSessionRef.properties.nativeSessionId }, object), roomId: id, text: roomText,
    done: Type.Optional(Type.Boolean()) }, object),
  Type.Object({ action: Type.Literal('room_pass'), owner: Type.Object({ providerId: id, nativeSessionId: NativeSessionRef.properties.nativeSessionId }, object), roomId: id }, object),
]);
export type TeamHostCall = Static<typeof TeamHostCall>;
export const TeamSeat = Type.Object({ teamId: id, source: TeamSource, member: TeamMember,
  /** The seat belongs to a task: its worker as Leader, or the main session that owns it as requester. */
  task: Type.Optional(Type.Object({ title: TaskTitle, review: Type.Optional(Type.Literal(true)), triage: Type.Optional(Type.Literal(true)), quiet: Type.Optional(Type.Literal(true)),
    /** The sub-session is one run of its bot's routine: it may also keep its bot's pages. */
    routine: Type.Optional(Type.Literal(true)) }, object)),
  /** The seat is one assistant's main session in a link: bound where it is, it only receives messages. */
  link: Type.Optional(Type.Object({ peer: Type.String({ minLength: 1, maxLength: 256 }) }, object)),
  /** The seat is one bot's main session, receiving its inbox; mission: a bot this seat creates, which starts with it. */
  inbox: Type.Optional(Type.Object({ botId: BotId, mission: Type.Optional(BotMission) }, object)),
  /** The seat is one assistant's main session in a room. */
  room: Type.Optional(Type.Object({ name: Type.String({ minLength: 1, maxLength: 120 }) }, object)),
  /** The seat is a bot's answer session: it starts with the bot's mission and memory, and works where its main session works. */
  ask: Type.Optional(Type.Object({ botId: BotId, mission: Type.Optional(BotMission), personality: Type.Optional(BotPersonality), style: Type.Optional(Type.String({ minLength: 1, maxLength: STYLE_LIMIT })), memory: Type.Optional(Type.Array(BotFact, { maxItems: 50 })) }, object)) }, object);
export type TeamSeat = Static<typeof TeamSeat>;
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
export const isTeamHostCall = (value: unknown): value is TeamHostCall => Value.Check(TeamHostCall, value);
export const isTeamSeat = (value: unknown): value is TeamSeat => Value.Check(TeamSeat, value);

export const isTeamMember = (value: unknown): value is TeamMember => Value.Check(TeamMember, value);

