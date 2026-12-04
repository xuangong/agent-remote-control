import { createWindowView, isBotView, windowSessionIdentity, workSessionViewsOf, type WindowGroup, type WindowGroupOperation, type WindowSessionBinding } from '@orchardworks/agent-remote-protocol';
import type { BotPlace } from './workbench-mode.js';

/**
 * Opening a sub-session (a work session of a bot) from anywhere in Chats: what to show and what to save.
 *
 * Contract
 * - The result is always a session place, never a bot's: a sub-session is directed by its bot and the person only, and no path can
 *   turn it into a bot.
 * - Saving is an attached view in the group of the bot it works for, bound with that bot's session as `subSessionOf`, which lists it
 *   under the bot. A sub-session already saved under the bot (attached or loose in its group) is shown without a new view. A
 *   sub-session whose bot is in no group is shown and nothing is saved.
 */
export interface OpenedWorkSession { place: Extract<BotPlace, { kind: 'session' }>; save?: { groupId: string; operation: WindowGroupOperation } }

interface Ref { hostId?: string; providerId: string; nativeSessionId: string }
export interface WorkSessionChild extends Ref { title: string }

const identity = (ref: Ref) => windowSessionIdentity({ hostId: ref.hostId ?? 'local', providerId: ref.providerId, nativeSessionId: ref.nativeSessionId });

export function openWorkSession(groups: readonly WindowGroup[], owner: Ref, child: WorkSessionChild, newViewId: () => string = () => crypto.randomUUID()): OpenedWorkSession {
  const hostId = child.hostId ?? 'local';
  const session = { hostId, providerId: child.providerId, nativeSessionId: child.nativeSessionId, title: child.title };
  const place: OpenedWorkSession['place'] = { kind: 'session', session };
  const subSessionOf = { hostId: owner.hostId ?? 'local', providerId: owner.providerId, nativeSessionId: owner.nativeSessionId };
  for (const group of groups) {
    const bot = group.window.views.find(view => isBotView(view) && identity(view.binding) === identity(subSessionOf));
    if (!bot || !isBotView(bot)) continue;
    if (workSessionViewsOf(group, bot).some(view => identity(view.binding) === identity(session))) return { place };
    const binding: WindowSessionBinding = { ...session, subSessionOf };
    return { place, save: { groupId: group.window.id, operation: { type: 'view.create', view: { ...createWindowView(newViewId(), binding, 'attached'), attachedTo: bot.id } } } };
  }
  return { place };
}
