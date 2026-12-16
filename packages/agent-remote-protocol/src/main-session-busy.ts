/**
 * A bot's main session busy too long (operating model 2.5): one rule that the Relay (the bot's note, `list_bots`) and the page (the card)
 * read alike. A main session should answer within minutes, so one step over 2 minutes or one turn over 10 minutes is too long.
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

const minutes = (ms: number) => Math.floor(ms / 60_000);
export const BUSY_REMINDER = 'Your main turn has reached 30 seconds. Answer the person first and consider delegating any remaining execution.';
export const BUSY_REQUIRED = 'Your main turn has reached 60 seconds. Hand unfinished heavy work to a visible sub-session now. Do not stop or replay operations already in progress. Continue answering the person.';

/** The line that follows the frame of the note. */
export const BUSY_GUIDANCE = 'Your main session should be free to answer. Move this work to a sub-session (create_sub_session) or run it in the background, then answer what waits.';
/** The frame of the note: the minutes of the turn and of the step. */
export const busyFrame = /^\[Busy in main session · (\d+) min in this turn · (\d+) min in this step\]$/;

/** The note a bot reads, once per turn, when its own main session has been busy too long. */
export function busyNoteText(busy: Pick<MainSessionBusy, 'turnMs' | 'stepMs'> & Partial<Pick<MainSessionBusy, 'over'>>): string {
  return `[Busy in main session · ${minutes(busy.turnMs)} min in this turn · ${minutes(busy.stepMs)} min in this step]\n${busy.turnMs >= 60_000 ? BUSY_REQUIRED : BUSY_REMINDER}`;
}
