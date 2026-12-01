import { statSync } from 'node:fs';
import { isAbsolute as nativeAbsolute, resolve as nativeResolve, win32 } from 'node:path';
import { providerFailure } from '../../provider-failure.js';

/** The files the resolver looks at; replaced in tests. */
export interface WindowsFiles { isFile(path: string): boolean }
const realFiles: WindowsFiles = { isFile: path => { try { return statSync(path).isFile(); } catch { return false; } } };

/** The folders a Windows PATH names, in order, without quotes or empty entries. The key may be spelled `Path`. */
export function windowsPathDirectories(env: NodeJS.ProcessEnv): string[] {
  const key = Object.keys(env).sort().find(name => name.toUpperCase() === 'PATH');
  return (key ? env[key] ?? '' : '').split(';').map(value => value.trim().replace(/^"|"$/g, '')).filter(Boolean);
}

/** Resolve npm-installed native tools without passing arguments through cmd.exe. */
export function resolveWindowsNativeExecutable(command: string, npmEntry: string, env: NodeJS.ProcessEnv, files: WindowsFiles = realFiles): string {
  const explicit = win32.isAbsolute(command) || /[/\\]/.test(command);
  const directories = windowsPathDirectories(env);
  for (const directory of explicit ? [''] : directories) {
    // A path absolute where the Controller runs stays that path; on Windows the native resolver is win32's.
    const base = explicit ? (nativeAbsolute(command) ? nativeResolve(command) : win32.resolve(command)) : win32.resolve(directory, command);
    const candidates = win32.extname(base) ? [base] : [`${base}.exe`, `${base}.com`, `${base}.cmd`, base];
    for (const candidate of candidates) {
      if (!files.isFile(candidate)) continue;
      if (/\.(cmd|bat)$/i.test(candidate) || !win32.extname(candidate)) {
        const parent = win32.dirname(candidate);
        const entry = win32.basename(parent).toLowerCase() === '.bin' ? win32.join(parent, '..', npmEntry) : win32.join(parent, 'node_modules', npmEntry);
        if (files.isFile(entry)) return entry;
        throw providerFailure.shimEntryMissing(win32.basename(command), candidate);
      }
      return candidate;
    }
  }
  throw providerFailure.notFound(win32.basename(command), explicit ? { path: command } : { searched: directories.length });
}
