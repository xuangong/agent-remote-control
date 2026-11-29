import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { composeSkillPlugin } from './skill-library.js';

/** The Controller's skills, in the Claude Code plugin layout: next to the bundle when packaged, in the package otherwise. */
export async function controllerSkills(): Promise<string | undefined> {
  for (const candidate of ['./skills/agent-remote/', '../skills/agent-remote/']) {
    const path = fileURLToPath(new URL(candidate, import.meta.url));
    try { await access(join(path, '.claude-plugin', 'plugin.json')); return path; }
    catch { /* Try the next layout. */ }
  }
  return undefined;
}

/**
 * The plugin the sessions load: the package's skills together with the account's library, composed in the Controller's own state
 * directory so that the library never touches the package or a person's skill folders. Without a writable state directory the sessions
 * load the package's skills alone and the library is not placed.
 */
export async function composedSkills(stateDirectory: string): Promise<{ path: string; library: boolean } | undefined> {
  const packaged = await controllerSkills();
  if (!packaged) return undefined;
  const path = join(stateDirectory, 'skill-plugin');
  try { await composeSkillPlugin(packaged, path); return { path, library: true }; }
  catch { return { path: packaged, library: false }; }
}
