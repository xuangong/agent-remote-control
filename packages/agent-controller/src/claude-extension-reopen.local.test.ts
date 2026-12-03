import { atomicWriteFile } from '@orchardworks/agent-platform';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { ClaudeAgentProvider } from '@orchardworks/agent-provider-claude';
import { nativeFixture, nativeReply, createClaudeCatalog } from '@orchardworks/agent-provider-claude/testing';
import { createClaudeSessionDirectory } from './claude-directory.js';
import { SessionCreationStore } from './session-creation-store.js';

const tool = (name: string) => ({ name, description: `Run ${name}.`, inputSchema: { type: 'object', properties: {}, additionalProperties: false }, execute: async () => 'ok' });
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

it('closes an idle Claude runtime and opens it again when an attach requests another contract', async () => {
  const f = await nativeFixture((_body, response) => nativeReply(response, [{ type: 'text', text: 'REPLY' }]));
  const provider = new ClaudeAgentProvider({ ...f.options, catalog: createClaudeCatalog(f.options.env, 15000) });
  const diagnostics: string[] = [];
  const directory = createClaudeSessionDirectory(provider, [], { root: join(f.home, 'owners'), onDiagnostic: event => diagnostics.push(JSON.stringify(event)) }, undefined,
    new SessionCreationStore(join(f.home, 'creations'), atomicWriteFile, atomicWriteFile, 'claude'));
  try {
    const id = await directory.create({ cwd: f.cwd, model: 'claude-sonnet-4-5-20250929', instructions: 'contract A', tools: [tool('one')] } as never);
    const first = await directory.open(id);
    let completed = 0;
    const pump = (async () => { for await (const item of first.observe()) if (item.type === 'observation' && item.event.type === 'turn_completed') completed++; })();
    await first.sendMessage('hello');
    await expect.poll(() => completed, { timeout: 20000 }).toBe(1);
    const pid = (first as any).processId as number;
    const began = Date.now();
    const second = await directory.open(id, { extensions: { instructions: 'contract B', tools: [tool('one'), tool('two')] } });

    expect(second).not.toBe(first);
    expect(alive(pid)).toBe(false);
    expect(Date.now() - began).toBeLessThan(10000);
    await pump.catch(() => undefined);
  } finally { await directory.close(); await f.close(); }
}, 120000);
