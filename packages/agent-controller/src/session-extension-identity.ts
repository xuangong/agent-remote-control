import { createHash } from 'node:crypto';
import type { AgentSessionExtensions } from '@orchardworks/agent-provider-sdk';

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => [key, canonical(entry)]));
  }
  return value;
}

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex').slice(0, 16);

interface ExtensionParts { execution?: AgentSessionExtensions['execution']; instructions: string | null; systemPrompt: string | null; tools: Record<string, string> }

function extensionParts(extensions: AgentSessionExtensions = {}): ExtensionParts {
  return {
    ...(extensions.execution ? { execution: extensions.execution } : {}),
    instructions: extensions.instructions === undefined ? null : digest(extensions.instructions),
    systemPrompt: extensions.systemPrompt === undefined ? null : digest(extensions.systemPrompt),
    tools: Object.fromEntries((extensions.tools ?? []).map(({ name, description, inputSchema }) => [name, digest({ description, inputSchema })])),
  };
}

/**
 * Compare native extension contracts while allowing Host callbacks to be recreated. The identity holds a digest of each part of the contract,
 * never its text, so a change can be named by part (`describeExtensionChange`).
 */
export function sessionExtensionIdentity(extensions: AgentSessionExtensions = {}): string {
  return JSON.stringify(canonical(extensionParts(extensions)));
}

/** Which parts of the contract differ between the identity a runtime opened with and the one requested, by part and tool name; never content. */
export function describeExtensionChange(identity: string | undefined, requested: AgentSessionExtensions | undefined): string {
  let before: ExtensionParts;
  try { before = JSON.parse(identity ?? '') as ExtensionParts; } catch { return 'previous contract unknown'; }
  const after = extensionParts(requested);
  const parts: string[] = [];
  if (before.execution !== after.execution) parts.push('execution');
  if (before.instructions !== after.instructions) parts.push('instructions');
  if (before.systemPrompt !== after.systemPrompt) parts.push('systemPrompt');
  const added = Object.keys(after.tools).filter(name => !(name in before.tools));
  const removed = Object.keys(before.tools).filter(name => !(name in after.tools));
  const changed = Object.keys(after.tools).filter(name => name in before.tools && before.tools[name] !== after.tools[name]);
  if (added.length) parts.push(`tools added: ${added.join(',')}`);
  if (removed.length) parts.push(`tools removed: ${removed.join(',')}`);
  if (changed.length) parts.push(`tools changed: ${changed.join(',')}`);
  return parts.join('; ') || 'no part differs';
}

/** The same difference as `describeExtensionChange`, by name: instructions and system prompt as parts, tools by tool name; never content. */
export function extensionChangeByName(identity: string | undefined, requested: AgentSessionExtensions | undefined): { added: string[]; removed: string[]; changed: string[] } | undefined {
  let before: ExtensionParts;
  try { before = JSON.parse(identity ?? '') as ExtensionParts; } catch { return undefined; }
  const after = extensionParts(requested);
  return {
    added: Object.keys(after.tools).filter(name => !(name in before.tools)),
    removed: Object.keys(before.tools).filter(name => !(name in after.tools)),
    changed: [...(before.execution !== after.execution ? ['execution'] : []), ...(before.instructions !== after.instructions ? ['instructions'] : []), ...(before.systemPrompt !== after.systemPrompt ? ['systemPrompt'] : []),
      ...Object.keys(after.tools).filter(name => name in before.tools && before.tools[name] !== after.tools[name])],
  };
}

export type SessionExtensionVerdict = 'keep' | 'reopen' | 'defer';

/**
 * What to do with a runtime a directory still holds when an attach requests extensions. An attach that requests none, or the contract the
 * runtime already has, keeps it. A different contract closes an idle runtime so it opens again with the new one; a runtime in a turn
 * finishes it first (`defer`) and is reopened by the first attach after the turn.
 */
export function judgeSessionExtensions(identity: string | undefined, requested: AgentSessionExtensions | undefined, status: string): SessionExtensionVerdict {
  if (requested === undefined || identity === sessionExtensionIdentity(requested)) return 'keep';
  return status === 'idle' || status === 'failed' ? 'reopen' : 'defer';
}
