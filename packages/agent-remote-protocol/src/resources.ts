import { FormatRegistry, type Static, Type } from '@sinclair/typebox';

import { SafeNonNegativeInteger, SafeTimelinePosition } from './cursor.js';
import { ProtocolVersionSchema } from './version.js';
import { withFallback } from './tolerant-read.js';

const NonEmptyString = Type.String({ minLength: 1 });
const NonNegativeInteger = Type.Integer({ minimum: 0 });
// A repeated four-character regex group over multi-megabyte images can overflow
// the JavaScript regexp stack. Check alphabet and length independently instead.
FormatRegistry.Set('base64', value => value.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(value));
const CanonicalBase64 = Type.String({
  minLength: 4,
  format: 'base64',
});
const Strict = <T extends Parameters<typeof Type.Object>[0]>(properties: T) => Type.Object(
  properties,
  { additionalProperties: false },
);

export const ImageDimensions = Strict({
  width: Type.Integer({ minimum: 1, maximum: 0xffffffff }),
  height: Type.Integer({ minimum: 1, maximum: 0xffffffff }),
});
export type ImageDimensions = Static<typeof ImageDimensions>;

export const ResourceStatus = withFallback(Type.Union([
  Type.Literal('pending'),
  Type.Literal('available'),
  Type.Literal('failed'),
  Type.Literal('unavailable'),
]), 'unavailable');
export type ResourceStatus = Static<typeof ResourceStatus>;

export const ResourceBinding = Strict({
  locator: NonEmptyString,
  resourceId: NonEmptyString,
  status: ResourceStatus,
});
export type ResourceBinding = Static<typeof ResourceBinding>;

export const ResourceRequest = Strict({
  protocolVersion: ProtocolVersionSchema,
  type: Type.Literal('resource_request'),
  payload: Strict({ requestId: NonEmptyString, agentId: NonEmptyString, resourceId: NonEmptyString }),
});
export type ResourceRequest = Static<typeof ResourceRequest>;

export const ResourceResolveRequest = Strict({
  protocolVersion: ProtocolVersionSchema,
  type: Type.Literal('resource_resolve_request'),
  payload: Strict({
    requestId: NonEmptyString,
    agentId: NonEmptyString,
    locator: NonEmptyString,
    sourceLocator: Type.Optional(NonEmptyString),
    /**
     * The Host owner allows the folder that holds the file for this conversation on this Host from now on, and the file is read again:
     * what the viewer's "Allow this folder" sends after an `outside_conversation` refusal. A folder too broad or never shared is refused.
     */
    allowFolder: Type.Optional(Type.Literal(true)),
  }),
});
export type ResourceResolveRequest = Static<typeof ResourceResolveRequest>;

/**
 * Why a resource is unavailable, where the reader acts on it: `outside_conversation`, a file on the Host outside every folder of the
 * conversation, which reading again does not change and the owner may allow (`ResourceResolveRequest.allowFolder`); `never_shared`, a
 * place the Host never serves (keys, credentials, settings), which nothing allows.
 */
export const ResourceUnavailableCode = withFallback(Type.Union([Type.Literal('outside_conversation'), Type.Literal('never_shared'), Type.Literal('missing'), Type.Literal('other')]), 'other');

export const ResourceState = Type.Union([
  Strict({ status: Type.Literal('pending'), retryAfterMs: Type.Integer({ minimum: 1 }) }),
  Strict({
    status: Type.Literal('available'),
    mediaType: NonEmptyString,
    byteLength: NonNegativeInteger,
    sha256: NonEmptyString,
    imageDimensions: Type.Optional(ImageDimensions),
  }),
  Strict({ status: Type.Literal('failed'), message: NonEmptyString, retryable: Type.Boolean() }),
  Strict({ status: Type.Literal('unavailable'), reason: NonEmptyString, code: Type.Optional(ResourceUnavailableCode) }),
]);
export type ResourceState = Static<typeof ResourceState>;

export const ResourceResponseState = Type.Union([
  Strict({ status: Type.Literal('pending'), retryAfterMs: Type.Integer({ minimum: 1 }) }),
  Strict({
    status: Type.Literal('available'),
    mediaType: NonEmptyString,
    byteLength: NonNegativeInteger,
    sha256: NonEmptyString,
    imageDimensions: Type.Optional(ImageDimensions),
    contentBase64: CanonicalBase64,
  }),
  Strict({ status: Type.Literal('failed'), message: NonEmptyString, retryable: Type.Boolean() }),
  Strict({ status: Type.Literal('unavailable'), reason: NonEmptyString, code: Type.Optional(ResourceUnavailableCode) }),
]);
export type ResourceResponseState = Static<typeof ResourceResponseState>;

