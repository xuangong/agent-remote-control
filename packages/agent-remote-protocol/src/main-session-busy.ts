/**
 * A bot's main session busy too long (operating model 2.5): one rule that the Relay (`list_bots`) and the page (the card)
 * read alike. The occupancy reminders below are earlier than this status change.
 */

/** One step (a tool call, a command) over this long keeps messages from the session until it ends. */
export const BUSY_STEP_MS = 2 * 60_000;
/** One turn over this long holds the main session that should communicate. */
export const BUSY_TURN_MS = 10 * 60_000;

export interface MainSessionBusyFacts {
  now: number;
  /** When the main session's current turn started; absent while it is idle. */
  busySince?: number;
  /** When its current step started: the last thing the session did. */
  stepSince?: number;
}
export interface MainSessionBusy {
  /** How long the turn has run and the step has. */
  turnMs: number;
  stepMs: number;
  /** Which limit it passed: the turn's, the step's, or both. */
  over: 'turn' | 'step' | 'both';
}

/** Whether the main session is busy too long, and how long; undefined while it is idle or within both limits. */
export function mainSessionBusy(facts: MainSessionBusyFacts): MainSessionBusy | undefined {
  if (facts.busySince === undefined) return undefined;
  const turnMs = Math.max(0, facts.now - facts.busySince), stepMs = Math.max(0, facts.now - (facts.stepSince ?? facts.busySince));
  const turn = turnMs >= BUSY_TURN_MS, step = stepMs >= BUSY_STEP_MS;
  if (!turn && !step) return undefined;
  return { turnMs, stepMs, over: turn && step ? 'both' : turn ? 'turn' : 'step' };
}

const minutes = (ms: number) => Math.floor(ms / 6000) / 10;
export const BUSY_REMINDER = 'Your main turn has reached 30 seconds. Answer the person first and consider delegating any remaining execution.';
export const BUSY_REQUIRED = 'Your main turn has reached 60 seconds. Hand unfinished heavy work to a visible sub-session now. Do not stop or replay operations already in progress. Continue answering the person.';

/** The line that follows the frame of the note. */
export const BUSY_GUIDANCE = 'Your main session should be free to answer. Move this work to a sub-session (create_sub_session) or run it in the background, then answer what waits.';
/** The frame of the note: the minutes of the turn and of the step. */
export const busyFrame = /^\[Busy in main session · ([0-9]+(?:\.[0-9])?) min in this turn · ([0-9]+(?:\.[0-9])?) min in this step\]$/;

/** The note a bot reads, at the reminder or handoff threshold. */
export function busyNoteText(busy: Pick<MainSessionBusy, 'turnMs' | 'stepMs'> & Partial<Pick<MainSessionBusy, 'over'>>): string {
  return `[Busy in main session · ${minutes(busy.turnMs)} min in this turn · ${minutes(busy.stepMs)} min in this step]\n${busy.turnMs >= 60_000 ? BUSY_REQUIRED : BUSY_REMINDER}`;
}

/** Opaque child-turn key. A notice can outlive its parent's turn, never its own work. */
export const nativeBusyFrame = /^\[Native child · ([a-f0-9]{32}) · (30|60) seconds\]$/;
export const nativeReminder = 'A native child has run for 30 seconds. Keep quick lookups short. Answer the person first and review remaining work.';
export const nativeRequired = 'A native child has run for 60 seconds. Hand remaining long work to a visible sub-session now. Do not stop, restart or duplicate work already underway.';
export function nativeNoteText(key: string, required: boolean): string {
  return `[Native child · ${key} · ${required ? 60 : 30} seconds]\n${required ? nativeRequired : nativeReminder}`;
}
export function nativeNoticeKey(text: string): string | undefined {
  const match = nativeBusyFrame.exec(text.split('\n', 1)[0]!);
  return match && text === nativeNoteText(match[1]!, match[2] === '60') ? match[1] : undefined;
}
