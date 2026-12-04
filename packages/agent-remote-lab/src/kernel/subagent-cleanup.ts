import { createWindowView, hasBotAppearance, isBotView, isSubagentView, windowSessionIdentity, type WindowGroup, type WindowGroupOperation, type WindowSessionBinding } from '@orchardworks/agent-remote-protocol';

/**
 * Subagents an earlier build saved as bots: a view that shows a child session, sits in a group of Chats without being attached
 * to a bot, and is no bot (the Relay marks it a child). The person reviews the list and confirms; each one is turned back into
 * a subagent attached to its parent bot, or removed when it has no parent bot left.
 *
 * Contract
 * - `straySubagents` is pure and lists only views of groups that show in Chats. A subagent view attached to a view of its group
 *   is where it belongs and is not listed. The parent is the bot whose session the stray's parent session is, found by following
 *   a chain of subagents up to a bot, in any group.
 * - `cleanupOperations` returns the group operations that carry out one entry: an adoption creates the attached view in the
 *   parent's group and closes the stray in its own; a removal closes it. Operations of one group come as one batch.
 */
export interface StraySubagent {
  groupId: string; viewId: string; title: string; binding: WindowSessionBinding;
  /** The bot the subagent belongs to, when one is still in the account's groups. */
  parent?: { groupId: string; viewId: string; name: string };
}

export function straySubagents(groups: readonly WindowGroup[], nameOf: (groupId: string, viewId: string) => string): StraySubagent[] {
  const bots = new Map<string, { groupId: string; viewId: string }>(), children = new Map<string, WindowSessionBinding>();
  for (const group of groups) for (const view of group.window.views) {
    if (isBotView(view)) { if (!bots.has(windowSessionIdentity(view.binding))) bots.set(windowSessionIdentity(view.binding), { groupId: group.window.id, viewId: view.id }); }
    else if (isSubagentView(view)) children.set(windowSessionIdentity(view.binding), view.binding);
  }
  const rootOf = (binding: WindowSessionBinding): { groupId: string; viewId: string } | undefined => {
    const seen = new Set<string>();
    for (let current: WindowSessionBinding | undefined = binding; current?.parentNativeSessionId !== undefined; ) {
      const parent = windowSessionIdentity({ hostId: current.hostId, providerId: current.providerId, nativeSessionId: current.parentNativeSessionId });
      if (seen.has(parent)) return undefined; seen.add(parent);
      const bot = bots.get(parent); if (bot) return bot;
      current = children.get(parent);
    }
    return undefined;
  };
  return groups.filter(group => group.bots && hasBotAppearance(group)).flatMap(group => group.window.views.filter(isSubagentView).filter(view => !view.attachedTo).map((view): StraySubagent => {
    const root = rootOf(view.binding);
    return { groupId: group.window.id, viewId: view.id, title: view.binding.title, binding: view.binding,
      ...(root ? { parent: { ...root, name: nameOf(root.groupId, root.viewId) } } : {}) };
  }));
}

export function cleanupOperations(items: readonly StraySubagent[], newViewId: () => string = () => crypto.randomUUID()): Array<{ groupId: string; operation: WindowGroupOperation }> {
  const byGroup = new Map<string, WindowGroupOperation[]>();
  const add = (groupId: string, operation: WindowGroupOperation) => byGroup.set(groupId, [...byGroup.get(groupId) ?? [], operation]);
  for (const item of items) {
    // The copy is created first, so a refused creation leaves the stray where it was.
    if (item.parent) add(item.parent.groupId, { type: 'view.create', view: { ...createWindowView(newViewId(), item.binding, 'attached'), attachedTo: item.parent.viewId } });
    add(item.groupId, { type: 'view.close', viewId: item.viewId });
  }
  return [...byGroup].map(([groupId, operations]) => ({ groupId, operation: operations.length === 1 ? operations[0]! : { type: 'batch' as const, operations: operations as Extract<WindowGroupOperation, { type: 'batch' }>['operations'] } }));
}
