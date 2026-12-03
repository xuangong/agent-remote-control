import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import { promisify } from 'node:util';
import { AgentOperationRejectedError } from '@orchardworks/agent-provider-sdk';

/**
 * The Claude Code processes that write to a session without the Controller knowing: a terminal started with plain `claude --resume <id>` (or
 * `-r <id>`) leaves no ownership record, so only the process list shows it. The adapter declares this through its behaviour (`probe:
 * 'process_arguments'`); the Controller asks before it opens the session and, when the person agrees to take over, ends them.
 *
 * Contract.
 * - N1 A writer is a process of this user, whose program is Claude Code (`claude`, or a script of the `claude-code` package) and whose
 *   arguments are `--resume <id>`, `-r <id>` or `--resume=<id>` for exactly this session. Another user's process, another session, a program
 *   that only names the id, this Controller and every process it started are never writers.
 * - N2 The writers have one generation, a digest of their pids and start times: it names what the person was shown, and changes when any of
 *   them is another process.
 * - N3 Ending asks again, refuses with `native_owner_changed` when the generation differs, sends SIGTERM to each writer found, SIGKILL after
 *   the grace to those still running, and fails when one is still running after it. It signals only pids found as writers.
 *
 * Ports: the process list, signalling and liveness (`ProcessControl`); the default reads `ps`.
 */
export interface ProcessEntry { pid: number; ppid: number; uid: number; startedAt: string; args: readonly string[] }
export interface ProcessControl {
  list(): Promise<ProcessEntry[]>;
  signal(pid: number, signal: 'SIGTERM' | 'SIGKILL'): void;
  alive(pid: number): boolean;
}
export interface WriterSelf { uid: number; pid: number; /** Processes this adapter started itself. */ ownPids: ReadonlySet<number> }

const LINE = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\w{3} \w{3}\s+\d+ \d\d:\d\d:\d\d \d{4})\s+(.+?)\s*$/;
export function parseProcessLine(line: string): ProcessEntry | undefined {
  const match = LINE.exec(line);
  return match ? { pid: Number(match[1]), ppid: Number(match[2]), uid: Number(match[3]), startedAt: match[4]!, args: match[5]!.split(/\s+/) } : undefined;
}

const run = promisify(execFile);
/** The process list of a POSIX machine; empty where `ps` is unavailable, so nothing is detected rather than guessed. */
export function psProcessControl(): ProcessControl {
  return {
    async list() {
      if (process.platform === 'win32') return [];
      const { stdout } = await run('ps', ['-axo', 'pid=,ppid=,uid=,lstart=,command='], { maxBuffer: 16 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C' } });
      return stdout.split('\n').flatMap(line => { const entry = parseProcessLine(line); return entry ? [entry] : []; });
    },
    signal(pid, signal) { try { process.kill(pid, signal); } catch { /* Already gone. */ } },
    alive(pid) { try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; } },
  };
}

const isClaudeProgram = (args: readonly string[]) =>
  args.slice(0, 2).some(token => basename(token) === 'claude' || basename(token) === 'claude.exe' || /[\\/]@anthropic-ai[\\/]claude-code[\\/]/.test(token));
const resumesSession = (args: readonly string[], sessionId: string) =>
  args.some((token, index) => token === `--resume=${sessionId}` || ((token === '--resume' || token === '-r') && args[index + 1] === sessionId));

/** N1: the processes that write to the session. */
export function claudeWriters(sessionId: string, processes: readonly ProcessEntry[], self: WriterSelf): ProcessEntry[] {
  const parents = new Map(processes.map(entry => [entry.pid, entry.ppid]));
  const ours = (pid: number): boolean => {
    for (let at: number | undefined = pid, hops = 0; at !== undefined && at > 1 && hops < 64; at = parents.get(at), hops++) if (at === self.pid || self.ownPids.has(at)) return true;
    return false;
  };
  return processes.filter(entry => entry.uid === self.uid && isClaudeProgram(entry.args) && resumesSession(entry.args, sessionId) && !ours(entry.pid));
}

/** N2 */
export function writersGeneration(writers: readonly ProcessEntry[]): string {
  const digest = createHash('sha256').update(JSON.stringify(writers.map(({ pid, startedAt }) => [pid, startedAt]).sort())).digest('hex');
  return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-4${digest.slice(13, 16)}-8${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
}

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
async function allGone(control: ProcessControl, pids: readonly number[], withinMs: number, pollMs: number): Promise<boolean> {
  for (let waited = 0; ; waited += pollMs) {
    if (pids.every(pid => !control.alive(pid))) return true;
    if (waited >= withinMs) return false;
    await sleep(pollMs);
  }
}

/** N3 */
export async function endClaudeWriters(sessionId: string, generation: string, control: ProcessControl, self: WriterSelf, graceMs: number, pollMs = 50, killWaitMs = Math.max(graceMs, 1000)): Promise<void> {
  const writers = claudeWriters(sessionId, await control.list(), self);
  if (writers.length === 0) return;
  if (writersGeneration(writers) !== generation) throw new AgentOperationRejectedError('native_owner_changed', 'The processes holding this session changed. Check the session before taking over again.');
  const pids = writers.map(writer => writer.pid);
  for (const pid of pids) control.signal(pid, 'SIGTERM');
  if (await allGone(control, pids, graceMs, pollMs)) return;
  for (const pid of pids.filter(candidate => control.alive(candidate))) control.signal(pid, 'SIGKILL');
  if (!await allGone(control, pids, killWaitMs, pollMs)) throw new AgentOperationRejectedError('native_stop_unconfirmed', 'A terminal process holding this session is still running after it was killed.');
}
