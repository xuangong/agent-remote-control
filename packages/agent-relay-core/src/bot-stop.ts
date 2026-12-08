/**
 * Stop everything (coordination gaps design 1): one action of the person, or one call of a bot, stops all that a standing bot runs, and optionally all
 * its staff run. Applied to the Teams inside one change. Pure: the caller names the bots, the time, and whether a bot stops itself.
 *
 * For each bot it withdraws the input queued for its main session and its sub-sessions (never the person's words), marks its main session and each live
 * sub-session `stopAll` (their Host cancels a running turn, unless the bot stopped itself, and stops their background work), pauses their goals, and
 * fails its routine runs that wait or run. Sub-sessions stay, idle, with their context: they are not ended. Routines are not paused.
 */
import { STOPS_KEPT, routineRunChain, type BotStop, type TeamMember } from '@orchardworks/agent-remote-protocol';
import type { SavedTeam } from './team-delivery.js';

export type StopCounts = BotStop['requested'];
const live = (team: SavedTeam) => team.status === 'active' && !!team.task && team.task.state !== 'ended';
/** The person's own words that reached a bot through the Relay are never withdrawn. */
const persons = (text: string) => text.startsWith('[The person ');
const same = (seat: TeamMember, other: TeamMember | undefined) => !!other && other.hostId === seat.hostId && other.providerId === seat.providerId && other.nativeSessionId === seat.nativeSessionId;

/** Stops one bot's work in the Teams and keeps the record of it on its inbox; the counts are what the Relay asked, before any Host confirms. */
export function stopBot(teams: SavedTeam[], botId: string, now: number, by: string, options: { keepTurn?: boolean; reason?: string } = {}): StopCounts {
  const counts: StopCounts = { turns: 0, subSessions: 0, messages: 0, runs: 0, seats: 0 };
  const inbox = teams.find(team => team.inbox?.botId === botId && team.status === 'active');
  if (!inbox) return counts;
  const seat = inbox.members[0]!;
  const withdraw = (team: SavedTeam, to: string) => { for (const message of team.messages) if (message.to === to && message.status === 'queued' && !persons(message.text)) { message.status = 'canceled'; counts.messages++; } };
  withdraw(inbox, seat.id);
  if (seat.activity === 'busy' && !options.keepTurn) counts.turns++;
  seat.stopAll = { at: now, turn: !options.keepTurn }; counts.seats++;
  inbox.revision++; inbox.updatedAt = now;
  for (const team of teams) {
    if (!live(team) || routineRunChain(team) || !same(seat, team.members[1])) continue;
    const task = team.task!, worker = team.members[0]!;
    withdraw(team, worker.id);
    if (task.state === 'working' || task.state === 'needs_input' || task.background) counts.subSessions++;
    worker.stopAll = { at: now, turn: true }; counts.seats++;
    if (task.goal && task.goal.status === 'active') { task.goal.status = 'paused'; task.goal.want = 'paused'; task.goal.lastReason = 'Stopped.'; task.goal.updatedAt = now; task.goalRevision = (task.goalRevision ?? 0) + 1; }
    delete task.background;
    team.revision++; team.updatedAt = now;
  }
  for (const routine of inbox.inbox!.routines ?? []) for (const run of routine.runs) if (run.state === 'waiting' || run.state === 'running') {
    run.state = 'failed'; run.reason = 'stopped'; run.endedAt = now; run.startedAt ??= now; counts.runs++;
  }
  const box = inbox.inbox!;
  box.stops = [...box.stops ?? [], { at: now, by, ...(options.reason ? { reason: options.reason } : {}), requested: counts, confirmed: { seats: 0, turns: 0, tasks: 0 } }].slice(-STOPS_KEPT);
  return counts;
}

/** A Host did what a member's stop asked: the stop of the bot that member serves, made at `at`, counts it. Returns whether a stop took it. */
export function confirmStop(teams: SavedTeam[], teamId: string, memberId: string, at: number, report: { turn: boolean; tasks: number }): boolean {
  const team = teams.find(item => item.id === teamId), member = team?.members.find(item => item.id === memberId);
  if (!team || !member || member.stopAll?.at !== at) return false;
  // The stop is kept on the inbox of the bot: the team itself, or for a sub-session the inbox whose seat owns it.
  const inbox = team.inbox ? team : teams.find(item => item.inbox && item.status === 'active' && same(item.members[0]!, team.members[1]));
  const stop = inbox?.inbox?.stops?.find(item => item.at === at);
  if (!stop) return false;
  stop.confirmed = { seats: stop.confirmed.seats + 1, turns: stop.confirmed.turns + (report.turn ? 1 : 0), tasks: stop.confirmed.tasks + report.tasks };
  return true;
}

/** The bot and its staff below it, depth first, at most `limit`. */
export function staffLine(directory: ReadonlyArray<{ key: string; chief?: string }>, botId: string, staff: boolean, limit: number): string[] {
  const order: string[] = [];
  const visit = (key: string) => {
    if (order.length >= limit || order.includes(key)) return;
    order.push(key);
    if (staff) for (const item of directory) if (item.chief === key) visit(item.key);
  };
  visit(botId);
  return order;
}
