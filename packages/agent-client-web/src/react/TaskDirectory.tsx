import { createContext, useContext } from 'react';
import type { BotPicture, BotThread, Board, BoardItem, BoardObservation, BoardItemEdit, BoardPlanEdit, BoardWriteResult, ChainAction, MoveReadiness, MoveStatus, MoveTarget, MissionVersion, PresenceAction, PresenceRecord, ReviewLogEntry, Routine, TaskView, UnattendedView } from '@orchardworks/agent-remote-protocol';

/** One thing the person asked a bot from a conversation (a mention) and what it answered, if it has. */
/** `avatarId` and `picture` draw the answering bot as the roster does (its view id, or its stored picture); without them the avatar comes from `botId`. */
export interface AskLine { readonly id: string; readonly botId: string; readonly bot: string; readonly avatarId?: string; readonly picture?: BotPicture; readonly text: string; readonly at: number; readonly answer?: { readonly text: string; readonly at: number } }
/** What a `/side` bot answered the conversation it was asked from: a card beside it, which the person may bring back into it. */
/** A page a bot keeps (markdown, written by its bot alone), with the bot that holds it; `team` marks the one shown as a card in its conversation and its chief's. */
export interface PageView { readonly pageId: string; readonly botId: string; readonly bot: string; readonly title: string; readonly contents: string; readonly version: number; readonly updatedAt: number; readonly team?: true }
export interface SideCard { readonly taskId: string; readonly title: string; readonly status: 'done' | 'failed'; readonly summary: string; readonly at: number }
/** A computer a bot may move to, as the page knows it: whether it is connected and the agents it offers. */
export interface MoveHost { readonly id: string; readonly name: string; readonly online: boolean; readonly providers: ReadonlyArray<{ readonly providerId: string; readonly displayName: string }> }
/** One entry of a bot's work log. */
export interface WorkLogLine { readonly seq: number; readonly at: number; readonly where: string; readonly question: string; readonly answer: string }
/** An answer session a bot has open: the conversation it answers, when it was last asked and how many questions it holds. */
export interface AnswerSession { readonly teamId: string; readonly conversation: string; readonly lastAt: number; readonly count: number }
/**
 * What the page knows about sub-sessions, for their cards: whether a sub-session's session can be opened, and opening it. The page supplies it;
 * without it a card shows the sub-session without the action.
 */
