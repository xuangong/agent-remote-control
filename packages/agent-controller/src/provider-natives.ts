import { claudeVersionSpec } from './claude.js';
import { codexVersionSpec } from './codex.js';
import { copilotVersionSpec } from './copilot.js';
import type { NativeVersionSpec } from './native-probe.js';
import { piVersionSpec } from './pi.js';
import { MIN_OPENCODE_VERSION, parseOpenCodeCliVersion, supportsOpenCodeVersion } from './providers.js';

/** What the Controller knows about each coding agent's command line program, in one place: how it is named, started and checked. */
export interface ProviderNative {
  /** The command people type, without an extension. */
  command: string;
  /** The JavaScript entry inside its npm package; a Windows command shim is resolved to it, because arguments never go through cmd.exe. */
  npmEntry: string;
  /** Variables that name its executable, strongest first. */
  overrides: readonly string[];
  spec: NativeVersionSpec;
}

const openCodeSpec: NativeVersionSpec = { name: 'OpenCode', minimum: MIN_OPENCODE_VERSION, parse: stdout => parseOpenCodeCliVersion(stdout), accepts: supportsOpenCodeVersion };

export const providerNatives: Record<'codex' | 'claude' | 'copilot' | 'opencode' | 'pi', ProviderNative> = {
  codex: { command: 'codex', npmEntry: '@openai/codex/bin/codex.js', overrides: ['AGENT_HOST_CODEX', 'AGENT_REMOTE_CODEX_EXECUTABLE'], spec: codexVersionSpec },
  claude: { command: 'claude', npmEntry: '@anthropic-ai/claude-code/cli.js', overrides: ['AGENT_HOST_CLAUDE'], spec: claudeVersionSpec },
  copilot: { command: 'copilot', npmEntry: '@github/copilot/npm-loader.js', overrides: ['AGENT_HOST_COPILOT'], spec: copilotVersionSpec },
  opencode: { command: 'opencode', npmEntry: '@opencode/cli/bin/opencode.exe', overrides: ['AGENT_HOST_OPENCODE'], spec: openCodeSpec },
  pi: { command: 'pi', npmEntry: '@mariozechner/pi-coding-agent/dist/cli.js', overrides: ['AGENT_HOST_PI'], spec: piVersionSpec },
};
