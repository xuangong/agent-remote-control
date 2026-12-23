// Inspect the entire verified npm archive before choosing an installer or writing any files.
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import cmdShim from 'cmd-shim';
import { satisfies } from 'semver';
import { Parser } from 'tar';

const controller = '@orchardworks/agent-remote-controller';
const inflate = promisify(gunzip);
const MiB = 1024 * 1024;
const invalid = (reason: string): never => { throw new Error(`Invalid Windows Controller package: ${reason}`); };

function validatePath(path: string) {
  const parts = path.split('/');
  if (path.length > 512 || parts.length > 32 || parts.some(part =>
    !part || part.length > 255 || /[<>:"\\|?*\x00-\x1f\ufffd]|[. ]$|~\d/i.test(part) ||
    /^(con(in\$|out\$)?|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]) *(\.|$)/i.test(part) ||
    part.toLowerCase() === '.bin')) invalid(`unsafe path ${path}`);
}

// Track implicit parents too, so a file cannot replace a directory in either archive order.
function archiveFiles(tar: Buffer) {
  const files = new Map<string, Buffer>();
  const paths = new Map<string, string>();
  let entries = 0;
  let padding = false;
  let end = false;
  let offset = 0;
  if (!tar.subarray(0, 8).equals(Buffer.from('package/'))) invalid('expected npm archive');
  const parser = new Parser({ strict: true, onReadEntry(entry) {
    if (padding) invalid('entry after end marker');
    if (++entries > 20000 || entry.size > 64 * MiB || !Number.isSafeInteger(entry.header.size)) invalid('entry limit');
    const directory = entry.type === 'Directory';
    if (!directory && entry.type !== 'File' && entry.type !== 'OldFile') invalid('unsupported entry type');
    const raw = entry.header.path!;
    if (!raw.startsWith('package/')) invalid('unexpected archive root');
    const path = directory ? raw.slice(8).replace(/\/$/, '') : raw.slice(8);
    // A plain npm tar has one header block per entry, followed by its padded body.
    const start = offset + 512;
    offset = start + entry.startBlockSize;
    if (!directory || path) {
      validatePath(path);
      let prefix = '';
      for (const part of path.split('/')) {
        prefix = prefix ? prefix + '/' + part : part;
        const key = prefix.normalize('NFC').toUpperCase();
        const existing = paths.get(key);
        if (existing && (existing !== prefix || files.has(prefix) || (!directory && prefix === path))) invalid('conflicting paths');
        paths.set(key, prefix);
      }
      if (paths.size > 30000) invalid('path limit');
      if (!directory) files.set(path, tar.subarray(start, start + entry.size));
    }
    entry.resume();
  } });
  parser.on('ignoredEntry', () => invalid('unsupported entry'));
  parser.on('meta', () => invalid('unsupported metadata'));
  parser.on('nullBlock', () => { padding = true; });
  parser.on('eof', () => { end = true; });
  parser.end(tar);
  if (!end || tar.length % 512 || tar.length < offset + 1024 || tar.subarray(offset).some(byte => byte !== 0)) invalid('invalid archive end');
  return files;
}

function fields(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid('expected object');
  return value as Record<string, unknown>;
}

type Shim = { from: string; to: string };

