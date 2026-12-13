// E51 (transcript watcher, history-backfill.md W3): the watcher is killed 200 times while a transcript grows, often between extending
// the journal and saving its cursor, or in the middle of saving it. After the last restart the journal holds every line of the
// transcript exactly once, in order: no line lost, none added twice, and no cursor file is ever left empty or cut short. The watcher runs
// from one bundled file, so a start costs tens of milliseconds rather than the half second of loading its packages one module at a time.
import { spawn } from 'node:child_process';
import { appendFile, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { SqlJournalStore } from '@orchardworks/agent-remote-journal-sqlite';
import { openNodeJournalDatabase } from '@orchardworks/agent-remote-journal-sqlite/node';

const KILLS = 200;
const child = fileURLToPath(new URL('./watcher-crash-child.ts', import.meta.url));
let directory = '', bundled = '';
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'arc-watcher-crash-'));
  await writeFile(join(directory, 'transcript.txt'), '');
  // The child and the packages it imports, as one module; `require` is there for the dependencies that still use it.
  bundled = join(directory, 'watcher.mjs');
  await build({ entryPoints: [child], outfile: bundled, bundle: true, platform: 'node', format: 'esm', target: 'node22', logLevel: 'warning',
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" } });
});
afterAll(async () => { if (directory) await rm(directory, { recursive: true, force: true }); });

/** Starts the watcher process and resolves once it is running. */
function start(mode: 'run' | 'drain') {
  const process_ = spawn(process.execPath, [bundled, directory, mode], { stdio: ['ignore', 'pipe', 'inherit'] });
  const events: string[] = [];
  const ready = new Promise<void>((resolve, reject) => {
    process_.stdout.on('data', chunk => { events.push(...String(chunk).split('\n').filter(Boolean)); if (String(chunk).includes('ready')) resolve(); });
    process_.once('exit', code => reject(new Error(`The watcher exited early (${code}).`)));
  });
  const exited = new Promise<number | null>(resolve => process_.once('exit', code => resolve(code)));
  return { process: process_, ready, exited, events };
}

/** Whether every cursor file of the ledger holds a whole cursor with its digest. */
async function cursorFilesWhole(): Promise<{ files: number; damaged: number }> {
  const names = await readdir(join(directory, 'ledger')).catch(() => [] as string[]);
  let damaged = 0, files = 0;
  for (const name of names.filter(entry => entry.endsWith('.cursor') || entry.endsWith('.previous'))) {
    files += 1;
    try { const stored = JSON.parse(await readFile(join(directory, 'ledger', name), 'utf8')); if (typeof stored.cursor !== 'string') damaged += 1; } catch { damaged += 1; }
  }
  return { files, damaged };
}

it('E51: a watcher killed 200 times mid-write loses no line and adds none twice', async () => {
  // The watcher's first run records where the transcript starts and only then claims coverage; every line after it must arrive.
  const first = start('drain');
  await first.ready;
  expect(await first.exited).toBe(0);
  let next = 0;
  let damagedSeen = 0;
  /** Where each kill landed: after an extend and before its cursor was saved, while saving, or between calls. */
  const landed = { afterExtend: 0, whileSaving: 0, between: 0 };
  for (let kill = 0; kill < KILLS; kill++) {
    // The transcript grows by a few lines before each run, so every run has something to extend and save.
    const lines = Array.from({ length: 3 + (kill % 11) }, () => `line-${String(next).padStart(5, '0')} words of line ${next++}`);
    await appendFile(join(directory, 'transcript.txt'), lines.join('\n') + '\n');
    const run = start('run');
    await run.ready;
    // Killed after 0 to 25 ms of following: before, during and after extends and cursor writes.
    await new Promise(resolve => setTimeout(resolve, kill % 26));
    run.process.kill('SIGKILL');
    await run.exited;
    const last = run.events.filter(event => event !== 'ready').at(-1);
    if (last === 'extended') landed.afterExtend += 1; else if (last === 'saving') landed.whileSaving += 1; else landed.between += 1;
    damagedSeen += (await cursorFilesWhole()).damaged;
  }
  const strayBefore = (await readdir(join(directory, 'ledger'))).filter(name => name.endsWith('.tmp')).length;
  const drain = start('drain');
  await drain.ready;
  expect(await drain.exited).toBe(0);
  // A temporary file a killed write left is removed when the ledger opens again.
  expect((await readdir(join(directory, 'ledger'))).filter(name => name.endsWith('.tmp'))).toEqual([]);

  const database = await openNodeJournalDatabase(join(directory, 'journal.db'));
  try {
    const state = await new SqlJournalStore(database).load('host-1:claude:watched');
    const keys = state?.items.map(item => item.itemKey) ?? [];
    const expected = Array.from({ length: next }, (_, at) => `line-${String(at).padStart(5, '0')}`);
    process.stderr.write(`E51: ${KILLS} kills, ${next} lines, ${keys.length} in the journal, ${new Set(keys).size} distinct; damaged cursor files seen after a kill: ${damagedSeen}; temporary files left by the last kill ${strayBefore}, none after the restart; kills after an extend before its cursor was saved ${landed.afterExtend}, while saving ${landed.whileSaving}, between calls ${landed.between}\n`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toEqual(expected);
    expect(damagedSeen).toBe(0);
    expect(landed.afterExtend + landed.whileSaving).toBeGreaterThan(0);
  } finally { database.close(); }
}, 600_000);
