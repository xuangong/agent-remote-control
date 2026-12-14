import { Type, type TLiteral, type TSchema, type TUnion } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';

/**
 * Reading a value a newer sender added to a closed set (protocol.md, "Enumerated values"). Every closed set of strings on the wire declares
 * a fallback, one of its own values (`withFallback`). Every reader of a wire frame, the page, the Relay and the Controller, takes any
 * non-empty string there, of any length, and reads a value the set does not name as the fallback, so a sender that adds a value never
 * fails a reader built before it and the frame is never refused for it. The enumerated-values contract test walks every wire frame and
 * fails on a closed set without a fallback.
 *
 * Reading what a newer sender added to an object. A page reads the Relay's session channel frames with their schema except that an object
 * may carry fields the schema does not name: such a field is accepted and dropped, so a Relay that adds an optional field never breaks a
 * page built before it. Every field the schema names keeps its rules (type, bounds, required), and so does every frame type: a new kind of
 * frame still waits for the channel to ask for it. The Relay and the Controller keep objects closed.
 */
const FALLBACK = 'fallback';
/** A closed set of literals whose reader takes a value it does not name as `fallback`, one of the set's own values. */
export function withFallback<T extends TSchema & { anyOf: { const: string }[] }>(union: T, fallback: T['anyOf'][number]['const']): T {
  if (!union.anyOf.some(item => item.const === fallback)) throw new Error(`The fallback ${fallback} is not a value of its set.`);
  return Object.assign(union, { [FALLBACK]: fallback });
}
/**
 * The value a reader reads an action it does not know as (protocol.md, "Enumerated values"): a set of things to do (`actionSet`) holds it as
 * its fallback, and the reader refuses it with an error and does nothing. Only a reader produces it; a sender never writes it.
 */
export const UNSUPPORTED = 'unsupported';
/** A closed set of actions or methods: a value the reader does not know reads as `UNSUPPORTED`, which it refuses, never as another action. */
export function actionSet<const V extends readonly [string, ...string[]]>(...values: V): TUnion<TLiteral<V[number] | typeof UNSUPPORTED>[]> {
  return withFallback(Type.Union([...values, UNSUPPORTED].map(value => Type.Literal(value))), UNSUPPORTED) as unknown as TUnion<TLiteral<V[number] | typeof UNSUPPORTED>[]>;
}
/** The longest value a reader compares with a set's values; a longer one is unknown whatever it says, and only its fallback is kept. */
export const ENUM_VALUE_MAX_LENGTH = 128;
const REFUSAL = Symbol('refusal');
/**
 * An object that grants something (an approval with its scope) and that a reader refuses when one of its values is unknown: it reads as
 * `refusal(read)`, a value of the same union, never as a narrower grant.
 */
export function refuseWhenUnknown<T extends TSchema>(variant: T, refusal: (read: Record<string, unknown>) => unknown): T {
  return Object.assign(variant, { [REFUSAL]: refusal });
}
export const refusalOf = (node: unknown): ((read: Record<string, unknown>) => unknown) | undefined => (node as { [REFUSAL]?: (read: Record<string, unknown>) => unknown })[REFUSAL];
/** The fallback a closed set of strings declares, if `node` is one that declares it. */
export function fallbackOf(node: unknown): string | undefined {
  return typeof node === 'object' && node !== null && typeof (node as Record<string, unknown>)[FALLBACK] === 'string' ? (node as Record<string, string>)[FALLBACK] : undefined;
}
/** Whether `node` is a closed set of strings: a union of two or more string literals. */
export function isClosedStringSet(node: unknown): node is TSchema & { anyOf: { const: string }[] } {
  const anyOf = typeof node === 'object' && node !== null ? (node as { anyOf?: unknown }).anyOf : undefined;
  return Array.isArray(anyOf) && anyOf.length > 1 && anyOf.every(item => typeof (item as { const?: unknown } | null)?.const === 'string');
}

/** What a reader tolerates beyond the schema: values a closed set does not name (always), and fields an object does not name (`fields`). */
export interface TolerantMode { fields: boolean }
const PAGE: TolerantMode = { fields: true };
const opened = { fields: new WeakMap<object, TSchema>(), enums: new WeakMap<object, TSchema>() };

/** The schema as a tolerant reader checks it: every set with a fallback takes any non-empty string, and with `fields` every closed object is opened. */
export function openSchema(schema: TSchema, mode: TolerantMode = PAGE): TSchema {
  const cache = mode.fields ? opened.fields : opened.enums;
  const known = cache.get(schema);
  if (known) return known;
  const copy = copyOpen(schema, mode) as TSchema;
  cache.set(schema, copy);
  return copy;
}
function copyOpen(node: unknown, mode: TolerantMode): unknown {
  if (Array.isArray(node)) return node.map(item => copyOpen(item, mode));
  if (typeof node !== 'object' || node === null) return node;
  if (fallbackOf(node) !== undefined) return Type.String({ minLength: 1 });
  const copy: Record<PropertyKey, unknown> = {};
  for (const key of Reflect.ownKeys(node)) {
    const value = (node as Record<PropertyKey, unknown>)[key];
    if (mode.fields && key === 'additionalProperties' && value === false) continue;
    copy[key] = copyOpen(value, mode);
  }
  return copy;
}

/** Whether `value` satisfies the schema once unknown values of closed sets, and with `fields` the fields it does not name, are set aside. */
export function checkTolerant(schema: TSchema, value: unknown, mode: TolerantMode = PAGE): boolean {
  try { return Value.Check(openSchema(schema, mode), value); } catch { return false; }
}

