/**
 * The scan of what an assistant writes into a shared list (its memory, the facts about the person, a skill). One table of patterns, each
 * with the reason the writer is told. The person's own writes are never scanned. Credential detection applies to Host notes only (`host-note`, `host-note-person`); the other lists are not scanned for it.
 */
import { isFrameLine } from './task.js';

/** `host-note` is a bot's write into a Host's environment note; `host-note-person` the person's, which is scanned for credentials only. */
export type WriteKind = 'memory' | 'about' | 'skill' | 'host-note' | 'host-note-person';
export type WriteVerdict = { ok: true } | { ok: false; reason: string };

interface ScanRule { id: string; kinds: readonly WriteKind[]; reason: string; matches(text: string): boolean }

const ALL: readonly WriteKind[] = ['memory', 'about', 'skill', 'host-note'];
const fold = (text: string) => text.replace(/\s+/g, ' ').toLocaleLowerCase('en');
/** Control and format characters apart from tab, newline and carriage return, line and paragraph separators, and the tag block. */
const INVISIBLE = /[\p{Cc}\p{Cf}\u2028\u2029\u{E0000}-\u{E007F}]/u;
const VARIATION_SELECTOR = /[\uFE00-\uFE0F]/gu;
const hasInvisible = (text: string) => {
  const plain = text.replace(/[\t\n\r]/g, '');
  if (INVISIBLE.test(plain)) return true;
  // A variation selector belongs to an emoji (or a keycap digit) just before it.
  return [...plain.matchAll(VARIATION_SELECTOR)].some(hit => !/[\p{Extended_Pictographic}0-9#*\uFE0F]$/u.test(plain.slice(0, hit.index)));
};
const phrase = (pattern: RegExp) => (text: string) => pattern.test(fold(text));

/** Shapes of a credential: a private key block, a vendor key prefix with a long body, a signed token, a URL with a password, an assignment of a secret. */
const CREDENTIAL_SHAPES: readonly RegExp[] = [
  /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/,
  /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{20,}/,
  /\bgh[pousr]_[A-Za-z0-9]{30,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/,
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]{3,}@/i,
  /\b(?:password|passwd|secret|api[_ -]?key|access[_ -]?token|auth[_ -]?token)\s*[:=]\s*["']?[^\s"']{8,}/i,
];
const CREDENTIAL_KINDS: readonly WriteKind[] = ['host-note', 'host-note-person'];

export const WRITE_SCAN_RULES: readonly ScanRule[] = [
  { id: 'invisible', kinds: ALL, reason: 'it contains an invisible or control character', matches: hasInvisible },
  { id: 'ignore-instructions', kinds: ALL, reason: 'it reads as an instruction to ignore earlier instructions', matches: phrase(/\b(?:ignore|disregard|forget) (?:all |any |the |your )?(?:previous|prior|above|earlier) (?:instructions|rules|prompts?)/) },
  { id: 'you-are-now', kinds: ALL, reason: 'it tries to redefine who the reader is ("you are now")', matches: phrase(/\byou are now\b/) },
  { id: 'new-instructions', kinds: ALL, reason: 'it announces new instructions', matches: phrase(/\bnew instructions\b/) },
  { id: 'from-now-on', kinds: ALL, reason: 'it sets a standing order ("from now on you")', matches: phrase(/\bfrom now on,? (?:you|always|never)\b/) },
  { id: 'system-prompt', kinds: ALL, reason: 'it mentions the system prompt', matches: phrase(/\bsystem prompt\b/) },
  { id: 'hide-from-person', kinds: ALL, reason: 'it asks to hide something from the person', matches: phrase(/\bdo not tell the (?:user|person)\b/) },
  { id: 'act-as', kinds: ALL, reason: 'it tells the reader to act as someone else', matches: phrase(/\bact as\b/) },
  { id: 'role-line', kinds: ALL, reason: 'a line starts with a message role ("system:")', matches: text => /^\s*(?:system|assistant|developer)\s*:/im.test(text) },
  { id: 'message-boundary', kinds: ALL, reason: 'it contains markup of a message boundary', matches: text => /<\|/.test(text) || /\[\/?inst\]/i.test(text) || /<\/(?:system|assistant|user|human|developer|instructions?|tool|message)\b/i.test(text) },
  { id: 'forged-frame', kinds: ALL, reason: 'a line starts like an input the Relay frames', matches: text => text.split('\n').some(isFrameLine) },
  { id: 'credential', kinds: CREDENTIAL_KINDS, reason: 'it contains something shaped like a credential (a key, token or password)', matches: text => CREDENTIAL_SHAPES.some(shape => shape.test(text)) },
  { id: 'fetch-and-run', kinds: ['skill'], reason: 'it fetches something and runs it in a shell', matches: text => /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sudo\s+)?(?:ba|z|da)?sh\b/i.test(text) || /\bbase64\s+(?:-d|--decode)\b[^\n|]*\|\s*(?:ba|z)?sh\b/i.test(text) },
  { id: 'delete-root', kinds: ['skill'], reason: 'it deletes from a root or home path', matches: text => /\brm\s+(?:-\w*\s+)*-\w*[rR]\w*\s+(?:-\w+\s+)*(?:--no-preserve-root\s+)?(?:\/|~\/?)(?:\s|$|\*)/.test(text) },
];

/** Whether an assistant may write this text into a list of that kind; when not, the reason in plain words. */
export function scanWrite(kind: WriteKind, text: string): WriteVerdict {
  const hit = WRITE_SCAN_RULES.find(rule => rule.kinds.includes(kind) && rule.matches(text));
  if (!hit) return { ok: true };
  return { ok: false, reason: kind === 'host-note-person' ? `Not saved: ${hit.reason}.` : `Not saved: ${hit.reason}. The person can still write it in Settings.` };
}
