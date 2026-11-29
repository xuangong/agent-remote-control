import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { installCodexSkills } from './host-access.js';

const MARKER = 'arc-managed: true';
let root: string, plugin: string, home: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'codex-skills-')); plugin = join(root, 'plugin'); home = join(root, 'codex-home'); await mkdir(home, { recursive: true }); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });
const skill = async (name: string, files: Record<string, string> = { 'SKILL.md': `---\nname: ${name}\nmetadata:\n  ${MARKER}\n---\nBody of ${name}.\n` }) => {
  for (const [path, content] of Object.entries(files)) { const target = join(plugin, 'skills', name, path); await mkdir(join(target, '..'), { recursive: true }); await writeFile(target, content); }
};
const installed = async () => (await readdir(join(home, 'skills'))).sort();

describe('the Host skills placed in the Codex home', () => {
  it('copies the Controller\'s own skill as before, and the library skills with all their files in arc- folders', async () => {
    await skill('agent-remote', { 'SKILL.md': '---\nname: agent-remote\n---\nManual.\n' });
    await skill('arc-release-notes', { 'SKILL.md': `---\nname: arc-release-notes\nmetadata:\n  ${MARKER}\n---\nSteps.\n`, 'refs/template.md': 'Template.' });
    expect(await installCodexSkills(plugin, home)).toBe(true);
    expect(await installed()).toEqual(['agent-remote', 'arc-release-notes']);
    expect(await readFile(join(home, 'skills', 'arc-release-notes', 'refs', 'template.md'), 'utf8')).toBe('Template.');
  });

  it('reports no change when nothing differs, and a change when a file does', async () => {
    await skill('arc-one');
    expect(await installCodexSkills(plugin, home)).toBe(true);
    expect(await installCodexSkills(plugin, home)).toBe(false);
    await skill('arc-one', { 'SKILL.md': `---\nname: arc-one\nmetadata:\n  ${MARKER}\n---\nChanged.\n` });
    expect(await installCodexSkills(plugin, home)).toBe(true);
  });

  it('removes a library skill that left the library, and a file that left a skill, and only those the Controller wrote', async () => {
    await skill('arc-gone'); await skill('arc-kept', { 'SKILL.md': `---\nname: arc-kept\nmetadata:\n  ${MARKER}\n---\nKept.\n`, 'old.md': 'Old.' });
    await installCodexSkills(plugin, home);
    await mkdir(join(home, 'skills', 'arc-mine'), { recursive: true });
    await writeFile(join(home, 'skills', 'arc-mine', 'SKILL.md'), '---\nname: arc-mine\n---\nThe person wrote this.\n');
    await mkdir(join(home, 'skills', 'their-own'), { recursive: true });
    await writeFile(join(home, 'skills', 'their-own', 'SKILL.md'), '---\nname: their-own\n---\nTheirs.\n');
    await rm(join(plugin, 'skills', 'arc-gone'), { recursive: true }); await rm(join(plugin, 'skills', 'arc-kept', 'old.md'));
    expect(await installCodexSkills(plugin, home)).toBe(true);
    expect(await installed()).toEqual(['arc-kept', 'arc-mine', 'their-own']);
    expect(await readdir(join(home, 'skills', 'arc-kept'))).toEqual(['SKILL.md']);
    expect(await readFile(join(home, 'skills', 'arc-mine', 'SKILL.md'), 'utf8')).toContain('The person wrote this.');
  });

  it('leaves a person\'s own arc- folder without the marker alone even when the library has that name', async () => {
    await mkdir(join(home, 'skills', 'arc-clash'), { recursive: true });
    await writeFile(join(home, 'skills', 'arc-clash', 'SKILL.md'), '---\nname: arc-clash\n---\nMine.\n');
    await skill('arc-clash');
    await installCodexSkills(plugin, home);
    expect(await readFile(join(home, 'skills', 'arc-clash', 'SKILL.md'), 'utf8')).toContain('Mine.');
  });

  it('leaves a missing Codex home alone', async () => {
    await skill('arc-one');
    await rm(home, { recursive: true });
    expect(await installCodexSkills(plugin, home)).toBe(false);
  });
});
