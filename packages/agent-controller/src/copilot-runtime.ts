import { execFile } from 'node:child_process';
import { access, cp, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { ProviderUnavailableError } from './provider-failure.js';
import { commandFailure, controllerNpm } from './controller-update.js';

/**
 * The Copilot CLI's native runtime is a platform package of about 300 MB, so the Controller package does not carry it and no npm
 * install of the package fetches it. The Controller prepares it here, in its state directory, the first time Copilot is needed and
 * again when a release pins another Copilot version: it copies a matching copy an earlier installation already has, or fetches the
 * one package with npm in the background. Until it is ready, Copilot is unavailable with the reason that it is being prepared.
 */
export interface CopilotRuntimeStore {
  /** The native binary for the version the given `@github/copilot` loader pins; otherwise starts preparing it and throws why it is unavailable. */
  binary(loaderManifest: string): Promise<string>;
  /** Prepares the runtime and waits for it; a one-off command uses this instead of failing while a download runs. */
  prepare(loaderManifest: string): Promise<string>;
}
export interface CopilotRuntimeStoreOptions {
  directory: string;
  /** Module paths of earlier installations; a runtime of the pinned version that resolves from one is copied instead of fetched. */
  seeds?: () => Promise<readonly string[]> | readonly string[];
  /** Installs one package spec into the prefix; by default npm with the person's own npm configuration. */
  install?: (spec: string, prefix: string) => Promise<void>;
  now?: () => number;
  /** Called once a runtime becomes ready, so provider discovery can look again at once. */
  onReady?: () => void;
  onDiagnostic?: (line: string) => void;
  platforms?: readonly string[];
  arch?: string;
}
/** The wait after a failed preparation; it doubles with each further failure, up to an hour. */
export const RUNTIME_RETRY_BASE_MS = 60_000;
const RUNTIME_RETRY_MAX_MS = 60 * 60_000;
/** A background download of a few hundred megabytes through a slow mirror; it does not hold up anything else. */
const RUNTIME_INSTALL_TIMEOUT_MS = 60 * 60_000;
const READY = 'ready.json';

/** The platform names the Copilot CLI publishes its native runtime under, in the order its loader tries them. */
export function copilotRuntimePlatforms(platform = process.platform): string[] {
  const report = process.report.getReport() as { header?: { glibcVersionRuntime?: string } };
  return platform === 'linux' && !report.header?.glibcVersionRuntime ? ['linuxmusl', 'linux'] : [platform];
}

export function createCopilotRuntimeStore(options: CopilotRuntimeStoreOptions): CopilotRuntimeStore {
  const now = options.now ?? Date.now;
  const arch = options.arch ?? process.arch;
  const names = (options.platforms ?? copilotRuntimePlatforms()).map(platform => `@github/copilot-${platform}-${arch}`);
  const install = options.install ?? npmInstall;
  const preparing = new Map<string, Promise<string>>();
  const failures = new Map<string, { count: number; retryAfter: number; message: string }>();

  async function pinned(loaderManifest: string): Promise<string> {
    const version = (JSON.parse(await readFile(loaderManifest, 'utf8')) as { version?: unknown }).version;
    if (typeof version !== 'string' || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) throw new Error('The bundled GitHub Copilot loader has no valid version.');
    return version;
  }
  function resolveIn(directory: string): string | undefined {
    const require = createRequire(join(directory, 'runtime.js'));
    for (const name of names) { try { return require.resolve(name); } catch { /* The next platform name. */ } }
    return undefined;
  }
  async function ready(version: string): Promise<string | undefined> {
    const directory = join(options.directory, version);
    try { await access(join(directory, READY)); } catch { return undefined; }
    return resolveIn(directory);
  }
  async function seeded(version: string, stage: string): Promise<boolean> {
    for (const seed of await options.seeds?.() ?? []) {
      for (const name of names) {
        // The platform packages export only their binary, so the package root is found from that entry point.
        let manifest: string | undefined;
        try { manifest = await packageManifest(createRequire(seed).resolve(name), name); } catch { continue; }
        if (!manifest) continue;
        try {
          if ((JSON.parse(await readFile(manifest, 'utf8')) as { version?: unknown }).version !== version) continue;
          await cp(dirname(manifest), join(stage, 'node_modules', name), { recursive: true, preserveTimestamps: true });
          options.onDiagnostic?.(JSON.stringify({ event: 'copilot_runtime_copied', version, from: dirname(manifest) }));
          return true;
        } catch { await rm(join(stage, 'node_modules', name), { recursive: true, force: true }); }
      }
    }
    return false;
  }
  async function build(version: string): Promise<string> {
    await mkdir(options.directory, { recursive: true, mode: 0o700 });
    const stage = await mkdtemp(join(options.directory, `${version}.staging-`));
    try {
      if (!await seeded(version, stage)) {
        options.onDiagnostic?.(JSON.stringify({ event: 'copilot_runtime_fetching', version, package: names[0] }));
        await install(`${names[0]}@${version}`, stage);
      }
      if (!resolveIn(stage)) throw new Error(`The ${names[0]} package has no entry point for this platform.`);
      await writeFile(join(stage, READY), JSON.stringify({ version, preparedAt: new Date(now()).toISOString() }) + '\n');
      const target = join(options.directory, version);
      await rm(target, { recursive: true, force: true });
      await rename(stage, target);
    } catch (error) {
      await rm(stage, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }).catch(() => undefined);
      throw error;
    }
    // Runtimes of other versions are no longer pinned by any installed release.
    for (const entry of await readdir(options.directory)) {
      if (entry !== version) await rm(join(options.directory, entry), { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }).catch(() => undefined);
    }
    const binary = await ready(version);
    if (!binary) throw new Error('The prepared GitHub Copilot runtime could not be found.');
    return binary;
  }
  function start(version: string): Promise<string> {
    let run = preparing.get(version);
    if (!run) {
      run = build(version).then(binary => { failures.delete(version); options.onReady?.(); return binary; }, error => {
        const count = (failures.get(version)?.count ?? 0) + 1;
        const message = error instanceof Error ? error.message : String(error);
        failures.set(version, { count, message, retryAfter: now() + Math.min(RUNTIME_RETRY_BASE_MS * 2 ** (count - 1), RUNTIME_RETRY_MAX_MS) });
        options.onDiagnostic?.(JSON.stringify({ event: 'copilot_runtime_failed', version, failures: count, message: message.slice(-600) }));
        throw error;
      }).finally(() => preparing.delete(version));
      preparing.set(version, run);
    }
    return run;
  }
  function unavailable(version: string): ProviderUnavailableError {
    const failure = failures.get(version);
    if (failure && !preparing.has(version)) {
      return new ProviderUnavailableError(`GitHub Copilot's ${version} runtime could not be prepared: ${failure.message.slice(-1200)} The Controller tries again after ${new Date(failure.retryAfter).toISOString()}.`, 'runtime_failed');
    }
    return new ProviderUnavailableError(`GitHub Copilot is being prepared: the Controller is downloading its ${version} runtime for this computer. Copilot becomes available when it finishes.`, 'runtime_preparing');
  }
  return {
    async binary(loaderManifest) {
      const version = await pinned(loaderManifest);
      const binary = await ready(version);
      if (binary) return binary;
      const failure = failures.get(version);
      if (!preparing.has(version) && (!failure || failure.retryAfter <= now())) start(version).catch(() => undefined);
      throw unavailable(version);
    },
    async prepare(loaderManifest) {
      const version = await pinned(loaderManifest);
      return await ready(version) ?? await start(version);
    },
  };
}

