import { Type, type Static } from '@sinclair/typebox';
import { NativeSessionRef } from './session-succession.js';
import { SkillBody, SkillDescription, SkillFiles, SkillName } from './account-library.js';
import { Value } from '@sinclair/typebox/value';
import { HOST_NOTE_LIMIT, HOST_NOTE_WHY_LIMIT } from './host-notes.js';
import { ATTACHMENT_CHUNK_BYTES, ATTACHMENTS_PER_MESSAGE, AttachmentId, BotAttachment, BotId, BotFact, BotGuidance, BotMission, BotPersonality, STYLE_LIMIT, BoardItem, BoardItemEdit, BoardPlanEdit, Page, PageId } from './bots.js';
import { StandingApproval, TurnCause } from './chains.js';
import { Routine, ROUTINE_PROMPT_LIMIT, ROUTINE_RUNS_PER_DAY_LIMIT, ROUTINE_USD_PER_DAY_LIMIT } from './routines.js';
import { RoutineSchedule } from './routine-schedule.js';
import { MemoryTier, NOTE_DAYS_MAX, RECALL_MAX } from './memory-tiers.js';
import { BOT_MOVES_KEPT, MOVE_HANDOFF_LIMIT, MOVE_REASON_LIMIT } from './bot-migration.js';
import { TurnUsage } from './unattended.js';
import { FirstReplyMs } from './first-reply.js';
import { ReviewAboutWrite, ReviewSkillWrite, RecordReview, REVIEW_WRITES } from './review.js';
import { TaskBrief, TaskOwner, TaskWorkspace, AssistantMessageId, ASSISTANT_MESSAGE_LIMIT, ROOM_MINUTES_LIMIT, TaskOutcome, TaskGoalAsk, TaskGoalReport, SUB_GOAL_REASON_LIMIT, TaskTitle, SubSessionFork, TASK_BRIEF_LIMIT, TASK_SUMMARY_LIMIT, TASK_TOLD_LIMIT, SUB_SESSION_LINE_LIMIT, SUB_SESSION_NAME_LIMIT } from './task.js';
import { withFallback, actionSet } from './tolerant-read.js';
import { MISSION_WHY_LIMIT, MessagePriority, TeamMember, TeamSource } from './team.js';

