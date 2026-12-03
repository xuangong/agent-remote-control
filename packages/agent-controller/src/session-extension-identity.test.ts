import { describe, expect, it } from 'vitest';
import { describeExtensionChange, judgeSessionExtensions, sessionExtensionIdentity } from './session-extension-identity.js';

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

describe('naming what changed in a contract', () => {
  const other = { ...tool, name: 'board' };
  const open = sessionExtensionIdentity({ instructions: 'secret core text', tools: [tool] });
  it('names the parts and the tools that differ, and never the content', () => {
    const text = describeExtensionChange(open, { instructions: 'other secret text', tools: [other, { ...tool, description: 'Another description.' }] });
    expect(text).toBe('instructions; tools added: board; tools changed: remember');
    expect(describeExtensionChange(open, { instructions: 'secret core text' })).toBe('tools removed: remember');
    expect(text + open).not.toMatch(/secret|description/);
  });
  it('says so when the previous contract is unknown or nothing differs', () => {
    expect(describeExtensionChange(undefined, {})).toBe('previous contract unknown');
    expect(describeExtensionChange(open, { instructions: 'secret core text', tools: [tool] })).toBe('no part differs');
  });
});
