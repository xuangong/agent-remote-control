import { isValidElement, useRef, type ReactElement } from 'react';

/**
 * Whether two prop values decide the same thing for a conversation: plain data compared by value (to a bounded depth, as
 * targets and bindings are rebuilt on every render), other objects (replicas, transports, stores) by identity. For a
 * conversation that is not shown, functions and React elements only shape what it would draw, so they do not count;
 * for a shown one, functions count by identity (event handlers are kept stable by useLatestCallbacks) and elements by
 * their type and props.
 */
function sameValue(a: unknown, b: unknown, depth: number, shown: boolean): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a === 'function' && typeof b === 'function') return !shown;
  if (isValidElement(a) && isValidElement(b)) return !shown || sameElement(a, b, depth);
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || depth === 0) return false;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((item, index) => sameValue(item, b[index], depth - 1, shown));
  if (Object.getPrototypeOf(a) !== Object.prototype || Object.getPrototypeOf(b) !== Object.prototype) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && sameValue((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key], depth - 1, shown));
}

function sameElement(a: ReactElement, b: ReactElement, depth: number): boolean {
  return a.type === b.type && a.key === b.key && depth > 0 && sameValue(a.props, b.props, depth - 1, true);
}

function sameProps(previous: object, next: object, shown: boolean): boolean {
  const before = previous as Record<string, unknown>, after = next as Record<string, unknown>;
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const key of keys) if (!sameValue(before[key], after[key], 4, shown)) return false;
  return true;
}

/**
 * A conversation that is not shown keeps its last render while what decides its lifecycle (its target, attachment,
 * folding, liveness and blocking) stays the same; it still renders for its own session's events and contexts, and
 * renders with the latest props as soon as it is shown.
 */
export function hiddenConversationUnchanged(previous: { visible?: boolean }, next: { visible?: boolean }): boolean {
  if (previous.visible !== false || next.visible !== false) return false;
  return sameProps(previous, next, false);
}

/**
 * Whether a conversation can keep its last render: a hidden one as hiddenConversationUnchanged says; a shown one when its
 * data, its callbacks (made stable by useLatestCallbacks) and its elements are the same. The Workbench rebuilds every
 * conversation's props on each of its renders, so a shown conversation then renders only for what changed for it.
 */
export function conversationUnchanged(previous: { visible?: boolean }, next: { visible?: boolean }): boolean {
  if (previous.visible === false && next.visible === false) return sameProps(previous, next, false);
  return previous.visible === next.visible && sameProps(previous, next, true);
}

/** An event handler (onX): called when something happens, never while rendering, so the latest one is always right. */
const eventHandler = /^on[A-Z]/;

/**
 * The props with each event handler (onX) replaced by one that keeps its identity while the prop stays a function and
 * always calls the latest one. A handler rebuilt on every render then no longer renders its receiver again; one that
 * appears or goes away still does. Other functions (render getters such as sessionPresentation) are read while
 * rendering, so they keep their identity and a new one renders the receiver.
 */
export function useLatestCallbacks<T extends object>(props: T): T {
  const latest = useRef(props); latest.current = props;
  const callbacks = useRef(new Map<string, (...values: unknown[]) => unknown>());
  const stable = {} as Record<string, unknown>;
  for (const [key, value] of Object.entries(props)) {
    if (typeof value !== 'function' || !eventHandler.test(key)) { callbacks.current.delete(key); stable[key] = value; continue; }
    let callback = callbacks.current.get(key);
    if (!callback) {
      callback = (...values: unknown[]) => (latest.current as Record<string, (...values: unknown[]) => unknown>)[key]?.(...values);
      callbacks.current.set(key, callback);
    }
    stable[key] = callback;
  }
  return stable as T;
}
