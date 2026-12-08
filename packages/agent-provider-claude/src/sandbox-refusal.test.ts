import { expect, it } from 'vitest';
import { AgentRuntimeError } from '@orchardworks/agent-provider-sdk';
import { ClaudeAgentSession } from './session.js';
import { Channel } from './channel.js';

/**
 * A Claude Code start-up that writes `stderr` and then exits before it initializes. Like the Agent SDK, it starts the CLI through the
 * session's own spawn and never calls the `stderr` option for a process it did not spawn itself, so only the spawned process's output carries the words.
 */
function refusingQuery(stderr: string[]) {
  return ({ options }: { options: { spawnClaudeCodeProcess: (spawn: any) => any; cwd?: string } }) => {
    const events = new Channel<any>();
    const child = options.spawnClaudeCodeProcess({ command: process.execPath, args: ['-e', `process.stderr.write(${JSON.stringify(stderr.join(''))}); process.exit(1)`],
      cwd: options.cwd ?? process.cwd(), env: { ...process.env }, signal: new AbortController().signal });
    const exited = new Promise<void>(resolve => { child.once('close', () => resolve()); });
    return { [Symbol.asyncIterator]: () => events[Symbol.asyncIterator](),
      initializationResult: async () => { await exited; throw new Error('Claude Code process exited with code 1'); },
      close: () => events.close() } as any;
  };
}

const refusal = '  sandbox.failIfUnavailable is set — refusing to start without a working sandbox.\n';

it('fails an open whose required sandbox cannot start with the tools Claude Code reported missing and what to do', async () => {
  const diagnostics: string[] = [];
  const opening = ClaudeAgentSession.open({ sessionId: 'native' }, { restrictedNative: true, onDiagnostic: line => diagnostics.push(line),
    query: refusingQuery(['Sandbox dependencies are missing:\n  bubblewrap (bwrap) not installed\n', '  socat not installed\n', refusal]) });
  const error = await opening.catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(AgentRuntimeError);
  expect(error).toMatchObject({ code: 'native_sandbox_unavailable' });
  expect((error as Error).message).toMatch(/bubblewrap and socat are not installed/);
  expect((error as Error).message).toMatch(/YOLO/);
  expect((error as Error).message).not.toMatch(/Controller log/);
  // The words still reach the Controller's diagnostics.
  expect(diagnostics.join('')).toContain('refusing to start');
});

it('names only the tool Claude Code reported missing', async () => {
  const error = await ClaudeAgentSession.open({ sessionId: 'native' }, { restrictedNative: true,
    query: refusingQuery(['  socat not installed\n', refusal]) }).catch((caught: unknown) => caught);
  expect((error as Error).message).toMatch(/: socat is not installed\. Install socat /);
});

it('keeps the native failure of a start that did not refuse for its sandbox', async () => {
  const error = await ClaudeAgentSession.open({ sessionId: 'native' }, { query: refusingQuery(['some other start-up warning\n']) })
    .catch((caught: unknown) => caught);
  expect(error).not.toBeInstanceOf(AgentRuntimeError);
  expect((error as Error).message).toMatch(/exited with code 1/);
});
