/**
 * Recognizes Claude Code refusing to start because a required sandbox cannot run, from what it writes to standard error, and
 * names the sandbox tools it reported missing. Claude Code exits at start-up when `sandbox.failIfUnavailable` is set and its
 * sandbox (bubblewrap and socat on Linux) is unavailable; the words are those of the Claude Code that Agent SDK 0.3.247 bundles.
 */
import { AgentRuntimeError } from '@orchardworks/agent-provider-sdk';

/** The sandbox tools Claude Code needs on Linux, by the name a package manager installs them under. */
const SANDBOX_TOOLS = [
  { name: 'bubblewrap', pattern: /\bbubblewrap\b|\bbwrap\b/i },
  { name: 'socat', pattern: /\bsocat\b/i },
] as const;

const REFUSAL = /refusing to start without a working sandbox|sandbox\.failIfUnavailable=false/i;
/** Claude Code reports a few lines before the refusal; a long session's diagnostics are not kept. */
const KEPT_CHARACTERS = 8_000;

export class ClaudeSandboxRefusal {
  private text = '';
  note(chunk: string): void {
    this.text = (this.text + chunk).slice(-KEPT_CHARACTERS);
  }
  /** The runtime error for a refused start, naming the tools Claude Code reported; undefined when it did not refuse for its sandbox. */
  error(): AgentRuntimeError | undefined {
    if (!REFUSAL.test(this.text)) return undefined;
    return claudeSandboxUnavailable(SANDBOX_TOOLS.filter(tool => tool.pattern.test(this.text)).map(tool => tool.name));
  }
}

export function claudeSandboxUnavailable(missing: readonly string[]): AgentRuntimeError {
  const tools = missing.length ? missing.join(' and ') : 'its sandbox tools (bubblewrap and socat)';
  return new AgentRuntimeError('native_sandbox_unavailable', `This computer requires a sandbox for this session's permission mode, `
    + `and Claude Code cannot start one: ${tools} ${missing.length === 1 ? 'is' : 'are'} not installed. Install ${missing.length ? missing.join(' and ') : 'bubblewrap and socat'} `
    + `on that computer, or allow this session's folder to run in YOLO mode, which needs no sandbox; then reopen the session.`);
}
