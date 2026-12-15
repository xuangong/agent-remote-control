import { mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { neverShared, tooBroad } from './host-file-policy.js';
import { createLocalFileResourceReader, type LocalFileResourceReader } from './local-file-reader.js';

const cleanup: string[] = [];
afterEach(async () => { await Promise.all(cleanup.splice(0).map(path => rm(path, { recursive: true, force: true }))); });
async function folder(): Promise<string> { const path = await realpath(await mkdtemp(join(tmpdir(), 'arc-file-policy-'))); cleanup.push(path); return path; }

const dot = (name: string) => `.${name}`;
/**
 * Placeholder secrets in a stand-in home, named and filled at run time: what a home directory holds that a page must never read.
 * Each is plain text, which the reader would otherwise serve.
 */
function placeholderSecrets(home: string): string[] {
  return [
    join(home, dot('ssh'), ['id', 'ed25519'].join('_')),
    join(home, dot('aws'), ['credent', 'ials'].join('')),
    join(home, dot('claude'), 'settings.json'),
    join(home, 'project', dot('env')),
    join(home, 'Library', 'Keychains', 'login.txt'),
    join(home, dot('config'), 'gh', 'hosts.yml'),
    join(home, dot('netrc')),
    join(home, dot('codex'), 'auth.json'),
    join(home, dot('agent-remote-control'), 'pairing.json'),
    join(home, 'project', ['server', 'pem'].join('.')),
  ];
}
async function writeSecrets(home: string): Promise<string[]> {
  const files = placeholderSecrets(home);
  for (const file of files) { await mkdir(dirname(file), { recursive: true }); await writeFile(file, `placeholder ${Math.random()}`); }
  return files;
}
async function servesNone(reader: LocalFileResourceReader, files: readonly string[]): Promise<void> {
  for (const file of files) {
    // Refused by the policy itself, not by a later rule such as the file's type.
    const refused = { status: 'unavailable', code: expect.stringMatching(/^(?:never_shared|outside_conversation)$/) };
    expect(await reader.read(file), file).toMatchObject(refused);
    expect(await reader.readRange(file, undefined, 0, 16), file).toMatchObject(refused);
    expect(await reader.allowableFolder(file, undefined), file).toHaveProperty('refusal');
  }
}

describe('host file policy', () => {
  test('a session working in the home directory serves none of its secrets, and the home is never a root', async () => {
    const home = await folder();
    const secrets = await writeSecrets(home);
    await writeFile(join(home, 'notes.txt'), 'plain notes');
    const reader = await createLocalFileResourceReader({ roots: [home], conversationRoots: async () => [home, '/'], home });
    await servesNone(reader, secrets);
    // The home directory is not used whole even for an ordinary file: its folders count only as narrower roots.
    expect(await reader.read(join(home, 'notes.txt'))).toMatchObject({ status: 'unavailable', code: 'outside_conversation' });
    await mkdir(join(home, 'project', 'out'), { recursive: true });
    await writeFile(join(home, 'project', 'out', 'render.txt'), 'render');
    const narrower = await createLocalFileResourceReader({ roots: [home], conversationRoots: async () => [join(home, 'project')], home });
    await expect(narrower.read(join(home, 'project', 'out', 'render.txt'))).resolves.toMatchObject({ status: 'available' });
    await servesNone(narrower, secrets);
  });

  test('a workspace that is a symlink to the home directory or to the filesystem root is caught after it is resolved', async () => {
    const home = await folder(), elsewhere = await folder();
    const secrets = await writeSecrets(home);
    await writeFile(join(home, 'notes.txt'), 'plain notes');
    await symlink(home, join(elsewhere, 'workspace'));
    await symlink('/', join(elsewhere, 'everything'));
    const reader = await createLocalFileResourceReader({ roots: [elsewhere], home,
      conversationRoots: async () => [join(elsewhere, 'workspace'), join(elsewhere, 'everything')] });
    await servesNone(reader, secrets);
    await expect(reader.read(join(elsewhere, 'workspace', 'notes.txt'))).resolves.toMatchObject({ status: 'unavailable', code: 'outside_conversation' });
    // A symlink inside an ordinary root that leads into a never-shared place is refused as the place itself is.
    await symlink(join(home, dot('ssh')), join(elsewhere, 'keys'));
    await expect(reader.read(join(elsewhere, 'keys', ['id', 'ed25519'].join('_')))).resolves.toMatchObject({ code: 'never_shared' });
  });

  test('never-shared places are refused inside every root, the same whether they exist or not', async () => {
    const home = await folder(), project = await folder();
    const reader = await createLocalFileResourceReader({ roots: [project], home });
    const present = join(project, dot('env'));
    await writeFile(present, 'placeholder');
    const refusals = await Promise.all([present, join(project, `${dot('env')}.local`)].map(file => reader.read(file)));
    expect(refusals[0]).toEqual(refusals[1]);
    expect(refusals[0]).toMatchObject({ status: 'unavailable', code: 'never_shared' });
    // Outside every root, a missing file is refused as an existing one is.
    const outside = await folder();
    await writeFile(join(outside, 'there.txt'), 'x');
    const [there, missing] = await Promise.all([reader.read(join(outside, 'there.txt')), reader.read(join(outside, 'missing.txt'))]);
    expect(there).toEqual(missing);
  });

  test('a folder may be allowed only when the policy would use it: never too broad, never a never-shared place', async () => {
    const home = await folder();
    const secrets = await writeSecrets(home);
    await writeFile(join(home, 'top.txt'), 'x');
    await mkdir(join(home, 'renders'));
    await writeFile(join(home, 'renders', 'frame.txt'), 'x');
    const reader = await createLocalFileResourceReader({ roots: [await folder()], home });
    for (const secret of secrets) expect(await reader.allowableFolder(secret, undefined), secret).toHaveProperty('refusal');
    expect(await reader.allowableFolder(join(home, 'top.txt'), undefined)).toHaveProperty('refusal');
    expect(await reader.allowableFolder(join(home, 'renders', 'frame.txt'), undefined)).toEqual({ folder: join(home, 'renders') });
    expect(tooBroad('/', home)).toBe(true);
    expect(tooBroad(dirname(home), home)).toBe(true);
    expect(tooBroad(join(home, 'renders'), home)).toBe(false);
    expect(neverShared(join(home, 'project', 'report.md'), home)).toBe(false);
  });

  // The race, played at the one moment it matters rather than hoped for by timing: the check passes, then the path changes.
  test('a folder swapped for a symlink between the check and the open is refused, on whole and ranged reads', async () => {
    const root = await folder(), outside = await folder();
    const video = Uint8Array.from([0, 0, 0, 24, ...Buffer.from('ftypisom'), 1, 2, 3, 4]);
    await mkdir(join(root, 'out'));
    for (const where of [join(root, 'out'), outside]) { await writeFile(join(where, 'notes.txt'), `notes in ${where}`); await writeFile(join(where, 'clip.mp4'), video); }
    let swap = false;
    const reader = await createLocalFileResourceReader({ roots: [root], home: await folder(), beforeOpen: async () => {
      if (!swap) return;
      swap = false;
      await rename(join(root, 'out'), join(root, 'out-before'));
      await symlink(outside, join(root, 'out'));
    } });
    const restore = async () => { await rm(join(root, 'out')); await rename(join(root, 'out-before'), join(root, 'out')); };
    swap = true;
    expect(await reader.read(join(root, 'out', 'notes.txt'))).toMatchObject({ status: 'unavailable', reason: 'Local resource changed while it was opened.' });
    await restore();
    swap = true;
    expect(await reader.readRange(join(root, 'out', 'clip.mp4'), undefined, 0, 16)).toMatchObject({ status: 'unavailable', reason: 'Local resource changed while it was opened.' });
    await restore();
    // A last component swapped for a symlink is not followed at all.
    const reader2 = await createLocalFileResourceReader({ roots: [root], home: await folder(), beforeOpen: async path => {
      await rm(path); await symlink(join(outside, 'notes.txt'), path);
    } });
    expect(await reader2.read(join(root, 'out', 'notes.txt'))).toMatchObject({ status: 'unavailable' });
    // Without a swap, the same reads succeed.
    await rm(join(root, 'out', 'notes.txt'));
    await writeFile(join(root, 'out', 'notes.txt'), 'notes again');
    await expect(reader.read(join(root, 'out', 'notes.txt'))).resolves.toMatchObject({ status: 'available' });
  });
});
