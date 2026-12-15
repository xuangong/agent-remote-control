/**
 * A bot's main session busy too long (operating model 2.5), kept on its inbox seat: when the turn started (`busySince`) and when its current
 * step did (`stepSince`), from what its Host reports. Past a limit the bot is told once per turn, inside that turn, to move the work away.
 */
import { createHash } from 'node:crypto';
import { busyNoteText, mainSessionBusy, type TeamMember } from '@orchardworks/agent-remote-protocol';
import { assertTeamQueueCapacity, type SavedTeam } from './team-delivery.js';

/** How far the start of the turn the runtime reports may drift from the one the seat holds (each report's delay) and still be that turn. */
export const TURN_CLOCK_SLACK_MS = 10_000;

/**
 * In a change: the seat's activity as its Host reports it, with how long its current step and turn have run when busy. The turn's length comes
 * from the runtime: a turn a Controller restart ended, while the Relay still held the seat busy, is another turn and never counts (IM audit N26).
 */
export function recordActivity(team: SavedTeam, self: TeamMember, activity: TeamMember['activity'], now: number, stepForMs?: number, turnForMs?: number): void {
  if (activity !== 'busy') { delete self.busySince; delete self.stepSince; return; }
  const started = turnForMs === undefined ? undefined : now - turnForMs;
  if (started !== undefined && (self.busySince === undefined || Math.abs(self.busySince - started) > TURN_CLOCK_SLACK_MS)) { self.busySince = started; delete self.stepSince; }
  self.busySince ??= now;
  self.stepSince = Math.max(self.busySince, stepForMs === undefined ? self.stepSince ?? self.busySince : now - stepForMs);
  if (team.inbox) noteBusy(team, self, now);
}

/** In a change: tells the bot, inside its running turn and once per turn, that its main session has been busy too long. */
function noteBusy(team: SavedTeam, self: TeamMember, now: number): void {
  const box = team.inbox!, busy = mainSessionBusy({ now, ...(self.busySince === undefined ? {} : { busySince: self.busySince }), ...(self.stepSince === undefined ? {} : { stepSince: self.stepSince }) });
  if (!busy || box.busyNoted === self.busySince) return;
  box.busyNoted = self.busySince!;
  const message = { id: createHash('sha256').update(JSON.stringify(['busy-note', team.id, self.busySince])).digest('hex'), from: self.id, to: self.id, text: busyNoteText(busy), status: 'queued' as const, createdAt: now, steer: true as const };
  if (team.messages.some(item => item.id === message.id)) return;
  assertTeamQueueCapacity(team, message);
  team.messages.push(message);
}
