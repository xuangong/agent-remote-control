import { Type, type TSchema } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';

/**
 * Reading what a newer sender added. A page reads the Relay's session channel frames with their schema except that an object may carry
 * fields the schema does not name: such a field is accepted and dropped, so a Relay that adds an optional field never breaks a page
 * built before it. Every field the schema names keeps its rules (type, bounds, required), and so does every frame type: a new kind of
 * frame still waits for the channel to ask for it.
 *
 * Reading a value a newer sender added to a closed set. A union of literals that declares a fallback (`withFallback`) accepts any string
 * of at most 64 characters, and a value it does not name reads as the fallback, so a Relay that adds a state never fails a page built
 * before it: the page shows the state it falls back to.
 */
const FALLBACK = 'fallback';
/** A closed set of literals whose reader takes a value it does not name as `fallback`, one of the set's own values. */
export function withFallback<T extends TSchema & { anyOf: { const: string }[] }>(union: T, fallback: string): T {
  if (!union.anyOf.some(item => item.const === fallback)) throw new Error(`The fallback ${fallback} is not a value of its set.`);
  return Object.assign(union, { [FALLBACK]: fallback });
}
const fallbackOf = (node: unknown): string | undefined => typeof node === 'object' && node !== null && typeof (node as Record<string, unknown>)[FALLBACK] === 'string' ? (node as Record<string, string>)[FALLBACK] : undefined;
const lenient = new WeakMap<object, TSchema>();

/** The schema with every closed object opened: `additionalProperties: false` removed at each level, the rest kept as it is. */
export function openSchema(schema: TSchema): TSchema {
  const known = lenient.get(schema);
  if (known) return known;
  const copy = copyOpen(schema) as TSchema;
  lenient.set(schema, copy);
  return copy;
}
function copyOpen(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(copyOpen);
  if (typeof node !== 'object' || node === null) return node;
  // A set with a fallback takes any short string; `strip` reads one it does not name as the fallback.
  if (fallbackOf(node) !== undefined) return Type.String({ minLength: 1, maxLength: 64 });
  const copy: Record<PropertyKey, unknown> = {};
  for (const key of Reflect.ownKeys(node)) {
    const value = (node as Record<PropertyKey, unknown>)[key];
    if (key === 'additionalProperties' && value === false) continue;
    copy[key] = copyOpen(value);
  }
  return copy;
}

/** Whether `value` satisfies the schema once the fields it does not name are set aside. */
export function checkTolerant(schema: TSchema, value: unknown): boolean {
  return Value.Check(openSchema(schema), value);
}

/** The value with every field the schema does not name dropped, at every level; call it on a value `checkTolerant` accepted. */
export function dropUnknown<T>(schema: TSchema, value: T): T {
  return strip(schema, value) as T;
}
function strip(schema: TSchema, value: unknown): unknown {
  const node = schema as { anyOf?: TSchema[]; type?: string; properties?: Record<string, TSchema>; additionalProperties?: unknown; items?: TSchema | TSchema[] };
  const fallback = fallbackOf(node);
  if (fallback !== undefined && typeof value === 'string') return node.anyOf!.some(item => (item as { const?: unknown }).const === value) ? value : fallback;
  if (node.anyOf) {
    const variant = node.anyOf.find(item => checkTolerant(item, value));
    return variant ? strip(variant, value) : value;
  }
  if (node.type === 'object' && node.properties && typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const source = value as Record<string, unknown>, kept: Record<string, unknown> = {};
    for (const [key, field] of Object.entries(source)) {
      const known = node.properties[key];
      if (known) kept[key] = strip(known, field);
      else if (node.additionalProperties !== false) kept[key] = field;
    }
    return kept;
  }
  if (node.type === 'array' && Array.isArray(value) && node.items && !Array.isArray(node.items)) return value.map(item => strip(node.items as TSchema, item));
  return value;
}
