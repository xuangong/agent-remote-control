import { result, type Frame, type InvariantResult, type PageReport, type Transcript, type Violation } from './types.js';
import { markers, payloadOf, received, sent } from './wire.js';

/** M1's first screen: the product target for the first rows of a revisit from the device store. */
export const FIRST_SCREEN_BUDGET_MS = 300;

/** The middle value, the mean of the two middle ones for an even count; undefined for none. */
export function median(values: readonly number[]): number | undefined {
  if (!values.length) return undefined;
  const sorted = [...values].sort((a, b) => a - b), middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle]! : Math.round((sorted[middle - 1]! + sorted[middle]!) / 2);
}

/**
 * M1: a revisit paints its first rows from the device store within the limit of the document's arrival (the document's own trip takes
 * as long as the network does), whatever the network does. Several revisits are one measurement, their median: one sample moves by
 * tens of milliseconds from run to run on the same build. Every revisit must still paint from the store, and an open that shows no
 * rows at all within its deadline fails too.
 */
export function firstPaintFromDeviceStore(page: PageReport, limitMs = FIRST_SCREEN_BUDGET_MS): InvariantResult {
  const stored = page.paints.filter(paint => paint.fromDeviceStore);
  const middle = median(stored.map(paint => paint.ms));
  const violations: Violation[] = middle === undefined || middle <= limitMs ? [] : [stored.length === 1
    ? { message: `${stored[0]!.label}: first rows from the device store took ${middle} ms after the document arrived, over ${limitMs} ms`, detail: stored[0] }
    : { message: `first rows from the device store took a median of ${middle} ms after the document arrived over ${stored.length} revisits (${stored.map(paint => paint.ms).join(', ')} ms), over ${limitMs} ms`, detail: stored }];
  const timedOut = page.paints.filter(paint => paint.timedOut);
  for (const paint of timedOut) violations.push({ message: `${paint.label}: no rows within ${paint.ms} ms`, detail: paint });
  const slowRevisits = page.paints.filter(paint => !paint.fromDeviceStore && !paint.timedOut && /revisit/.test(paint.label));
  for (const paint of slowRevisits) violations.push({ message: `${paint.label}: the first rows came ${paint.ms} ms after the document, after the Relay's first page, not from the device store`, detail: paint });
  return result('first-paint-from-device-store', stored.length + slowRevisits.length + timedOut.length, violations);
}

/**
 * M1: every message the person sent leaves the page and is settled exactly once, by an acknowledgement or an error carrying its
 * request id. The person's messages are the `turn-sent` markers; one left the page as a `send_message` (a retry keeps its operation
 * id). A message that never left the page is a violation whenever the run ends: a send waits for its session and is delivered once
 * the session is ready (target T4), so a page that held it, or never took it, cannot pass by sending nothing. With `final`, a send
 * that never settled is a violation too; without it the run is still in flight.
 */
export function messagesSettleOnce(transcript: Transcript, { final = true }: { final?: boolean } = {}): InvariantResult {
  // A request id is the page's own counter, so two pages (two sockets) may use the same one: a request is its socket and its id.
  const requestOf = (frame: Frame) => `${frame.connection}:${String(payloadOf(frame.message).requestId)}`;
  const settles = new Map<string, number>();
  for (const frame of received(transcript)) {
    if (typeof payloadOf(frame.message).requestId !== 'string') continue;
    if (frame.message.type === 'command_acknowledged' || frame.message.type === 'protocol_error') settles.set(requestOf(frame), (settles.get(requestOf(frame)) ?? 0) + 1);
  }
  const violations: Violation[] = [];
  const startedByOperation = new Map<string, string[]>();
  const sends = sent(transcript, 'send_message');
  for (const frame of sends) {
    const { requestId, operationId } = payloadOf(frame.message);
    const count = settles.get(requestOf(frame)) ?? 0;
    if (count > 1) violations.push({ message: `send ${requestId} was settled ${count} times`, at: frame.t });
    if (count === 0 && final) violations.push({ message: `send ${requestId} never settled`, at: frame.t });
    if (typeof operationId === 'string') startedByOperation.set(operationId, [...(startedByOperation.get(operationId) ?? []), requestOf(frame)]);
  }
  // A retry reuses the operation id with a new request id; the Controller may accept the operation only once.
  for (const [operationId, requests] of startedByOperation) {
    const accepted = received(transcript, 'command_acknowledged')
      .filter(frame => requests.includes(requestOf(frame)) && payloadOf(frame.message).inputAcceptance?.disposition === 'started');
    if (accepted.length > 1) violations.push({ message: `operation ${operationId} started ${accepted.length} times`, at: accepted[1]!.t });
  }
  const typed = markers(transcript, 'turn-sent');
  const left = new Set(sends.map(frame => { const { operationId, requestId } = payloadOf(frame.message); return typeof operationId === 'string' ? operationId : requestId; })).size;
  if (left < typed.length) violations.push({ message: `${typed.length - left} of ${typed.length} messages the person sent never left the page`, at: typed[left]?.t });
  return result('message-settles-once', Math.max(sends.length, typed.length), violations);
}

/** M1: no item key appears twice in one timeline page, or twice in the keys the page rendered at one moment. */
export function noDuplicateItemKey(transcript: Transcript, page: PageReport): InvariantResult {
  const violations: Violation[] = [];
  let checked = 0;
  for (const frame of received(transcript, 'timeline_page')) {
    const keys: string[] = (payloadOf(frame.message).entries ?? []).map((entry: { itemKey?: string }) => entry.itemKey).filter(Boolean);
    checked += keys.length;
    const duplicate = keys.find((key, at) => keys.indexOf(key) !== at);
    if (duplicate) violations.push({ message: `timeline page repeats item key ${duplicate}`, at: frame.t });
  }
  page.rowKeys.forEach((keys, snapshot) => {
    checked += keys.length;
    const duplicate = keys.find((key, at) => keys.indexOf(key) !== at);
    if (duplicate) violations.push({ message: `the page rendered item key ${duplicate} twice (snapshot ${snapshot})` });
  });
  return result('no-duplicate-item-key', checked, violations);
}
