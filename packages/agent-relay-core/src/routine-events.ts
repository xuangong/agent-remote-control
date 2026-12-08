/**
 * The event sources of a routine (coordination gaps design 6), as pure rules: the signing secret sealed by its address, the signatures of a signed
 * call and of a GitHub delivery, a GitHub delivery reduced to the few fields a run is given, and the filters that decide, without a model, whether
 * an event starts a run at all.
 */
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { HOOK_SIGNATURE_WINDOW_MS, type RoutineSchedule } from '@orchardworks/agent-remote-protocol';

type EventSchedule = Extract<RoutineSchedule, { kind: 'event' }>;
/** A GitHub delivery as a run is given it. */
export type GithubEvent =
  | { event: 'push'; repository: string; branch: string; before: string; after: string; pusher?: string }
  | { event: 'workflow_run'; repository: string; workflow: string; branch: string; sha: string; conclusion: string; url: string };

const keyOf = (urlSecret: string) => createHash('sha256').update('arc-hook-signing-v1\0' + urlSecret).digest();
/** The signing secret, sealed with a key that only the address's own secret gives: the Relay reads it only on a call to that address. */
export function sealSigning(urlSecret: string, signing: string): string {
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', keyOf(urlSecret), iv);
  const sealed = Buffer.concat([cipher.update(signing, 'utf8'), cipher.final()]);
  return [iv, sealed, cipher.getAuthTag()].map(part => part.toString('base64url')).join('.');
}
export function openSigning(urlSecret: string, sealed: string): string | undefined {
  const [iv, body, tag] = sealed.split('.').map(part => Buffer.from(part, 'base64url'));
  if (!iv || !body || !tag) return undefined;
  try {
    const decipher = createDecipheriv('aes-256-gcm', keyOf(urlSecret), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
  } catch { return undefined; }
}
export const newSigning = () => randomBytes(32).toString('base64url');

const same = (given: string | undefined, expected: string) => {
  if (!given) return false;
  const a = Buffer.from(given), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
};
const signature = (key: string, text: string) => 'sha256=' + createHmac('sha256', key).update(text).digest('hex');
/** GitHub's X-Hub-Signature-256: an HMAC of the body with the routine's signing secret. */
export function verifyGithub(signing: string, body: string, header: string | undefined): boolean { return same(header, signature(signing, body)); }
/** A signed call: X-Arc-Signature over `<X-Arc-Timestamp>.<body>`, the timestamp in seconds within five minutes of now. */
export function verifySigned(signing: string, body: string, timestamp: string | undefined, header: string | undefined, now: number): boolean {
  if (!timestamp || !/^\d{1,12}$/.test(timestamp) || Math.abs(now - Number(timestamp) * 1000) > HOOK_SIGNATURE_WINDOW_MS) return false;
  return same(header, signature(signing, `${timestamp}.${body}`));
}

const text = (value: unknown, limit = 200) => typeof value === 'string' && value ? value.slice(0, limit) : undefined;
const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' ? value as Record<string, unknown> : {};
/** A push to a branch or a finished workflow run, with only the fields a run needs; any other delivery is none. */
export function githubEvent(event: string | undefined, body: string): GithubEvent | undefined {
  let value: Record<string, unknown>;
  try { value = record(JSON.parse(body)); } catch { return undefined; }
  const repository = text(record(value.repository).full_name);
  if (!repository) return undefined;
  if (event === 'push') {
    const ref = text(value.ref, 300), branch = ref?.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : undefined;
    const before = text(value.before, 64), after = text(value.after, 64), pusher = text(record(value.pusher).name, 100);
    return branch && before && after ? { event: 'push', repository, branch, before, after, ...(pusher ? { pusher } : {}) } : undefined;
  }
  if (event === 'workflow_run' && value.action === 'completed') {
    const run = record(value.workflow_run);
    const workflow = text(run.name), branch = text(run.head_branch), sha = text(run.head_sha, 64), conclusion = text(run.conclusion, 40), url = text(run.html_url, 500);
    return workflow && branch && sha && conclusion && url ? { event: 'workflow_run', repository, workflow, branch, sha, conclusion, url } : undefined;
  }
  return undefined;
}

const escape = (value: string) => value.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
/** A branch named, or matched by a glob: `*` within one path segment, `**` across them. */
export function branchMatches(patterns: readonly string[], branch: string): boolean {
  return patterns.some(pattern => new RegExp(`^${pattern.split('**').map(part => part.split('*').map(escape).join('[^/]*')).join('.*')}$`).test(branch));
}
const FAILED = ['failure', 'cancelled', 'timed_out'];
/** Whether the event starts a run of the routine: one of its events, on its branches, of its workflows, ending as it asks. */
export function eventMatches(schedule: EventSchedule, event: GithubEvent): boolean {
  if (!(schedule.on ?? ['push', 'workflow_run']).includes(event.event)) return false;
  if (schedule.branches && !branchMatches(schedule.branches, event.branch)) return false;
  if (event.event === 'workflow_run') {
    if (schedule.workflows && !schedule.workflows.includes(event.workflow)) return false;
    if (!(schedule.conclusions ?? FAILED).includes(event.conclusion as never)) return false;
  }
  return true;
}
