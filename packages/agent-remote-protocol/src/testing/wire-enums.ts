import type { TSchema } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';
import { decodeClientMessage, decodeServerMessage, decodeSessionChannelClientMessage, decodeSessionChannelServerMessage, type WireDecodeResult } from '../codec.js';
import { ClientMessage, ServerMessage } from '../messages.js';
import { decodeRemoteHostUplinkMessage, RemoteHostUplinkMessage } from '../remote-host-uplink.js';
import { SessionChannelClientMessage, SessionChannelServerMessage } from '../session-channel.js';
import { fallbackOf, isClosedStringSet, refusalOf } from '../tolerant-read.js';
import { decodeUplinkMessage, UplinkMessage } from '../uplink.js';

/**
 * Every wire frame a page, the Relay or a Controller reads, with the decoder its reader uses (protocol.md, "Enumerated values"):
 * pages read the session channel and the agent stream, the Relay reads pages' messages and Controllers' uplink, a Controller reads the
 * Relay's uplink and the agent stream's client messages.
 */
export const WIRE_READERS: readonly { name: string; schema: TSchema; decode: (json: string) => WireDecodeResult<unknown> }[] = [
  { name: 'SessionChannelServerMessage', schema: SessionChannelServerMessage, decode: decodeSessionChannelServerMessage },
  { name: 'ServerMessage', schema: ServerMessage, decode: decodeServerMessage },
  { name: 'SessionChannelClientMessage', schema: SessionChannelClientMessage, decode: decodeSessionChannelClientMessage },
  { name: 'ClientMessage', schema: ClientMessage, decode: decodeClientMessage },
  { name: 'RemoteHostUplinkMessage', schema: RemoteHostUplinkMessage, decode: decodeRemoteHostUplinkMessage },
  { name: 'UplinkMessage', schema: UplinkMessage, decode: decodeUplinkMessage },
];

/** A closed set of strings found in a wire frame: its values, the fallback it declares, and the schema path of its first place there. */
export interface WireEnum {
  set: TSchema; values: string[]; fallback: string | undefined; path: string[];
  /** The refusal of the object around the set (`refuseWhenUnknown`): an unknown value there makes that object read as it. */
  refusal?: (read: Record<string, unknown>) => unknown;
}

/** Every closed set of strings a frame's schema holds, each once, at the first place a walk meets it. */
export function wireEnums(schema: TSchema): WireEnum[] {
  const found = new Map<object, WireEnum>();
  const walk = (node: unknown, path: string[], stack: Set<unknown>, refusal: WireEnum['refusal']) => {
    if (typeof node !== 'object' || node === null || stack.has(node)) return;
    if (isClosedStringSet(node)) {
      if (!found.has(node)) found.set(node, { set: node, values: node.anyOf.map(item => item.const), fallback: fallbackOf(node), path, ...(refusal ? { refusal } : {}) });
      return;
    }
    stack.add(node);
    const around = refusalOf(node) ?? refusal;
    for (const [key, value] of Object.entries(node)) walk(value, [...path, key], stack, around);
    stack.delete(node);
  };
  walk(schema, [], new Set(), undefined);
  return [...found.values()];
}

/** The value that marks the place of the set in a sample frame. */
export const ENUM_MARK = '\u0000enum-under-test\u0000';
const STRING_CANDIDATES = ['a', 'c_0123456789abcdef', '/v1/sessions', '00000000-0000-4000-8000-000000000000', 'https://example.com/a', '/remote/catalog', 'a'.repeat(64), '0'.repeat(64), 'aa:bb', '1.8.0', 'a@example.com', '2026-01-01T00:00:00.000Z', 'image/png', 'input-image:00000000-0000-4000-8000-000000000000'];

/**
 * A frame that satisfies `schema` with `ENUM_MARK` at `path` (a schema path from `wireEnums`), built from each node's least value; `overrides`
 * gives the value of a schema node the walk cannot build (fields that must agree with each other), and the mark is set inside it when the
 * path leads there. Undefined when no such frame could be built.
 */
