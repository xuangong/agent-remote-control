import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { durableLedgerFiles } from './host-transcript-watcher.js';
import { fileWatcherLedger } from './transcript-watcher.js';

let directory: string | undefined;
afterEach(async () => { if (directory) await rm(directory, { recursive: true, force: true }); directory = undefined; });

describe('the ledger files on disk', () => {
  it('removes temporary files a process left in the middle of a write when the ledger opens, and keeps the cursors', async () => {
    directory = await mkdtemp(join(tmpdir(), 'arc-ledger-'));
    const ledger = fileWatcherLedger(directory, durableLedgerFiles(directory));
    ledger.setCursor('claude:a', 'cursor-a');
    const cursorFile = (await readdir(directory)).find(name => name.endsWith('.cursor'))!;
    await writeFile(join(directory, `${cursorFile}.4242.tmp`), '{"cursor":"half');
    await writeFile(join(directory, 'covered-since.json.17.tmp'), '');
    const reopened = fileWatcherLedger(directory, durableLedgerFiles(directory));
    expect((await readdir(directory)).filter(name => name.endsWith('.tmp'))).toEqual([]);
    expect(reopened.cursor('claude:a')).toEqual({ state: 'saved', cursor: 'cursor-a' });
  });

  it('writes a cursor whole and leaves no temporary file behind', async () => {
    directory = await mkdtemp(join(tmpdir(), 'arc-ledger-'));
    const ledger = fileWatcherLedger(directory, durableLedgerFiles(directory));
    ledger.setCursor('claude:a', 'first');
    ledger.setCursor('claude:a', 'second');
    const names = await readdir(directory);
    expect(names.filter(name => name.endsWith('.tmp'))).toEqual([]);
    expect(names.filter(name => name.endsWith('.cursor') || name.endsWith('.previous'))).toHaveLength(2);
    expect(ledger.cursor('claude:a')).toEqual({ state: 'saved', cursor: 'second' });
  });
});
