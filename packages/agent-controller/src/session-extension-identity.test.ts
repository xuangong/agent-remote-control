import { describe, expect, it } from 'vitest';
import { judgeSessionExtensions, sessionExtensionIdentity } from './session-extension-identity.js';

const tool = { name: 'remember', description: 'Keep a fact.', inputSchema: { type: 'object' }, execute: async () => ({}) };

describe('judging an open runtime against the extensions an attach requests', () => {
  const open = sessionExtensionIdentity({ instructions: 'core', tools: [tool] });
  it('keeps a runtime when nothing is requested or the contract is the same', () => {
    expect(judgeSessionExtensions(open, undefined, 'idle')).toBe('keep');
    expect(judgeSessionExtensions(open, { instructions: 'core', tools: [{ ...tool, execute: async () => ({ other: true }) }] }, 'running')).toBe('keep');
  });
  it('reopens an idle runtime whose contract differs', () => {
    expect(judgeSessionExtensions(open, { instructions: 'new core', tools: [tool] }, 'idle')).toBe('reopen');
    expect(judgeSessionExtensions(open, { instructions: 'core' }, 'idle')).toBe('reopen');
  });
  it.each(['running', 'waiting', 'starting'] as const)('lets a %s runtime finish its turn first', status => {
    expect(judgeSessionExtensions(open, { instructions: 'new core', tools: [tool] }, status)).toBe('defer');
  });
});
