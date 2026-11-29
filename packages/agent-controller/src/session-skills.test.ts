import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { composedSkills, controllerSkills } from './session-skills.js';

it('finds the packaged skills in the Claude Code plugin layout', async () => {
  const skills = await controllerSkills();
  expect(JSON.parse(await readFile(join(skills!, '.claude-plugin', 'plugin.json'), 'utf8')).name).toBe('agent-remote');
  expect(await readFile(join(skills!, 'skills', 'agent-remote', 'SKILL.md'), 'utf8')).toMatch(/^---\nname: agent-remote\n/);
});

it('composes the sessions\' plugin in the state directory, with the package\'s skill, and falls back to the package when it cannot', async () => {
  const state = await mkdtemp(join(tmpdir(), 'composed-skills-'));
  try {
    const composed = await composedSkills(state);
    expect(composed).toEqual({ path: join(state, 'skill-plugin'), library: true });
    expect(await readFile(join(composed!.path, 'skills', 'agent-remote', 'SKILL.md'), 'utf8')).toMatch(/^---\nname: agent-remote\n/);
    await writeFile(join(state, 'file'), 'x');
    expect(await composedSkills(join(state, 'file'))).toEqual({ path: (await controllerSkills())!, library: false });
  } finally { await rm(state, { recursive: true, force: true }); }
});
