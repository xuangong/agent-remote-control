/**
 * When a Workbench view can keep its last render.
 *
 * The Workbench rebuilds every view's props on each of its renders. A view memoized with sameViewProps renders again only
 * when its props can change what it draws:
 * - plain data (arrays, plain objects) by value, to a bounded depth, as targets and bindings are rebuilt equal;
 * - other objects (replicas, transports, stores, clients) by identity;
 * - functions by identity: a render getter (one read while rendering) changes identity when what it gives can change
 *   (useKeyedCallback), and event handlers (onX) are made stable by useLatestCallbacks;
 * - React elements by their type, key and props.
 * With `ignoreRendering`, functions and elements do not count: for a view that is not shown they only shape what it
 * would draw (see hiddenConversationUnchanged).
 */
import { isValidElement, useRef, type ReactElement } from 'react';

function sameValue(a: unknown, b: unknown, depth: number, ignoreRendering: boolean): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a === 'function' && typeof b === 'function') return ignoreRendering;
  if (isValidElement(a) && isValidElement(b)) return ignoreRendering || sameElement(a, b, depth);
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || depth === 0) return false;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((item, index) => sameValue(item, b[index], depth - 1, ignoreRendering));
  if (Object.getPrototypeOf(a) !== Object.prototype || Object.getPrototypeOf(b) !== Object.prototype) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length
    && keys.every(key => Object.hasOwn(b, key) && sameValue((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key], depth - 1, ignoreRendering));
}

function sameElement(a: ReactElement, b: ReactElement, depth: number): boolean {
  return a.type === b.type && a.key === b.key && depth > 0 && sameValue(a.props, b.props, depth - 1, false);
}

export function sameViewProps(previous: object, next: object, ignoreRendering = false): boolean {
  const before = previous as Record<string, unknown>, after = next as Record<string, unknown>;
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const key of keys) if (!sameValue(before[key], after[key], 4, ignoreRendering)) return false;
  return true;
}

/** An event handler (onX): called when something happens, never while rendering, so the latest one is always right. */
const eventHandler = /^on[A-Z]/;

/**
 * The props with each event handler (onX) replaced by one that keeps its identity while the prop stays a function and
 * always calls the latest one. A handler rebuilt on every render then no longer renders its receiver again; one that
 * appears or goes away still does. Other functions (render getters) keep their identity, and a new one renders the receiver.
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
