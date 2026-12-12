import { sameViewProps } from '../kernel/view-props.js';

export { useLatestCallbacks } from '../kernel/view-props.js';

/**
 * A conversation that is not shown keeps its last render while what decides its lifecycle (its target, attachment,
 * folding, liveness and blocking) stays the same; it still renders for its own session's events and contexts, and
 * renders with the latest props as soon as it is shown. Its functions and elements only shape what it would draw.
 */
export function hiddenConversationUnchanged(previous: { visible?: boolean }, next: { visible?: boolean }): boolean {
  if (previous.visible !== false || next.visible !== false) return false;
  return sameViewProps(previous, next, true);
}

/**
 * Whether a conversation can keep its last render: a hidden one as hiddenConversationUnchanged says; a shown one when its
 * props are the same as sameViewProps compares them. The Workbench rebuilds every conversation's props on each of its
 * renders, so a shown conversation then renders only for what changed for it.
 */
export function conversationUnchanged(previous: { visible?: boolean }, next: { visible?: boolean }): boolean {
  if (previous.visible === false && next.visible === false) return sameViewProps(previous, next, true);
  return previous.visible === next.visible && sameViewProps(previous, next);
}
