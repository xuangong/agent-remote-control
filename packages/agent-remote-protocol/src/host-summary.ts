import { Type, type Static } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';

/**
 * What a Controller keeps about its machine between page visits, as bots read it for scheduling: a low-rate sample ring of 15 minutes,
 * the Controller's own sessions, and the stability of its uplink.
 *
 * Contract: figures are aggregates of the machine and of this Controller's own sessions. No other program is ever named: there is no
 * process list, command line or user name in this shape. `trend` is absent until `HOST_SUMMARY_MIN_SAMPLES` samples exist.
 */
const object = { additionalProperties: false } as const;
const share = Type.Number({ minimum: 0, maximum: 1 });
const bytes = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const range = Type.Object({ min: share, avg: share, max: share }, object);
const drops = Type.Object({ total: Type.Integer({ minimum: 0, maximum: 100_000 }),
  byReason: Type.Array(Type.Object({ reason: Type.String({ minLength: 1, maxLength: 40 }), count: Type.Integer({ minimum: 1, maximum: 100_000 }) }, object), { maxItems: 8 }) }, object);

export const HOST_SUMMARY_SAMPLE_MS = 30_000;
export const HOST_SUMMARY_WINDOW_MS = 15 * 60_000;
export const HOST_SUMMARY_MIN_SAMPLES = 6;
/** The Controller sessions a summary lists, largest memory first; the totals count all of them. */
export const HOST_SUMMARY_SESSION_LIMIT = 16;

export const HostTrendDirection = Type.Union([Type.Literal('rising'), Type.Literal('steady'), Type.Literal('falling')]);
export type HostTrendDirection = Static<typeof HostTrendDirection>;

export const HostSummary = Type.Object({
  sampledAt: Type.Integer({ minimum: 0 }),
  /** The latest background sample. `cpu` is the share of all cores busy; `loadAverage` the 1, 5 and 15 minute averages where the system has them. */
  now: Type.Optional(Type.Object({
    cpu: Type.Optional(share), memory: Type.Optional(Type.Object({ used: bytes, total: bytes }, object)),
    swap: Type.Optional(Type.Object({ used: bytes, total: bytes }, object)),
    loadAverage: Type.Optional(Type.Array(Type.Number({ minimum: 0, maximum: 100_000 }), { minItems: 3, maxItems: 3 })),
  }, object)),
  /** Over the samples of the window: CPU share and memory used share, and which way the later half of the window moved against the earlier. */
  trend: Type.Optional(Type.Object({ samples: Type.Integer({ minimum: 1, maximum: 1000 }), spanMs: Type.Integer({ minimum: 0 }), cpu: Type.Optional(range), memory: Type.Optional(range), direction: HostTrendDirection }, object)),
  /** This Controller's sessions: how many run a process tree, the sum of their CPU (cores' worth) and memory, and the largest of them. */
  sessions: Type.Object({
    count: Type.Integer({ minimum: 0, maximum: 100_000 }), cpu: Type.Number({ minimum: 0, maximum: 100_000 }), memory: bytes,
    top: Type.Array(Type.Object({ providerId: Type.String({ minLength: 1, maxLength: 128 }), nativeSessionId: Type.String({ minLength: 1, maxLength: 256 }),
      title: Type.Optional(Type.String({ minLength: 1, maxLength: 120 })), cpu: Type.Number({ minimum: 0, maximum: 4096 }), memory: bytes }, object), { maxItems: HOST_SUMMARY_SESSION_LIMIT }),
  }, object),
  /** Uplink drops this Controller recorded, by short reason. Counts restart with the Controller. */
  stability: Type.Object({ drops1h: drops, drops24h: drops, lastDropAt: Type.Optional(Type.Integer({ minimum: 0 })) }, object),
}, object);
export type HostSummary = Static<typeof HostSummary>;

export const isHostSummary = (value: unknown): value is HostSummary => Value.Check(HostSummary, value);
