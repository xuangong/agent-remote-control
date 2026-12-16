/** Main turn occupancy is observed at presence polls. Never interrupt a command or infer its outcome from elapsed time. */
import { createHash } from 'node:crypto';
import { busyNoteText, parseTaskInputs, type TeamMember } from '@orchardworks/agent-remote-protocol';
import { assertTeamQueueCapacity, type SavedTeam } from './team-delivery.js';

export function recordActivity(team: SavedTeam, self: TeamMember, activity: TeamMember['activity'], now: number, stepForMs?: number): void {
  const box = team.inbox;
  if (activity !== 'busy' || box?.waiting) {
    if (box && self.busySince !== undefined) {
      team.messages = team.messages.filter(item => item.status !== 'queued' || !item.steer || item.from !== self.id || !parseTaskInputs(item.text)?.every(input => input.kind === 'busy'));
    }
    delete self.busySince; delete self.stepSince;
    return;
  }
  self.busySince ??= now;
  self.stepSince = Math.max(self.busySince, stepForMs === undefined ? self.stepSince ?? self.busySince : now - stepForMs);
  if (!box) return;
  const since = self.busySince, turnMs = now - since;
  if (turnMs > 120_000 && !box.busyViolations?.includes(since))
    box.busyViolations = [...box.busyViolations ?? [], since].slice(-50);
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