// The calls a Host makes to its Relay for its bots' Teams, and the seat a Host binds for each: the Host's side of the bots, which a
// browser never reads, so the workbench's code does not carry them.
const object = { additionalProperties: false } as const;
const id = Type.String({ minLength: 1, maxLength: 256 });
const short = Type.String({ maxLength: 2048 });
const text = Type.String({ minLength: 1, maxLength: 16000 });
const enumOf = <T extends string>(...values: T[]) => Type.Union(values.map(value => Type.Literal(value)));
const gitObject = Type.String({ pattern: '^[0-9a-f]{7,64}$' });
const roomText = Type.String({ minLength: 1, maxLength: ASSISTANT_MESSAGE_LIMIT });
/** The tier of a memory write and, for a note, how many days it lasts. */
const memoryWrite = { tier: Type.Optional(MemoryTier), days: Type.Optional(Type.Integer({ minimum: 1, maximum: NOTE_DAYS_MAX })) };
/** A bot calling as its own main session. */
const BotCaller = Type.Object({ providerId: id, nativeSessionId: NativeSessionRef.properties.nativeSessionId }, object);
/** A message that crosses from one bot to another (bots design 3.4). */
export const BOT_MESSAGE_LIMIT = 300;
const BotText = Type.String({ minLength: 1, maxLength: BOT_MESSAGE_LIMIT });
/** The longest cursor a Team poll carries. */
export const TEAM_POLL_CURSOR_LIMIT = 128;
export const TeamHostCall = Type.Union([
  // cursor: only to a Relay that acknowledged teamDeltas in registered. The answer is then a `TeamPollDelta`: the Teams changed since the
  // poll that returned this cursor and the ids that left; a cursor the Relay does not hold (empty, older, from before a restart) gets all of them.
  Type.Object({ action: Type.Literal('poll'), cursor: Type.Optional(Type.String({ maxLength: TEAM_POLL_CURSOR_LIMIT })) }, object),
  Type.Object({ action: Type.Literal('read'), teamId: id, memberId: id }, object),
  Type.Object({ action: Type.Literal('presence'), teamId: id, memberId: id, activity: withFallback(enumOf('idle', 'busy', 'unknown'), 'unknown'),
    // A task worker's pending native interaction, which only the person answers.
    interaction: Type.Optional(Type.String({ minLength: 1, maxLength: TASK_TOLD_LIMIT })),
    // Complete live child-turn sample. Keys are opaque and no child prompt travels.
    nativeRuns: Type.Optional(Type.Array(Type.Object({
      key: Type.String({ pattern: '^[a-f0-9]{32}$' }), elapsedMs: Type.Integer({ minimum: 0, maximum: 7 * 24 * 60 * 60_000 }),
    }, object), { maxItems: 50 })),
    // While busy: how long since the session last did anything, the length of its current step so far.
    stepForMs: Type.Optional(Type.Integer({ minimum: 0, maximum: 7 * 24 * 60 * 60_000 })),
    // While busy: how long the session's current turn has run, as its runtime says; a turn a Controller restart ended never counts in it.
    turnForMs: Type.Optional(Type.Integer({ minimum: 0, maximum: 7 * 24 * 60 * 60_000 })) }, object),
  Type.Object({ action: Type.Literal('claim'), routineInputId: Type.Optional(id), teamId: id, memberId: id, messageId: id, expectedNativeSessionId: Type.Optional(NativeSessionRef.properties.nativeSessionId) }, object),
  Type.Object({ action: Type.Literal('settle'), teamId: id, memberId: id, messageId: id, resolvedTarget: Type.Optional(NativeSessionRef), outcome: withFallback(enumOf('accepted', 'rejected', 'unknown'), 'unknown'), acceptance: Type.Optional(withFallback(enumOf('started', 'queued', 'handled'), 'queued')), error: Type.Optional(short) }, object),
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
  Type.Object({ action: Type.Literal('sub_session_goal'), owner: BotCaller, subSessionId: id, op: actionSet('set', 'clear', 'pause', 'resume'), operationId: Type.Optional(id),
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
    notice: Type.Optional(withFallback(enumOf('progress', 'blocked', 'silent'), 'silent')),
    finalSummary: Type.Optional(Type.String({ minLength: 1, maxLength: TASK_SUMMARY_LIMIT })) }, object),
  // A sub-session's turn ended: its Host sends the outcome and the final text, never the model.
  Type.Object({ action: Type.Literal('sub_turn_end'), teamId: id, memberId: id, reportId: Type.Optional(id), outcome: TaskOutcome, text: Type.Optional(Type.String({ minLength: 1, maxLength: TASK_SUMMARY_LIMIT })),
    /** Historical completion bound to the original started assignment. Pending usage cannot authorize a charge. */
    recovery: Type.Optional(Type.Object({ messageId: id, target: NativeSessionRef, usagePending: Type.Optional(Type.Literal(true)) }, object)),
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
  // Separate from usage so an older Relay can still count the turn.
  Type.Object({ action: Type.Literal('result_turn'), owner: BotCaller,
    results: Type.Array(Type.Object({ taskId: id, bodyHash: Type.String({ pattern: '^[0-9a-f]{64}$' }) }, object), { minItems: 1, maxItems: 16 }),
    reply: Type.String({ maxLength: 600 }), completedTools: Type.Array(id, { maxItems: 16 }) }, object),
  // A bot's turn ended: its Host counts the turn and its usage in the turn's chain.
  // The Controller saved the acknowledgement of the exact terminal report. The Relay can now retire its binding.
  Type.Object({ action: Type.Literal('routine_ack'), teamId: id, memberId: id, messageId: id, target: NativeSessionRef,
    chain: Type.String({ pattern: '^c_[0-9a-f]{16}$' }), inputId: id, turnId: id }, object),
  // The original Controller observed this initiating input, its own terminal event and native quiescence.
  Type.Object({ action: Type.Literal('routine_turn'), teamId: id, memberId: id, messageId: id, target: NativeSessionRef,
    chain: Type.String({ pattern: '^c_[0-9a-f]{16}$' }), inputId: id, turnId: id, idle: Type.Literal(true),
    outcome: withFallback(enumOf('finished', 'failed', 'interrupted', 'unknown'), 'unknown'), endedAt: Type.Integer({ minimum: 0 }),
    tokens: Type.Integer({ minimum: 0 }), costUsd: Type.Optional(Type.Number({ minimum: 0 })), usage: Type.Optional(TurnUsage) }, object),
  Type.Object({ action: Type.Literal('chain_turn'), owner: BotCaller,
    receipt: Type.Optional(Type.Object({ id: Type.String({ pattern: '^[a-f0-9]{64}$' }), sequence: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }) }, object)), cause: TurnCause, tokens: Type.Integer({ minimum: 0 }), costUsd: Type.Optional(Type.Number({ minimum: 0 })), usage: Type.Optional(TurnUsage),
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
  // archived: search the board's archive, the finished items that left it, by words of their title or result ('' lists the newest).
  Type.Object({ action: Type.Literal('board'), owner: BotCaller, bot: Type.Optional(Type.String({ minLength: 1, maxLength: 300 })), item: Type.Optional(BoardItem.properties.key), workLog: Type.Optional(Type.Literal(true)),
    since: Type.Optional(Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })), archived: Type.Optional(Type.String({ maxLength: 120 })) }, object),
  // Every write names the version it read (bots design 6.1). A new item names none; `assignee` is a bot by name or id, or self. parent null clears it.
  Type.Object({ action: Type.Literal('update_board'), owner: BotCaller,
    items: Type.Optional(Type.Array(Type.Object({ ...BoardItemEdit.properties,
      ifCurrent: Type.Optional(Type.String({ pattern: '^[0-9a-f]{64}$', maxLength: 64 })) }, object), { minItems: 1, maxItems: 10 })), plan: Type.Optional(BoardPlanEdit) }, object),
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

/**
 * The answer to a poll with a cursor: the Teams that changed since the poll that returned `since` (each read on its own, as a full poll's are)
 * and the ids that left; `full` when the Relay did not hold that cursor and `teams` is all of them.
 */
export interface TeamPollDelta { cursor: string; full?: true; teams: unknown[]; left: string[] }
/** A delta answer's shape; its Teams are read one by one by the caller. */
export const readTeamPollDelta = (value: unknown): TeamPollDelta | undefined => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const delta = value as Partial<TeamPollDelta>;
  if (typeof delta.cursor !== 'string' || delta.cursor.length > TEAM_POLL_CURSOR_LIMIT || !Array.isArray(delta.teams) || !Array.isArray(delta.left) || !delta.left.every(id => typeof id === 'string')
    || delta.full !== undefined && delta.full !== true) return undefined;
  return { cursor: delta.cursor, ...(delta.full ? { full: true as const } : {}), teams: delta.teams, left: delta.left };
};
export const isTeamHostCall = (value: unknown): value is TeamHostCall => Value.Check(TeamHostCall, value);
export const isTeamSeat = (value: unknown): value is TeamSeat => Value.Check(TeamSeat, value);