async function packageManifest(entry: string, name: string): Promise<string | undefined> {
  for (let directory = dirname(entry); ; directory = dirname(directory)) {
    try { if ((JSON.parse(await readFile(join(directory, 'package.json'), 'utf8')) as { name?: unknown }).name === name) return join(directory, 'package.json'); }
    catch { /* Not the package root yet. */ }
    if (dirname(directory) === directory) return undefined;
  }
}

async function npmInstall(spec: string, prefix: string): Promise<void> {
  const npm = await controllerNpm();
  try {
    await promisify(execFile)(process.execPath, [npm, 'install', '--prefix', prefix, '--ignore-scripts', '--no-audit', '--no-fund', '--no-package-lock', '--no-save', '--no-update-notifier', spec],
      { timeout: RUNTIME_INSTALL_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024, windowsHide: true });
  } catch (error) { throw new Error(`npm install ${spec} failed (${commandFailure(error, RUNTIME_INSTALL_TIMEOUT_MS).replace(/\n/g, ' | ')}).`, { cause: error }); }
}

/**
 * Where a runtime may already be: beside the installed launcher and the running package (a first install before 0.3.61 fetched it as an
 * optional dependency), and in every release the updater installed. Each is a module path a package is resolved from.
 */
export async function controllerInstallationSeeds(stateDir: string, running: readonly (string | undefined)[]): Promise<string[]> {
  const packages = join(stateDir, 'controller-updates/packages');
  let releases: string[] = [];
  try { releases = (await readdir(packages)).sort().reverse(); } catch { /* No release was installed by the updater. */ }
  return [...running.filter((path): path is string => !!path),
    ...releases.map(release => join(packages, release, 'node_modules/@orchardworks/agent-remote-controller/dist/cli.js'))];
}

let configured: CopilotRuntimeStore | undefined;
/** The process's runtime store, set once at startup from the Controller's state directory. */
export function useCopilotRuntimeStore(store: CopilotRuntimeStore | undefined): void { configured = store; }
export function copilotRuntimeStore(): CopilotRuntimeStore | undefined { return configured; }
