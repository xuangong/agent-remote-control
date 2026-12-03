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

/** Compare native extension contracts while allowing Host callbacks to be recreated. */
export function sessionExtensionIdentity(extensions: AgentSessionExtensions = {}): string {
  const contract = {
    instructions: extensions.instructions ?? null,
    systemPrompt: extensions.systemPrompt ?? null,
    tools: [...(extensions.tools ?? [])].map(({ name, description, inputSchema }) => ({ name, description, inputSchema }))
      .sort((left, right) => left.name.localeCompare(right.name)),
  };
  return createHash('sha256').update(JSON.stringify(canonical(contract))).digest('hex');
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