/**
 * The value as a tolerant reader reads it: every value a closed set does not name replaced by its fallback, and with `fields` every field
 * the schema does not name dropped, at every level; call it on a value `checkTolerant` accepted with the same mode.
 */
export function dropUnknown<T>(schema: TSchema, value: T, mode: TolerantMode = PAGE): T {
  return strip(schema, value, mode).value as T;
}

/** Reads `value` with the schema: as it is when it satisfies it, else tolerantly when what was read satisfies it, else not at all. */
export function readTolerant<T>(schema: TSchema, value: unknown, mode: TolerantMode): { ok: true; value: T } | { ok: false } {
  if (Value.Check(schema, value)) return { ok: true, value: value as T };
  if (!checkTolerant(schema, value, mode)) return { ok: false };
  const read = dropUnknown<T>(schema, value as T, mode);
  return Value.Check(schema, read) ? { ok: true, value: read } : { ok: false };
}

type Node = { anyOf?: TSchema[]; type?: string; properties?: Record<string, TSchema>; additionalProperties?: unknown; items?: TSchema | TSchema[]; uniqueItems?: boolean };
type Read = { value: unknown; changes: number; replaced: number };
/**
 * The value read through `schema`, how many unknown values and fields it set aside, and how many values it replaced by a fallback. A union
 * reads through the variant whose reading satisfies the union with fewest set aside. A value is unknown only when no variant of the
 * enclosing union names it for the same field (`siblings`): a value another variant names is a frame that is wrong, not one that is newer,
 * and it is kept, so the reading does not satisfy the schema. An object that declares a refusal (`refuseWhenUnknown`) and had a value
 * replaced reads as its refusal.
 */
function strip(schema: TSchema, value: unknown, mode: TolerantMode, siblings?: ReadonlySet<string>, fields?: ReadonlyMap<string, ReadonlySet<string>>): Read {
  const node = schema as Node;
  if (!needsReading(schema)) return { value, changes: 0, replaced: 0 };
  const fallback = fallbackOf(node);
  if (fallback !== undefined) {
    const known = typeof value !== 'string' || value.length <= ENUM_VALUE_MAX_LENGTH && (node.anyOf!.some(item => (item as { const?: unknown }).const === value) || !!siblings?.has(value));
    return known ? { value, changes: 0, replaced: 0 } : { value: fallback, changes: 1, replaced: 1 };
  }
  if (node.anyOf) {
    const named = namedByField(node.anyOf);
    let best: Read & { valid: boolean } | undefined;
    for (const variant of node.anyOf) {
      if (!checkTolerant(variant, value, mode)) continue;
      const read = { ...strip(variant, value, mode, undefined, named), valid: false };
      read.valid = Value.Check(schema, read.value);
      if (!best || read.valid && !best.valid || read.valid === best.valid && read.changes < best.changes) best = read;
      if (best.valid && best.changes === 0) break;
    }
    return best ?? { value, changes: 0, replaced: 0 };
  }
  if (node.type === 'object' && node.properties && typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const kept: Record<string, unknown> = {};
    let changes = 0, replaced = 0;
    for (const [key, field] of Object.entries(value as Record<string, unknown>)) {
      const known = node.properties[key];
      if (known) {
        const read = strip(known, field, mode, fields?.get(key));
        kept[key] = read.value;
        changes += read.changes;
        replaced += read.replaced;
      } else if (node.additionalProperties !== false) kept[key] = field;
      else changes += 1;
    }
    const refusal = refusalOf(node);
    return { value: refusal && replaced > 0 ? refusal(kept) : kept, changes, replaced };
  }
  if (node.type === 'array' && Array.isArray(value) && node.items && !Array.isArray(node.items)) {
    const reads = value.map(item => strip(node.items as TSchema, item, mode));
    const items = reads.map(read => read.value);
    // Two unknown values of a set of distinct values read as one fallback.
    const read = node.uniqueItems ? items.filter((item, index) => typeof item !== 'string' || items.indexOf(item) === index) : items;
    return { value: read, changes: reads.reduce((sum, each) => sum + each.changes, 0), replaced: reads.reduce((sum, each) => sum + each.replaced, 0) };
  }
  return { value, changes: 0, replaced: 0 };
}

const naming = new WeakMap<object, Map<string, Set<string>>>();
/** For each field of a union's object variants, every string a variant names there, as a value or in a set. */
function namedByField(variants: TSchema[]): Map<string, Set<string>> {
  const known = naming.get(variants);
  if (known) return known;
  const named = new Map<string, Set<string>>();
  for (const variant of variants) {
    for (const [key, field] of Object.entries((variant as Node).properties ?? {})) {
      const values = typeof (field as { const?: unknown }).const === 'string' ? [(field as unknown as { const: string }).const]
        : isClosedStringSet(field) ? field.anyOf.map(item => item.const) : [];
      for (const value of values) named.set(key, (named.get(key) ?? new Set()).add(value));
    }
  }
  naming.set(variants, named);
  return named;
}

const reading = new WeakMap<object, boolean>();
/** Whether a reader may change a value of this schema: it holds a set with a fallback or a closed object. A recursive schema is read as it is. */
function needsReading(schema: TSchema): boolean {
  const known = reading.get(schema);
  if (known !== undefined) return known;
  const result = holdsReadable(schema, new Set());
  reading.set(schema, result);
  return result;
}
function holdsReadable(node: unknown, seen: Set<unknown>): boolean {
  if (typeof node !== 'object' || node === null || seen.has(node)) return false;
  seen.add(node);
  if (fallbackOf(node) !== undefined || (node as Node).additionalProperties === false) return true;
  if ('$id' in node || '$ref' in node) return false;
  return Object.values(node).some(value => holdsReadable(value, seen));
}