function installation(files: Map<string, Buffer>, version: string): Shim[] | undefined {
  const packages = new Map<string, Record<string, unknown>>();
  for (const [path, bytes] of files) {
    if (path !== 'package.json' && !/(?:^|\/)node_modules\/(?:@[^/]+\/)?[^/]+\/package\.json$/.test(path)) continue;
    if (bytes.length > MiB || packages.size >= 1000) invalid('manifest limit');
    packages.set(path.slice(0, -'package.json'.length), fields(JSON.parse(bytes.toString('utf8'))));
  }
  const root = packages.get('') ?? invalid('missing manifest');
  if (root.name !== controller || root.version !== version) invalid('wrong package identity');
  if (!files.has('dist/cli.js') || !files.has('build-info.json')) invalid('missing Controller files');
  const shims: Shim[] = [];
  const destinations = new Set<string>();
  for (const [prefix, pkg] of packages) {
    const name = pkg.name;
    if (typeof name !== 'string' || (prefix && !prefix.endsWith('node_modules/' + name + '/'))) return invalid('wrong dependency name');
    if (pkg.os !== undefined && (!Array.isArray(pkg.os) || !pkg.os.includes('win32'))) invalid('unsupported operating system');
    if (pkg.cpu !== undefined && (!Array.isArray(pkg.cpu) || !pkg.cpu.includes(process.arch))) invalid('unsupported architecture');
    if (pkg.bin === undefined) continue;
    const bins = typeof pkg.bin === 'string' ? { [name.split('/').at(-1)!]: pkg.bin } : fields(pkg.bin);
    const modules = prefix ? controller + '/' + prefix.slice(0, prefix.lastIndexOf('node_modules/') + 'node_modules/'.length) : '';
    for (const [command, target] of Object.entries(bins)) {
      validatePath(command);
      if (!/^[\w.-]+$/.test(command) || typeof target !== 'string') return invalid('unsafe command');
      const script = target.replace(/^\.\//, '');
      validatePath(script);
      const from = prefix + script;
      if (!/^[\w./-]+$/.test(script) || !files.has(from)) invalid('invalid bin target');
      const scriptBytes = files.get(from)!;
      if (!/^#!\/usr\/bin\/env node\r?\n/.test(scriptBytes.subarray(0, 32).toString())) invalid('unsupported command interpreter');
      const to = modules + '.bin/' + command;
      for (const suffix of ['', '.cmd', '.ps1']) {
        const key = (to + suffix).toUpperCase();
        if (destinations.has(key) || destinations.size >= 768) invalid('conflicting or excessive commands');
        destinations.add(key);
      }
      shims.push({ from, to });
    }
  }
  // Older npm releases have no bundle declaration. Only an intact, unbundled package can use npm.
  if (root.bundleDependencies === undefined && root.bundledDependencies === undefined &&
      ![...files.keys()].some(path => /^node_modules\//i.test(path))) return undefined;
  const dependencies = Object.keys(fields(root.dependencies));
  if (dependencies.length > 1000) invalid('dependency limit');
  const bundled = root.bundleDependencies;
  if (!Array.isArray(bundled) || !dependencies.length || bundled.length !== dependencies.length ||
      !dependencies.every(name => bundled.includes(name))) invalid('incomplete bundle declaration');
  if (fields(root.bin)['agent-remote-controller'] !== 'dist/launcher.js') invalid('missing Controller entry point');

  let count = 0;
  for (const [prefix, pkg] of packages) {
    const peers = fields(pkg.peerDependencies ?? {});
    const metadata = fields(pkg.peerDependenciesMeta ?? {});
    const required = fields(pkg.dependencies ?? {});
    for (const [name, range] of [...Object.entries(required), ...Object.entries(peers)]) {
      if (++count > 10000 || typeof range !== 'string' || range.length > 512) return invalid('dependency limit');
      // build-agent-host omits the in-process Copilot binding. The provider only uses stdio.
      if (prefix === 'node_modules/@github/copilot-sdk/' && name === 'koffi') continue;
      let parent = prefix;
      let dependency = packages.get(parent + 'node_modules/' + name + '/');
      while (!dependency && parent) {
        parent = parent.slice(0, parent.lastIndexOf('node_modules/'));
        dependency = packages.get(parent + 'node_modules/' + name + '/');
      }
      if (!dependency && !Object.hasOwn(required, name)) {
        // The Claude provider runs the external CLI and does not load the API SDK peer.
        if (prefix === 'node_modules/@anthropic-ai/claude-agent-sdk/' && name === '@anthropic-ai/sdk') continue;
        if (fields(metadata[name] ?? {}).optional === true) continue;
      }
      if (typeof dependency?.version !== 'string' || !satisfies(dependency.version, range))
        invalid(`missing or incompatible dependency ${name}`);
    }
  }
  return shims;
}

/** False means a validated legacy archive. Any other failure must abort this update. */
export async function installWindowsBundle(stage: string, bytes: Buffer, version: string): Promise<boolean> {
  const deadline = AbortSignal.timeout(240000);
  const files = archiveFiles(await inflate(bytes, { maxOutputLength: 256 * MiB }));
  const shims = installation(files, version);
  if (!shims) return false;
  const modules = join(stage, 'node_modules');
  const root = join(modules, controller);
  const directories = new Map<string, Promise<unknown>>();
  const remaining = files.entries();
  // Drain outstanding writes before the caller removes a failed stage.
  const workers = await Promise.allSettled(Array.from({ length: 16 }, async () => {
    for (const [path, data] of remaining) {
      deadline.throwIfAborted();
      const target = join(root, path);
      const directory = dirname(target);
      if (!directories.has(directory)) directories.set(directory, mkdir(directory, { recursive: true }));
      await directories.get(directory);
      await writeFile(target, data, { flag: 'wx', signal: deadline });
    }
  }));
  for (const result of workers) if (result.status === 'rejected') throw result.reason;
  for (const { from, to } of shims) {
    deadline.throwIfAborted();
    await cmdShim(join(root, from), join(modules, to));
  }
  return true;
}