export interface TaskDirectory {
  canOpen(taskId: string): boolean;
  open(taskId: string): void;
  /** The bot's task a session is the worker of (a sub-session), when the Relay records it: the bot session it works for, its state and its goal. */
  workSessionOf?(session: { hostId?: string; providerId: string; nativeSessionId: string }): { taskId: string; title: string; owner: { hostId: string; providerId: string; nativeSessionId: string }; state: TaskView['state']; goal?: string } | undefined;
  /** The tasks a session owns, newest first. */
  owned(owner: { providerId: string; nativeSessionId: string }): readonly TaskView[];
  /** A bot's standing staff: the bots it created and is chief of (bots design 10). */
  staff?(botId: string): readonly { botId: string; name: string }[];
  /** The items of a standing bot's board, newest first (bots design 6). */
  board?(bot: { providerId: string; nativeSessionId: string }): readonly BoardItem[];
  /** A standing bot's whole board, its plan note and items, by the bot's id; what the page shows of it is read only except on the bot's own details. */
  boardOf?(botId: string): Board | undefined;
  previousBoards?(botId: string): readonly { id: string; board: Board }[];
  /** The name of a bot an item names as its assignee: a standing bot, or a temporary bot. */
  botName?(botId: string): string | undefined;
  /** The bots the person may assign an item of this bot's board to besides the bot itself: its standing staff and its temporary bots at work. */
  assignees?(botId: string): readonly { botId: string; name: string }[];
  /** Whether the session or bot doing an item can be opened from the page, and opening it: a standing bot's conversation, or a temporary bot beside its chief. */
  canOpenBot?(botId: string): boolean;
  openBot?(botId: string): void;
  /** The person edits a standing bot's items and plan note; the Relay tells the bots the edit changes, and the answer says what a stale edit overwrote. */
  writeBoard?(botId: string, edit: { items?: readonly BoardItemEdit[]; plan?: BoardPlanEdit; ifItem?: BoardObservation }): Promise<BoardWriteResult>;
  /** A standing bot's routines; absent where routines are unknown. */
  routinesOf?(botId: string): readonly Routine[] | undefined;
  /** What a standing bot's self-reviews wrote (the latest thirty, oldest first), and the person taking one entry back; false: the item changed since. */
  reviewOf?(botId: string): readonly ReviewLogEntry[];
  /** The latest versions of a standing bot's mission and guidance, oldest first: who set each, when and why (operating model 2.7). */
  missionsOf?(botId: string): readonly MissionVersion[];
  undoReview?(botId: string, entry: number): Promise<boolean>;
  /** A standing bot's presence record (its current state with the cause, and its recent changes) and the owner's actions on it: prepare, retry, let it sleep. The answer to an action is the record after it. */
  presenceLog?: { read(botId: string): Promise<PresenceRecord>; act(botId: string, action: PresenceAction): Promise<PresenceRecord> };
  /** Moving a standing bot to another computer (`bot-migration.md`): its move as the Relay keeps it, a start, and the computers it may move to. */
  moveBot?: { status(botId: string): Promise<MoveStatus>; start(botId: string, target: MoveTarget): Promise<MoveStatus>; check(botId: string, target: MoveTarget): Promise<MoveReadiness>; hosts(): readonly MoveHost[] };
  /** The account's unattended work as the Relay reports it now (time zone, pause, budget, usage), read when a bot's details are open. */
  unattendedOf?(): Promise<UnattendedView | undefined>;
  /** The person changes the account's unattended settings (a bot's own pause, for one); the Relay merges the patch. */
  setUnattended?(patch: Extract<ChainAction, { action: 'set_unattended' }>['patch']): Promise<void>;
  /** The person's own routine operations on a standing bot (set, pause, delete, test), then the roster follows. */
  routineAct?(action: Extract<ChainAction, { action: 'routine_set' | 'routine_pause' | 'routine_delete' | 'routine_test' | 'routine_rotate_hook' }>): Promise<unknown>;
  /** The public address of a webhook routine for its token, where this Relay has one; absent where it has none (the form then offers no webhook). */
  hookUrl?(token: string): string | undefined;
  /** Who manages a standing bot now (undefined: the person) and the standing bots it may be moved to. */
  chief?(botId: string): { current?: { botId: string; name: string }; choices: readonly { botId: string; name: string }[] };
  /** The person moves a standing bot to another chief, or to themselves (null); the Relay tells the bots. */
  setChief?(botId: string, chief: string | null): Promise<void>;
  /** The team pages shown as cards in the conversation of the main session: its own bot's, and its staff's. Updated in place from the record. */
  pages?(from: { providerId: string; nativeSessionId: string }): readonly PageView[];
  /** Every page a standing bot keeps, newest write first. */
  pagesOf?(botId: string): readonly PageView[];
  /** Whether a standing bot is the person's primary bot, and whether it can be (it reports to the person). */
  primary?(botId: string): { readonly current: boolean; readonly eligible: boolean };
  /** The person marks a standing bot as primary (replacing the one before), or clears the mark. */
  setPrimary?(botId: string, primary: boolean): Promise<void>;
  /** What bots said to each other, as the Relay records it (two-party threads): the marker lines of a bot's conversation and the thread view read it. */
  botThreads?: { read(botId: string, query?: { with?: string; before?: string; limit?: number }): Promise<BotThread> };
  /** How a standing bot looks where the page draws it: its name, and its avatar as the roster draws it (its view id, or its stored picture). */
  botFace?(botId: string): { readonly name: string; readonly avatarId?: string; readonly picture?: BotPicture } | undefined;
  /** The standing bots of the account, which a mention can ask (bots plan 8d). */
  bots?(): readonly { botId: string; name: string }[];
  /** The person asks a bot from a conversation: the bot answers in its answer session for that conversation, and nothing reaches the conversation's own session. */
  ask?(source: { hostId: string; providerId: string; nativeSessionId: string; title: string }, bot: { botId: string; name: string }, text: string): Promise<void>;
  /** What the person asked bots from this conversation and what they answered, oldest first (bots plan 8d). */
  asks?(from: { providerId: string; nativeSessionId: string }): readonly AskLine[];
  /** The `/side` bots asked from this conversation that have reported, oldest first (bots plan 9a). They never reach the conversation's own session as input. */
  sides?(from: { providerId: string; nativeSessionId: string }): readonly SideCard[];
  /** The person brings a side's answer into the conversation `agentId` as their own input. */
  bringBack?(card: SideCard, agentId: string): Promise<void>;
  /** A standing bot's work log: what its answer sessions answered elsewhere, newest first. */
  workLog?(botId: string): readonly WorkLogLine[];
  /** The answer sessions a standing bot has open now, newest first. */
  answering?(botId: string): readonly AnswerSession[];
  /** The person ends a sub-session: its running turn stops and its session is released. */
  act(taskId: string, action: 'stop_sub_session'): Promise<void>;
}
export const TaskDirectoryContext = createContext<TaskDirectory | undefined>(undefined);
export const useTaskDirectory = (): TaskDirectory | undefined => useContext(TaskDirectoryContext);
