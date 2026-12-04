import { createWindowView, isBotView, isSubagentView, subagentViewsOf, windowSessionIdentity, type WindowGroup, type WindowGroupOperation, type WindowSessionBinding } from '@orchardworks/agent-remote-protocol';
import type { BotPlace } from './workbench-mode.js';
import type { SessionEntry } from './session-tree.js';

/**
 * Opening a native subagent from a conversation in Chats: what to show and what to save.
 *
 * Contract
 * - The result is always a session place carrying the parent session, so the conversation attaches it as a child and no path can
 *   turn it into an assistant.
 * - Saving is an attached view in the group of the bot the subagent belongs to, bound with the parent, which lists it under that bot.
 *   A subagent already saved under the bot is shown without a new view. A subagent of a subagent is saved under the same bot.
 * - A conversation that belongs to no bot (an Other session) is shown and nothing is saved.
 */
export interface OpenedSubagent { place: Extract<BotPlace, { kind: 'session' }>; save?: { groupId: string; operation: WindowGroupOperation } }

interface SourceSession { hostId?: string; providerId: string; nativeSessionId: string; agentId?: string }
interface Child { nativeSessionId: string; title: string }

const sameSession = (a: Pick<WindowSessionBinding, 'hostId' | 'providerId' | 'nativeSessionId'>, b: SourceSession) =>
  windowSessionIdentity(a) === windowSessionIdentity({ hostId: b.hostId ?? 'local', providerId: b.providerId, nativeSessionId: b.nativeSessionId });

/** The bot a conversation belongs to: the place's own bot, a bot showing that session, or the bot a subagent showing it hangs under. */
function ownerOf(groups: readonly WindowGroup[], place: BotPlace | undefined, source: SourceSession) {
  if (place?.kind === 'bot') {
    const group = groups.find(item => item.window.id === place.groupId), view = group?.window.views.find(item => item.id === place.viewId);
    return group && view && isBotView(view) ? { group, view } : undefined;
  }
  for (const group of groups) {
    const bot = group.window.views.find(view => isBotView(view) && sameSession(view.binding, source));
    if (bot && isBotView(bot)) return { group, view: bot };
  }
  for (const group of groups) {
    const sub = group.window.views.find(view => isSubagentView(view) && sameSession(view.binding, source));
    if (!sub) continue;
    const bot = group.window.views.find(view => isBotView(view) && (view.id === sub.attachedTo || sameSession(view.binding, { ...source, nativeSessionId: sub.binding!.parentNativeSessionId! })));
    if (bot && isBotView(bot)) return { group, view: bot };
  }
  return undefined;
}

export function openSubagent(groups: readonly WindowGroup[], place: BotPlace | undefined, source: SourceSession, child: Child, newViewId: () => string = () => crypto.randomUUID()): OpenedSubagent {
  const hostId = source.hostId ?? 'local';
  const binding: WindowSessionBinding = { hostId, providerId: source.providerId, nativeSessionId: child.nativeSessionId, title: child.title, parentNativeSessionId: source.nativeSessionId };
  const shown: OpenedSubagent['place'] = { kind: 'session', session: { hostId, providerId: source.providerId, nativeSessionId: child.nativeSessionId, title: child.title,
    parentNativeSessionId: source.nativeSessionId, ...(source.agentId ? { parentAgentId: source.agentId } : {}) } };
  const owner = ownerOf(groups, place, source);
  if (!owner || subagentViewsOf(owner.group, owner.view).some(view => sameSession(view.binding, { hostId, providerId: source.providerId, nativeSessionId: child.nativeSessionId }))) return { place: shown };
  return { place: shown, save: { groupId: owner.group.window.id, operation: { type: 'view.create', view: { ...createWindowView(newViewId(), binding, 'attached'), attachedTo: owner.view.id } } } };
}

/**
 * Where a session chosen inside a Chats conversation (the way back to a parent, a link to another session) opens: the bot that shows
 * it when there is one, else the session itself, keeping its parent when it is a subagent.
 */
export function placeOf(groups: readonly WindowGroup[], session: SessionEntry): BotPlace {
  const hostId = session.hostId ?? 'local';
  if (session.parentNativeSessionId === undefined) {
    for (const group of groups) {
      const view = group.window.views.find(item => isBotView(item) && sameSession(item.binding, { ...session, hostId }));
      if (view) return { kind: 'bot', groupId: group.window.id, viewId: view.id };
    }
  }
  return { kind: 'session', session: { ...session, hostId } };
}
