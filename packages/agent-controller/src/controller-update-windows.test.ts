import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { Header } from 'tar';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { installWindowsBundle } from './controller-update-windows.js';

const name = '@orchardworks/agent-remote-controller';
const version = '1.0.0';
const legacy = { name, version };
const manifest = { ...legacy, dependencies: { dep: '^1' }, bundleDependencies: ['dep'], bin: { 'agent-remote-controller': 'dist/launcher.js' } };
const launcher = '#!/usr/bin/env node\n';
function entry(path: string, text = '', options: ConstructorParameters<typeof Header>[0] = {}) {
  const data = Buffer.from(text);
  const block = Buffer.alloc(512 + Math.ceil(data.length / 512) * 512);
  new Header({ path: 'package/' + path, size: data.length, type: 'File', ...options }).encode(block);
  data.copy(block, 512);
  return block;
}
function archive(...entries: Buffer[]) { return gzipSync(Buffer.concat([...entries, Buffer.alloc(1024)])); }
function bundle(dep: object) {
  return archive(entry('package.json', JSON.stringify(manifest)), entry('dist/launcher.js', launcher),
    entry('dist/cli.js'), entry('build-info.json', '{}'), entry('node_modules/dep/package.json', JSON.stringify(dep)),
    entry('node_modules/dep/bin.js', launcher));
}
let stage: string;
beforeEach(async () => { stage = await mkdtemp(join(tmpdir(), 'windows bundle ')); });
afterEach(async () => { await rm(stage, { recursive: true, force: true, maxRetries: 3 }); });

it('uses the offline npm installer only for a valid legacy package', async () => {
  expect(await installWindowsBundle(stage, archive(entry('package.json', JSON.stringify(legacy)), entry('build-info.json'), entry('dist/cli.js')), version)).toBe(false);
  expect(await readdir(stage)).toEqual([]);
});
it('places dependency commands inside the Controller and keeps optional dependencies optional', async () => {
  const bytes = bundle({ name: 'dep', version, bin: './bin.js', optionalDependencies: { native: '*' } });
  expect(await installWindowsBundle(stage, bytes, version)).toBe(true);
  const root = join(stage, 'node_modules', name);
  expect(await readFile(join(root, 'node_modules/dep/bin.js'), 'utf8')).toBe(launcher);
  expect((await readdir(join(root, 'node_modules/.bin'))).sort()).toEqual(['dep', 'dep.cmd', 'dep.ps1']);
});

const old = Buffer.concat([entry('package.json', JSON.stringify(legacy)), entry('build-info.json'), entry('dist/cli.js')]);
it.each([
  ['traversal', archive(old, entry('../outside'))],
  ['absolute', archive(old, entry('/outside'))],
  ['backslash', archive(old, entry('dist\\outside'))],
  ['drive', archive(old, entry('C:outside'))],
  ['device', archive(old, entry('dir/Com¹.txt'))],
  ['alias', archive(old, entry('dir./x'))],
  ['short name', archive(old, entry('PACKAG~1.JSO'))],
  ['duplicate', archive(old, old)],
  ['case collision', archive(old, entry('DIST/a'), entry('dist/b'))],
  ['file as parent', archive(old, entry('x/y'), entry('x'))],
  ['symbolic link', archive(old, entry('link', '', { type: 'SymbolicLink', linkpath: 'a' }))],
  ['hard link', archive(old, entry('link', '', { type: 'Link', linkpath: 'a' }))],
  ['excessive size', archive(old, entry('large', '', { size: 100 * 1024 * 1024 }))],
  ['truncated tar', gzipSync(old)],
  ['truncated gzip', archive(old).subarray(0, -1)],
  ['trailing entries', archive(old, Buffer.alloc(1024), entry('other'))],
  ['wrong identity', archive(entry('package.json', JSON.stringify({ ...legacy, name: 'other' })))],
  ['missing dependency', archive(entry('package.json', JSON.stringify(manifest)), entry('dist/launcher.js', launcher),
    entry('dist/cli.js'), entry('build-info.json'))],
  ['wrong dependency version', bundle({ name: 'dep', version: '2.0.0' })],
  ['incompatible platform', bundle({ name: 'dep', version, os: ['linux'] })],
  ['missing required peer', bundle({ name: 'dep', version, peerDependencies: { missing: '*' } })],
  ['missing transitive', bundle({ name: 'dep', version, dependencies: { missing: '*' } })],
  ['unsafe bin name', bundle({ name: 'dep', version, bin: { '../bad': 'bin.js' } })],
  ['unsafe bin target', bundle({ name: 'dep', version, bin: '../bad' })],
  ['shim conflict', bundle({ name: 'dep', version, bin: { run: 'bin.js', 'RUN.cmd': 'bin.js' } })],
] as const)('rejects %s before writing or selecting npm', async (_, bytes) => {
  await expect(installWindowsBundle(stage, bytes, version)).rejects.toThrow();
  expect(await readdir(stage)).toEqual([]);
});