export const ResourceResponse = Strict({
  protocolVersion: ProtocolVersionSchema,
  type: Type.Literal('resource_response'),
  payload: Strict({
    requestId: NonEmptyString,
    agentId: NonEmptyString,
    resourceId: NonEmptyString,
    state: ResourceResponseState,
  }),
});
export type ResourceResponse = Static<typeof ResourceResponse>;

export const ResourceResolveResponse = Strict({
  protocolVersion: ProtocolVersionSchema,
  type: Type.Literal('resource_resolve_response'),
  payload: Strict({
    requestId: NonEmptyString,
    agentId: NonEmptyString,
    binding: ResourceBinding,
    state: Type.Optional(ResourceState),
  }),
});
export type ResourceResolveResponse = Static<typeof ResourceResolveResponse>;

/** The most bytes one ranged read of a Host file carries. */
export const RESOURCE_RANGE_MAX_BYTES = 4 * 1024 * 1024;
/** The largest audio or video file the Host serves by ranged reads. */
export const RESOURCE_RANGE_MAX_FILE_BYTES = 512 * 1024 * 1024;

/**
 * Reads part of an audio or video file on the Host, named as a message names it, so a player streams it without the whole file
 * crossing in one message. The Host authorizes the locator as it does `resource_resolve_request`.
 */
export const ResourceRangeRequest = Strict({
  protocolVersion: ProtocolVersionSchema,
  type: Type.Literal('resource_range_request'),
  payload: Strict({
    requestId: NonEmptyString,
    agentId: NonEmptyString,
    locator: NonEmptyString,
    sourceLocator: Type.Optional(NonEmptyString),
    offset: Type.Integer({ minimum: 0, maximum: RESOURCE_RANGE_MAX_FILE_BYTES }),
    length: Type.Integer({ minimum: 1, maximum: RESOURCE_RANGE_MAX_BYTES }),
  }),
});
export type ResourceRangeRequest = Static<typeof ResourceRangeRequest>;

export const ResourceRangeState = Type.Union([
  Strict({
    status: Type.Literal('available'),
    mediaType: NonEmptyString,
    /** The whole file's size. */
    byteLength: Type.Integer({ minimum: 1, maximum: RESOURCE_RANGE_MAX_FILE_BYTES }),
    /** Changes when the file does, so parts of two versions are never joined. */
    version: NonEmptyString,
    offset: NonNegativeInteger,
    /** The bytes from `offset`, fewer than asked at the end of the file; empty past it. */
    contentBase64: Type.String({ format: 'base64' }),
  }),
  Strict({
    status: Type.Literal('unavailable'),
    reason: NonEmptyString,
    /** Why, where a reader acts on it: a file over the size limit, one that is not audio or video, or one outside the conversation's folders. */
    code: Type.Optional(withFallback(Type.Union([Type.Literal('too_large'), Type.Literal('not_media'), Type.Literal('outside_conversation'), Type.Literal('never_shared'), Type.Literal('missing')]), 'not_media')),
  }),
]);
export type ResourceRangeState = Static<typeof ResourceRangeState>;

export const ResourceRangeResponse = Strict({
  protocolVersion: ProtocolVersionSchema,
  type: Type.Literal('resource_range_response'),
  payload: Strict({ requestId: NonEmptyString, agentId: NonEmptyString, state: ResourceRangeState }),
});
export type ResourceRangeResponse = Static<typeof ResourceRangeResponse>;

export const ResourceUpdate = Strict({
  protocolVersion: ProtocolVersionSchema,
  type: Type.Literal('resource_update'),
  payload: Strict({
    agentId: NonEmptyString,
    resourceId: NonEmptyString,
    state: ResourceState,
  }),
});
export type ResourceUpdate = Static<typeof ResourceUpdate>;

export const TimelineResourceBindingReplacement = Strict({
  protocolVersion: ProtocolVersionSchema,
  type: Type.Literal('timeline_resource_binding_replaced'),
  payload: Strict({
    agentId: NonEmptyString,
    epoch: NonEmptyString,
    seq: SafeTimelinePosition,
    previous: ResourceBinding,
    replacement: ResourceBinding,
  }),
});
export type TimelineResourceBindingReplacement = Static<typeof TimelineResourceBindingReplacement>;
