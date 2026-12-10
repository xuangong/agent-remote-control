/**
 * A bot's main session busy too long (operating model 2.5), kept on its inbox seat: when the turn started (`busySince`) and when its current
 * step did (`stepSince`), from what its Host reports. Past a limit the bot is told once per turn, inside that turn, to move the work away.
 */
import { createHash } from 'node:crypto';
import { busyNoteText, mainSessionBusy, type TeamMember } from '@orchardworks/agent-remote-protocol';
import { assertTeamQueueCapacity, type SavedTeam } from './team-delivery.js';

/** In a change: the seat's activity as its Host reports it, with how long its current step has run when busy. */
export function recordActivity(team: SavedTeam, self: TeamMember, activity: TeamMember['activity'], now: number, stepForMs?: number): void {
  if (activity !== 'busy') { delete self.busySince; delete self.stepSince; return; }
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
