/**
 * What a worktree sub-session may do without asking the person (owner, 2026-12-07): read, edit and write files of its own worktree,
 * search in it, and run one plain command of a build, test, git or file-reading tool there. Anything else asks the person:
 * a path outside the worktree, a command chained, piped, redirected or substituted, a tool not on the list, and the subcommands that
 * reach beyond the worktree (git push, remote, config; package publishing and downloads).
 */
import { basename, resolve, sep } from 'node:path';
import type { AgentInteractionRequest } from '@orchardworks/agent-remote-protocol';

type ToolApproval = Extract<AgentInteractionRequest, { kind: 'tool_approval' }>;

const inside = (root: string, path: string) => { const base = resolve(root), target = resolve(path); return target === base || target.startsWith(base.endsWith(sep) ? base : base + sep); };
/** Characters that chain, pipe, redirect, substitute or escape: a command with any of them asks. */
const UNSAFE = /[;&|`$<>(){}\\!\n\r]/;
const PACKAGE_MANAGERS = new Set(['pnpm', 'npm', 'yarn']);
const TOOLS = new Set(['git', ...PACKAGE_MANAGERS, 'vitest', 'tsc', 'playwright', 'ls', 'cat', 'head', 'tail', 'wc', 'grep', 'rg', 'pwd', 'diff']);
const GIT_OPTIONS_REFUSED = new Set(['-c', '-C', '--git-dir', '--work-tree', '--exec-path', '--namespace']);
const GIT_REFUSED = new Set(['push', 'remote', 'config', 'credential', 'send-email', 'daemon', 'submodule']);
const PACKAGE_REFUSED = new Set(['publish', 'unpublish', 'login', 'logout', 'adduser', 'token', 'owner', 'dist-tag', 'deprecate', 'config', 'set', 'dlx', 'x', 'access', 'team', 'org', 'profile']);

/** The words of a command, with quotes removed; undefined when a quote is left open. */
function words(command: string): string[] | undefined {
  const result: string[] = [];
  let word = '', quote: string | undefined, started = false;
  for (const char of command) {
    if (quote) { if (char === quote) quote = undefined; else word += char; continue; }
    if (char === '"' || char === '\'') { quote = char; started = true; continue; }
    if (/\s/.test(char)) { if (started) result.push(word); word = ''; started = false; continue; }
    word += char; started = true;
  }
  if (quote) return undefined;
  if (started) result.push(word);
  return result;
}

/** Whether an argument names a path outside the worktree: absolute, from the home folder, or climbing out with `..`. */
function leaves(argument: string, worktree: string, cwd: string): boolean {
  const value = argument.slice(argument.indexOf('=') + 1);
  if (value.startsWith('~')) return true;
  if (!value.startsWith('/') && !value.split('/').includes('..')) return false;
  return !inside(worktree, resolve(cwd, value));
}

function commandAllowed(command: string, worktree: string, cwd: string): boolean {
  if (UNSAFE.test(command)) return false;
  let parts = words(command.trim());
  if (!parts?.length) return false;
  // node is a launcher of a listed tool only: node /path/to/pnpm test.
  if (basename(parts[0]!) === 'node' && parts[1] && TOOLS.has(basename(parts[1]))) parts = parts.slice(1);
  const tool = basename(parts[0]!), args = parts.slice(1);
  if (!TOOLS.has(tool) || args.some(argument => leaves(argument, worktree, cwd))) return false;
  if (tool === 'git') {
    const index = args.findIndex(argument => !argument.startsWith('-')), globals = index < 0 ? args : args.slice(0, index);
    if (globals.some(argument => GIT_OPTIONS_REFUSED.has(argument.split('=')[0]!))) return false;
    return index < 0 || !GIT_REFUSED.has(args[index]!);
  }
  if (PACKAGE_MANAGERS.has(tool)) return !args.some(argument => PACKAGE_REFUSED.has(argument));
  return true;
}

/** Whether a tool approval of a worktree sub-session is answered allow once without asking: `cwd` is the session's working directory. */
export function worktreeAllows(request: ToolApproval, worktree: string, cwd: string): boolean {
  if (!request.allowedDecisions.includes('allow') || !request.allowScopes.includes('once')) return false;
  const { detail } = request;
  switch (detail.type) {
    case 'read': case 'edit': case 'write': return inside(worktree, resolve(cwd, detail.filePath));
    case 'search': return inside(worktree, cwd);
    case 'shell': { const where = detail.cwd ? resolve(cwd, detail.cwd) : cwd; return inside(worktree, where) && commandAllowed(detail.command, worktree, where); }
    default: return false;
  }
}
