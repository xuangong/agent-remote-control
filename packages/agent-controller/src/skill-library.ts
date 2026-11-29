import { cp, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { SKILL_MARKER, renderSkillMarkdown, skillFolder, type SkillFile } from '@orchardworks/agent-remote-protocol';

/**
 * The plugin the Controller gives its sessions: the package's own skill, and the account's library skills as `arc-<name>` folders.
 * It lives in the Controller's state directory, so nothing is ever written to a person's own skill folders. Claude Code loads it as a
 * plugin; the Codex provider copies its folders into the Codex home.
 */
export interface LibrarySkill { name: string; description: string; body: string; files: readonly SkillFile[] }

/** Starts the plugin from the package's copy (refreshing the package's own skill), keeping the library folders already there. */
export async function composeSkillPlugin(packaged: string, target: string): Promise<void> {
  await mkdir(target, { recursive: true });
  await cp(packaged, target, { recursive: true, force: true });
}

const exists = async (path: string) => readFile(path, 'utf8').then(() => true, () => false);
async function filesIn(directory: string, prefix = ''): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
    if (entry.isDirectory()) files.push(...await filesIn(join(directory, entry.name), `${prefix}${entry.name}/`));
    else if (entry.isFile()) files.push(`${prefix}${entry.name}`);
  }
  return files;
}
async function writeIfDifferent(path: string, contents: string): Promise<boolean> {
  if (await readFile(path, 'utf8').catch(() => undefined) === contents) return false;
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, contents, { mode: 0o644 });
  await rename(temporary, path);
  return true;
}

/**
 * Makes the plugin's library folders exactly the given skills; whether anything changed. A folder of a skill that left the library goes,
 * and so does a file that left a skill. A path that would leave its skill's folder is skipped.
 */
export async function syncSkillLibrary(target: string, skills: readonly LibrarySkill[]): Promise<boolean> {
  const root = join(target, 'skills');
  let changed = false;
  const wanted = new Set(skills.map(skill => skillFolder(skill.name)));
  for (const skill of skills) {
    const directory = join(root, skillFolder(skill.name));
    const files = new Map<string, string>([['SKILL.md', renderSkillMarkdown(skill)]]);
    for (const file of skill.files) {
      const inside = relative(directory, resolve(directory, file.path));
      if (!inside || inside.startsWith('..') || inside.split(sep).includes('..') || resolve(directory, file.path) !== join(directory, inside)) continue;
      files.set(inside.split(sep).join('/'), file.content);
    }
    for (const [path, contents] of files) changed = await writeIfDifferent(join(directory, path), contents) || changed;
    for (const path of await filesIn(directory)) if (!files.has(path)) { await rm(join(directory, path), { force: true }); changed = true; }
  }
  for (const entry of await readdir(root, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory() || !entry.name.startsWith('arc-') || wanted.has(entry.name)) continue;
    if (await exists(join(root, entry.name, 'SKILL.md')) && (await readFile(join(root, entry.name, 'SKILL.md'), 'utf8')).includes(SKILL_MARKER)) { await rm(join(root, entry.name), { recursive: true, force: true }); changed = true; }
  }
  return changed;
}