export function sampleAt(schema: TSchema, path: readonly string[], overrides: ReadonlyMap<object, unknown> = new Map()): unknown {
  const sample = (node: Record<string, unknown>, rest: readonly string[] | undefined): unknown => {
    if (rest?.length === 0 && isClosedStringSet(node)) return ENUM_MARK;
    if (overrides.has(node)) return markAt(structuredClone(overrides.get(node)), rest);
    if ('const' in node) return node.const;
    const anyOf = node.anyOf as Record<string, unknown>[] | undefined;
    if (anyOf) {
      if (rest?.[0] === 'anyOf') return sample(anyOf[Number(rest[1])]!, rest.slice(2));
      for (const variant of anyOf) {
        const value = sample(variant, undefined);
        if (value !== undefined && Value.Check(variant as TSchema, value)) return value;
      }
      return undefined;
    }
    switch (node.type) {
      case 'object': {
        const properties = (node.properties ?? {}) as Record<string, Record<string, unknown>>;
        const keys = new Set([...(node.required as string[] | undefined ?? []), ...(rest?.[0] === 'properties' ? [rest[1]!] : [])]);
        const value: Record<string, unknown> = {};
        for (const key of keys) {
          const field = sample(properties[key]!, rest?.[0] === 'properties' && rest[1] === key ? rest.slice(2) : undefined);
          if (field === undefined) return undefined;
          value[key] = field;
        }
        return value;
      }
      case 'array': {
        const items = node.items as Record<string, unknown>;
        const first = sample(items, rest?.[0] === 'items' ? rest.slice(1) : undefined);
        if (first === undefined) return undefined;
        const minItems = Math.max((node.minItems as number | undefined) ?? 0, rest?.[0] === 'items' ? 1 : 0);
        return minItems === 0 ? [] : [first, ...Array.from({ length: minItems - 1 }, () => sample(items, undefined))];
      }
      case 'string': {
        const length = (node.minLength as number | undefined) ?? 0;
        return [...STRING_CANDIDATES, 'a'.repeat(Math.max(1, length))].find(candidate => Value.Check(node as TSchema, candidate));
      }
      case 'integer': case 'number': return (node.minimum as number | undefined) ?? ((node.exclusiveMinimum as number | undefined) ?? -1) + 1;
      case 'boolean': return false;
      case 'null': return null;
      default: return node.patternProperties ? {} : null;
    }
  };
  return sample(schema as unknown as Record<string, unknown>, path);
}

/** The frame with the mark replaced by `value`, as the JSON a sender writes. */
export const frameWith = (frame: unknown, value: string): string => JSON.stringify(frame).replace(JSON.stringify(ENUM_MARK), JSON.stringify(value));

/** The value at the place of the mark in `read`, a frame decoded from `frameWith(frame, ...)`. */
export function valueAtMark(frame: unknown, read: unknown): unknown {
  const find = (node: unknown, place: unknown): { found: boolean; value?: unknown } => {
    if (node === ENUM_MARK) return { found: true, value: place };
    if (typeof node !== 'object' || node === null) return { found: false };
    for (const [key, child] of Object.entries(node)) {
      const inside = find(child, typeof place === 'object' && place !== null ? (place as Record<string, unknown>)[key] : undefined);
      if (inside.found) return inside;
    }
    return { found: false };
  };
  return find(frame, read).value;
}

/** `value` with the mark at `path`, a schema path inside it; the places on the way must be there. */
function markAt(value: unknown, path: readonly string[] | undefined): unknown {
  if (path === undefined) return value;
  if (path.length === 0) return ENUM_MARK;
  let parent = value as Record<string, unknown>, key: string | undefined, index = 0;
  while (index < path.length) {
    const step = path[index]!;
    if (step === 'anyOf') { index += 2; continue; }
    const child = key === undefined ? parent : parent[key] as Record<string, unknown>;
    if (step === 'properties') { parent = child; key = path[index + 1]; index += 2; }
    else if (step === 'items') { parent = child; key = '0'; index += 1; }
    else return undefined;
  }
  if (key === undefined || !(key in parent)) return undefined;
  parent[key] = ENUM_MARK;
  return value;
}

/** The object around the place of the mark in `read`. */
export function objectAtMark(frame: unknown, read: unknown): unknown {
  const find = (node: unknown, place: unknown): { found: boolean; value?: unknown } => {
    if (typeof node !== 'object' || node === null) return { found: false };
    if (Object.values(node).includes(ENUM_MARK) && !Array.isArray(node)) return { found: true, value: place };
    for (const [key, child] of Object.entries(node)) {
      const inside = find(child, typeof place === 'object' && place !== null ? (place as Record<string, unknown>)[key] : undefined);
      if (inside.found) return inside;
    }
    return { found: false };
  };
  return find(frame, read).value;
}
