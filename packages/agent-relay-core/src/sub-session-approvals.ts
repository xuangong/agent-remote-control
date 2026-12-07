/**
 * The standing approvals a sub-session holds (bots plan 9d). The person's choice "this chain, this folder" made on a request of a
 * sub-session is kept on the sub-session's Team as well as in the chain: a sub-session's turns move to the chain of each message its
 * bot hands it, so the chain's approval alone would end with the next message. The sub-session's approval covers every later turn of
 * it in that folder or below it, whatever chain the turn belongs to, until the sub-session ends or the person revokes the approval in
 * the chain it was made in. Relay-only: it is never projected to clients.
 */
import type { SavedTeam } from './team-delivery.js';

/** The most folders one sub-session holds a standing approval for. */
export const SUB_SESSION_APPROVAL_LIMIT = 20;
/** cwd: the folder. chain: the chain the choice was made in. at: when. applied: how many requests it answered. */
export interface SubSessionApproval { cwd: string; chain: string; at: number; applied: number }

/** A path with its separators made `/`, its `.` and `..` segments resolved and no trailing separator. */
function normalized(path: string): string {
  const slashed = path.replace(/\\/g, '/'), absolute = slashed.startsWith('/'), parts: string[] = [];
  for (const part of slashed.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') parts.pop(); else parts.push(part);
  }
  return (absolute ? '/' : '') + parts.join('/');
}
/** Whether a request in `cwd` lies in `folder`: the folder itself or a folder under it, on a separator boundary. */
export function folderCovers(folder: string, cwd: string): boolean {
  const base = normalized(folder), path = normalized(cwd);
  return path === base || path.startsWith(base.endsWith('/') ? base : base + '/');
}

const live = (team: SavedTeam) => team.status === 'active' && !!team.task && team.task.state !== 'ended';
/** The sub-session's standing approval that covers this folder, while the sub-session lasts. */
export function subSessionCovering(team: SavedTeam, cwd: string): SubSessionApproval | undefined {
  return live(team) ? team.subSessionApprovals?.find(item => folderCovers(item.cwd, cwd)) : undefined;
}
/** Whether the person's choice for this folder can be kept: it is covered already or the sub-session has room for it. */
export function subSessionHasRoom(team: SavedTeam, cwd: string): boolean {
  return !!subSessionCovering(team, cwd) || (team.subSessionApprovals?.length ?? 0) < SUB_SESSION_APPROVAL_LIMIT;
}
/** Keeps the person's choice on the sub-session; a folder already covered is kept once. */
export function approveSubSession(team: SavedTeam, cwd: string, chain: string, now: number): void {
  if (!live(team) || subSessionCovering(team, cwd)) return;
  if (!subSessionHasRoom(team, cwd)) throw new Error('This sub-session already holds the most standing approvals; revoke one first.');
  (team.subSessionApprovals ??= []).push({ cwd, chain, at: now, applied: 0 });
}
/** The person revoked the approval of this folder in this chain: the sub-session's own copy of it ends too. Returns whether one ended. */
export function revokeSubSession(team: SavedTeam, chain: string, cwd: string): boolean {
  const kept = (team.subSessionApprovals ?? []).filter(item => item.chain !== chain || item.cwd !== cwd);
  if (kept.length === (team.subSessionApprovals?.length ?? 0)) return false;
  if (kept.length) team.subSessionApprovals = kept; else delete team.subSessionApprovals;
  return true;
}
export function validSubSessionApprovals(value: unknown): boolean {
  return Array.isArray(value) && value.length <= SUB_SESSION_APPROVAL_LIMIT && value.every(item => !!item && typeof item === 'object' && !Array.isArray(item)
    && Object.keys(item).every(key => ['cwd', 'chain', 'at', 'applied'].includes(key))
    && typeof item.cwd === 'string' && item.cwd.length > 0 && item.cwd.length <= 4096 && typeof item.chain === 'string' && /^c_[0-9a-f]{16}$/.test(item.chain)
    && Number.isSafeInteger(item.at) && item.at >= 0 && Number.isSafeInteger(item.applied) && item.applied >= 0);
}
