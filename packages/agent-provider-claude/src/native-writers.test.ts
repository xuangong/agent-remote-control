import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { claudeWriters, endClaudeWriters, parseProcessLine, psProcessControl, writersGeneration, type ProcessControl, type ProcessEntry } from './native-writers.js';

const SESSION = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const SELF = { uid: 501, pid: 100, ownPids: new Set<number>() };
const proc = (pid: number, args: string, extra: Partial<ProcessEntry> = {}): ProcessEntry => ({ pid, ppid: 1, uid: 501, startedAt: 'Thu Dec  3 19:20:11 2026', args: args.split(' '), ...extra });

describe('which processes write to a Claude Code session', () => {
  it.each([
    ['--resume <id>', `claude --resume ${SESSION}`],
    ['-r <id>', `/opt/homebrew/bin/claude -r ${SESSION}`],
    ['--resume=<id>', `claude --resume=${SESSION}`],
    ['the CLI script run by node', `node /Users/me/.npm/@anthropic-ai/claude-code/cli.js --model opus --resume ${SESSION}`],
  ])('finds a terminal process started with %s', (_name, command) => {
    expect(claudeWriters(SESSION, [proc(200, command)], SELF).map(writer => writer.pid)).toEqual([200]);
  });
  it('never takes another session, another user, a program that merely names the id, or this Controller and what it started', () => {
    const table: ProcessEntry[] = [
      proc(201, `claude --resume ${OTHER}`),
      proc(202, `claude --resume ${SESSION}`, { uid: 0 }),
      proc(203, `tail -f /logs/${SESSION}.jsonl`),
      proc(204, `vim --resume ${SESSION}`),
      proc(205, `claude --resume ${SESSION}`, { pid: 100 }),
      proc(206, `claude --resume ${SESSION}`, { ppid: 100 }),
      proc(207, `claude --resume ${SESSION}`, { ppid: 206 }),
      proc(208, `claude --resume ${SESSION}`, { pid: 300 }),
      proc(209, 'claude --continue'),
      proc(210, `claude --session-id ${SESSION}`),
    ];
    expect(claudeWriters(SESSION, table, { ...SELF, ownPids: new Set([300]) })).toEqual([]);
  });
  it('names the same writers with the same generation, and another generation once a writer is another process', () => {
    const first = writersGeneration(claudeWriters(SESSION, [proc(200, `claude --resume ${SESSION}`)], SELF));
    expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(writersGeneration(claudeWriters(SESSION, [proc(200, `claude --resume ${SESSION}`)], SELF))).toBe(first);
    expect(writersGeneration(claudeWriters(SESSION, [proc(200, `claude --resume ${SESSION}`, { startedAt: 'Thu Dec  3 21:00:00 2026' })], SELF))).not.toBe(first);
    expect(writersGeneration(claudeWriters(SESSION, [proc(200, `claude --resume ${SESSION}`), proc(201, `claude -r ${SESSION}`)], SELF))).not.toBe(first);
  });
  it('reads a line of the process list', () => {
    expect(parseProcessLine(`  4242     1   501 Thu Dec  3 19:20:11 2026 /opt/homebrew/bin/claude --resume ${SESSION}`))
      .toEqual({ pid: 4242, ppid: 1, uid: 501, startedAt: 'Thu Dec  3 19:20:11 2026', args: ['/opt/homebrew/bin/claude', '--resume', SESSION] });
    expect(parseProcessLine('garbage')).toBeUndefined();
  });
});

describe('ending the writers of a session the person agreed to take over', () => {
  function world(options: { ignoresTerm?: boolean; immortal?: boolean } = {}) {
    const alive = new Set([200, 201]); const signals: Array<[number, string]> = [];
    const table = [proc(200, `claude --resume ${SESSION}`), proc(201, `claude -r ${SESSION}`), proc(300, `claude --resume ${OTHER}`)];
    alive.add(300);
    const control: ProcessControl = {
      list: async () => table.filter(entry => alive.has(entry.pid)),
      signal: (pid, signal) => { signals.push([pid, signal]); if (options.immortal) return; if (signal === 'SIGKILL' || !options.ignoresTerm) alive.delete(pid); },
      alive: pid => alive.has(pid),
    };
    return { control, signals, alive };
  }
  it('ends them with SIGTERM when they stop, SIGKILL after the grace when they do not, and fails when one survives', async () => {
    const polite = world(); const generation = writersGeneration(claudeWriters(SESSION, await polite.control.list(), SELF));
    await endClaudeWriters(SESSION, generation, polite.control, SELF, 50, 5, 50);
    expect(polite.signals).toEqual([[200, 'SIGTERM'], [201, 'SIGTERM']]); expect(polite.alive.has(300)).toBe(true);

    const stubborn = world({ ignoresTerm: true });
    await endClaudeWriters(SESSION, generation, stubborn.control, SELF, 30, 5, 50);
    expect(stubborn.signals.filter(([, signal]) => signal === 'SIGKILL').map(([pid]) => pid)).toEqual([200, 201]);

    const immortal = world({ immortal: true });
    await expect(endClaudeWriters(SESSION, generation, immortal.control, SELF, 30, 5, 30)).rejects.toThrow(/still running/i);
  });
  it('refuses, and signals nothing, when the writers are not those the person was shown', async () => {
    const w = world();
    await expect(endClaudeWriters(SESSION, 'a-generation-of-other-processes', w.control, SELF, 30, 5)).rejects.toMatchObject({ code: 'native_owner_changed' });
    expect(w.signals).toEqual([]);
  });
});

describe('over the real process list', () => {
  const cleanup: number[] = []; let dir: string | undefined;
  afterEach(async () => { for (const pid of cleanup.splice(0)) { try { process.kill(pid, 'SIGKILL'); } catch { /* Gone. */ } } if (dir) await rm(dir, { recursive: true, force: true }); dir = undefined; });
  it('finds a process started like a plain claude --resume, and ends it', async () => {
    dir = await mkdtemp(join(tmpdir(), 'arc-writers-'));
    const executable = join(dir, 'claude');
    await writeFile(executable, '#!/usr/bin/env node\nprocess.on("SIGTERM",()=>process.exit(0));setInterval(()=>{},1000);console.log("ready");\n');
    await chmod(executable, 0o755);
    const sessionId = crypto.randomUUID();
    // Started from a shell that exits, as a terminal's process is: it is no child of this process.
    const launcher = spawn('sh', ['-c', `"${executable}" --resume ${sessionId} >/dev/null 2>&1 & echo $!`], { stdio: ['ignore', 'pipe', 'ignore'] });
    const pid = await new Promise<number>(resolve => launcher.stdout!.once('data', data => resolve(Number(String(data).trim()))));
    cleanup.push(pid);
    const control = psProcessControl();
    const self = { uid: process.getuid!(), pid: process.pid, ownPids: new Set<number>() };
    // The shell has exited and the program is up once its arguments show in the list.
    await expect.poll(async () => claudeWriters(sessionId, await control.list(), self).length, { timeout: 5000, interval: 25 }).toBe(1);
    const writers = claudeWriters(sessionId, await control.list(), self);
    expect(writers.map(writer => writer.pid)).toEqual([pid]);
    expect(claudeWriters(crypto.randomUUID(), await control.list(), self)).toEqual([]);
    await endClaudeWriters(sessionId, writersGeneration(writers), control, self, 3000, 100, 1000);
    expect(claudeWriters(sessionId, await control.list(), self)).toEqual([]);
  });
});
