/** Main turn occupancy is observed at presence polls. Never interrupt a command or infer its outcome from elapsed time. */
import { createHash } from 'node:crypto';
import { busyNoteText, nativeNoteText, nativeNoticeKey, parseTaskInputs, type TeamMember } from '@orchardworks/agent-remote-protocol';
import { assertTeamQueueCapacity, type SavedTeam } from './team-delivery.js';

/** How far the start of the turn the runtime reports may drift from the one the seat holds (each report's delay) and still be that turn. */
export const TURN_CLOCK_SLACK_MS = 10_000;
export const BUSY_VIOLATIONS_KEPT = 50;

/** A reminder belongs to the turn that triggered it, never to a successor session. */
export function isBusyReminder(message: SavedTeam['messages'][number], self: string): boolean {
  return message.steer === true && message.from === self && message.to === self && parseTaskInputs(message.text)?.every(input => input.kind === 'busy') === true;
}

/**
 * In a change: the seat's activity as its Host reports it, with how long its current step and turn have run when busy. The turn's length comes
 * from the runtime: a turn a Controller restart ended, while the Relay still held the seat busy, is another turn and never counts (IM audit N26).
 */
export function recordActivity(team: SavedTeam, self: TeamMember, activity: TeamMember['activity'], now: number, stepForMs?: number, turnForMs?: number): void {
  const box = team.inbox;
  const started = turnForMs === undefined ? undefined : Math.max(box?.busyAfterWait ?? 0, now - turnForMs);
  const reset = started !== undefined && self.busySince !== undefined && Math.abs(self.busySince - started) > TURN_CLOCK_SLACK_MS;
  if (activity !== 'busy' || box?.waiting || reset) {
    if (box) {
      if (box.waiting) box.busyAfterWait = now;
      else if (activity !== 'busy') delete box.busyAfterWait;
      team.messages = team.messages.filter(item => item.status !== 'queued' || nativeNoticeKey(item.text) !== undefined || !isBusyReminder(item, self.id));
    }
    delete self.busySince; delete self.stepSince;
    if (activity !== 'busy' || box?.waiting) return;
  }
  if (started !== undefined) self.busySince ??= started;
  self.busySince ??= now;
  self.stepSince = Math.max(self.busySince, stepForMs === undefined ? self.stepSince ?? self.busySince : now - stepForMs);
  if (!box) return;
  const since = self.busySince, turnMs = now - since;
  if (turnMs > 120_000 && !box.busyViolations?.includes(since))
    box.busyViolations = [...box.busyViolations ?? [], since].slice(-BUSY_VIOLATIONS_KEPT);
  if (turnMs < 30_000 || box.busyRequired === since || turnMs < 60_000 && box.busyNoted === since) return;
  const required = turnMs >= 60_000;
  const id = createHash('sha256').update(JSON.stringify(['busy-note', team.id, since, required])).digest('hex');
  const message = { id, from: self.id, to: self.id, text: busyNoteText({ turnMs, stepMs: now - self.stepSince }), status: 'queued' as const, createdAt: now, steer: true as const };
  if (team.messages.some(item => item.id === id)) return;
  // Advisory traffic must not reject a presence report when the inbox is full.
  try { assertTeamQueueCapacity(team, message); } catch { return; }
  team.messages.push(message);
  box.busyNoted = since;
  if (required) box.busyRequired = since;
}

/** A child can still be working when its parent is idle. Receipts survive reconnects and never hold a runtime open. */
export function recordNativeActivity(team: SavedTeam, self: TeamMember, now: number, runs: readonly { key: string; elapsedMs: number }[]): void {
  const box = team.inbox;
  if (!box) return;
  const active = new Set(runs.map(run => run.key));
  const obsolete = (message: SavedTeam['messages'][number]) => {
    if (message.status !== 'queued' || message.from !== self.id || message.to !== self.id || !message.steer) return false;
    const key = nativeNoticeKey(message.text);
    return key !== undefined && !active.has(key);
  };
  if (team.messages.some(obsolete)) team.messages = team.messages.filter(message => !obsolete(message));
  for (const { key, elapsedMs } of runs) {
    if (elapsedMs < 30_000) continue;
    const level = elapsedMs >= 60_000 ? 2 : 1;
    const notes = box.nativeNotices ??= [];
    let receipt = notes.find(row => row.key === key);
    if (!receipt) {
      if (notes.length >= 100) notes.splice(notes.findIndex(row => !active.has(row.key)), 1);
      receipt = { key, level: 0 };
      notes.push(receipt);
    }
    if (elapsedMs > 120_000 && !receipt.violated) {
      receipt.violated = true;
      if (!box.nativeViolations?.some(row => row.key === key))
        box.nativeViolations = [...box.nativeViolations ?? [], { key, at: now }].slice(-BUSY_VIOLATIONS_KEPT);
    }
    if (receipt.level >= level) continue;
    const id = createHash('sha256').update(JSON.stringify(['native-note', team.id, key, level])).digest('hex');
    // An unsent reminder is superseded by the requirement. Never touch a claimed delivery.
    const earlier = team.messages.findIndex(item => item.status === 'queued' && item.steer && item.from === self.id && item.to === self.id && nativeNoticeKey(item.text) === key);
    const message = { id, from: self.id, to: self.id, text: nativeNoteText(key, level === 2), status: 'queued' as const, createdAt: now, steer: true as const };
    const remaining = earlier < 0 ? team : { ...team, messages: team.messages.filter((_, index) => index !== earlier) };
    try { assertTeamQueueCapacity(remaining, message); } catch { continue; }
    if (earlier >= 0) team.messages.splice(earlier, 1);
    team.messages.push(message);
    receipt.level = level;
  }
}
