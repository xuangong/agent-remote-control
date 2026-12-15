import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import {dirname, basename} from 'node:path';
import {access, realpath} from 'node:fs/promises';
import {constants} from 'node:fs';
import {delimiter, isAbsolute, join, resolve} from 'node:path';
import {resolveCopilotExecutable} from './providers.js';
import {resolveNativeExecutable} from './platform/executables/index.js';
import {copilotRuntimeStore} from './copilot-runtime.js';
import {providerFailure, ProviderUnavailableError} from './provider-failure.js';

const NAME = 'GitHub Copilot';
/** A path that does not exist is a reason the person can act on; any other failure stays as it was. */
async function existing(path: string): Promise<string> {
  try { return await realpath(path); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT' || (error as NodeJS.ErrnoException).code === 'ENOTDIR') throw providerFailure.notFound(NAME, { path }); throw error; }
}

async function sameFile(one: string, other: string): Promise<boolean> {
  try { return await realpath(one) === await realpath(other); } catch { return false; }
}

/** Keep terminal and SDK launches on the same configured native installation. */
export async function copilotExecutable(command: string | undefined, env: NodeJS.ProcessEnv, options: { waitForRuntime?: boolean } = {}): Promise<string> {
  let executable = resolveNativeExecutable(command ?? resolveCopilotExecutable(), '@github/copilot/npm-loader.js', env);
  if (!isAbsolute(executable) && !executable.includes('/') && !executable.includes('\\')) {
    for (const directory of (env.PATH ?? '').split(delimiter)) {
      const candidate = resolve(join(directory, executable));
      try { await access(candidate, constants.R_OK); executable = await realpath(candidate); break; } catch {}
    }
  }
  if (isAbsolute(executable)) executable = await existing(executable);
  // The official npm loader uses spawnSync and does not forward termination to
  // its native child. Own the binary directly so exit confirms the writer stopped.
  if (basename(executable) === 'npm-loader.js') {
    const manifest = JSON.parse(await readFile(join(dirname(executable), 'package.json'), 'utf8')) as {name?:string};
    if (manifest.name === '@github/copilot') {
      const require = createRequire(executable);
      const report = process.report.getReport() as {header?:{glibcVersionRuntime?:string}};
      const platforms = process.platform === 'linux' && !report.header?.glibcVersionRuntime ? ['linuxmusl','linux'] : [process.platform];
      let native: string | undefined;
      for (const platform of platforms) {try {native = require.resolve(`@github/copilot-${platform}-${process.arch}`); break;}catch{}}
      // The Controller's own loader has no runtime beside it: the runtime store prepares one (copilot-runtime.ts).
      const store = copilotRuntimeStore();
      if (!native && store && await sameFile(executable, resolveCopilotExecutable())) native = await (options.waitForRuntime ? store.prepare : store.binary)(join(dirname(executable), 'package.json'));
      if (!native) throw new ProviderUnavailableError(`${NAME} was found at ${executable}, but its native binary for this platform is missing. Reinstall Copilot, or choose its executable.`, 'shim_entry_missing');
      executable = native;
    }
  }
  if (!/\.(?:m?js|cjs)$/i.test(executable) || isAbsolute(executable) || executable.includes('/') || executable.includes('\\')) return executable;
  const directories = (env.PATH ?? '').split(delimiter).filter(Boolean);
  for (const directory of directories) {
    const candidate = resolve(join(directory, executable));
    try { await access(candidate, constants.R_OK); return candidate; } catch {}
  }
  throw providerFailure.notFound(NAME, { searched: directories.length });
}
