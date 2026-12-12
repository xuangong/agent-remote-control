/**
 * Derived plain data that keeps its identity while its contents are equal.
 *
 * The Workbench derives lists and records (the stack path, the open windows, the session entries) on every render.
 * A derived value that is rebuilt equal still changes identity, which renders everything that depends on it, and
 * changes the identity of every callback keyed on it (useKeyedCallback). useStableValue(value) returns the value of
 * the previous render while the two are equal by sameData, and the new value otherwise.
 *
 * sameData compares arrays, plain objects, Maps and Sets by their contents; anything else (class instances such as
 * replicas, stores and clients, functions) by identity. A mutable runtime read through a stable value is followed by
 * its own revision, not by this comparison.
 */
import { useRef } from 'react';

export function sameData(a: unknown, b: unknown, depth = 8): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || depth === 0) return false;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((item, index) => sameData(item, b[index], depth - 1));
  if (a instanceof Map) return b instanceof Map && a.size === b.size && [...a].every(([key, value]) => b.has(key) && sameData(value, b.get(key), depth - 1));
  if (a instanceof Set) return b instanceof Set && a.size === b.size && [...a].every(value => b.has(value));
  if (Object.getPrototypeOf(a) !== Object.prototype || Object.getPrototypeOf(b) !== Object.prototype) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length
    && keys.every(key => Object.hasOwn(b, key) && sameData((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key], depth - 1));
}

export function useStableValue<T>(value: T): T {
  const kept = useRef(value);
  if (!sameData(kept.current, value)) kept.current = value;
  return kept.current;
}
