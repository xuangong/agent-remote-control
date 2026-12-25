// Compare live Linux writers with an independently timestamped archive. No mutation ports.
import { createHash, verify } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import { measureLinuxWriters } from './linux-writer-identity.mjs';
import { checkAnchors } from './owner-preflight.mjs';

const encode = value => Buffer.from(JSON.stringify(value));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const id = value => typeof value === 'string' && /^[A-Za-z0-9_-]{8,128}$/.test(value);
const positive = n => Number.isSafeInteger(n) && n > 0;
function check(ok) {
  if (!ok) throw Error('unavailable');
}

export async function shutdownPreflight(bytes, pin, ports, measure = measureLinuxWriters) {
  let failureReason = 'invalid-config';
  try {
    check(bytes.length <= 65536 && digest(bytes) === pin);
    const { request, anchors } = JSON.parse(bytes);
    const { domain, machine, host, installation, generation, pendingOperationId, attemptId, serviceUid, writers } = request;
    check(domain === 'arc-before-shutdown-v1' && [machine, host, installation].every(hash) &&
      positive(generation) && id(pendingOperationId) && id(attemptId) && positive(serviceUid) &&
      Array.isArray(writers.children) && Array.isArray(writers.groups) && !Object.hasOwn(writers, 'linux'));
    const { retained } = checkAnchors(anchors, ['retained']);
    failureReason = 'capture-unavailable';
    const linux = measure(writers, serviceUid);
    const capture = encode({ request, linux });
    const captureDigest = digest(capture);
    failureReason = 'inactive-attempt';
    const initial = structuredClone(await ports.snapshot());
    const { startedAt, expiresAt } = initial;
    check(same(initial.request, request) && initial.configDigest === pin && initial.exclusive === true &&
      initial.currentBoot === linux.boot && positive(startedAt) && positive(expiresAt) &&
      expiresAt > startedAt && expiresAt - startedAt <= 120000);
    const now = ports.now();
    check(positive(now) && startedAt <= now && now < expiresAt);
    failureReason = 'archive-unavailable';
    check(capture.equals(await ports.archived(captureDigest)));
    failureReason = 'unverified-retention-time';
    const { body, signature } = (await ports.reports()).retained;
    const { at } = body;
    const raw = Buffer.from(signature, 'base64');
    check(same(body, { domain: 'arc-shutdown-retained-v1', captureDigest, at }) &&
      positive(at) && startedAt <= at && at <= now && raw.length === 64 &&
      raw.toString('base64') === signature && verify(null, encode(body), retained, raw));
    const receipt = encode({ body, signature });
    const receiptDigest = digest(receipt);
    failureReason = 'receipt-not-archived';
    check(receipt.equals(await ports.archived(receiptDigest)));
    failureReason = 'observation-changed';
    check(same(linux, measure(writers, serviceUid)) && same(initial, await ports.snapshot()));
    const end = ports.now();
    check(positive(end) && end >= now && end < expiresAt);
    return { captureDigest, receiptDigest, failureReason: null };
  } catch {
    return { failureReason };
  }
}
