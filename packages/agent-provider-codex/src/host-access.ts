import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { AgentSessionHostAccess } from '@orchardworks/agent-provider-sdk';

/** The permission profile a Host-imposed sandbox runs under when its commands must reach Host sockets. */
export const HOST_ACCESS_PROFILE = 'agent-remote';
/** The first Codex release whose managed network proxy was verified to allow exactly the listed sockets. */
const SOCKET_PROFILE_VERSION = [0, 166, 0] as const;

// These flags affect this thread alone. A read-only sandbox also covers native file edits.
export function executionConfig(role?: 'coordinate' | 'report') {
  return role ? { 'features.shell_tool': false, 'features.multi_agent': false, 'features.sleep_tool': false,
    ...(role === 'report' ? { 'features.apps': false, web_search: 'disabled', mcp_servers: {} } : {}) } : {};
}

type Access = 'read_only' | undefined;

/**
 * Read-only sessions take the read-only sandbox; restricted Hosts otherwise confine writes to the workspace. A new YOLO
 * session on a Host that leaves permissions to the owner never asks and runs without a sandbox.
 */
export function sandboxParams(access: Access, restrictedNative: boolean, yolo = false) {
  if (access === 'read_only') return { sandbox: 'read-only', approvalPolicy: 'never' } as const;
  if (restrictedNative) return { sandbox: 'workspace-write', approvalPolicy: 'never' } as const;
  return yolo ? { sandbox: 'danger-full-access', approvalPolicy: 'never' } as const : {};
}

/**
 * The thread parameters and configuration overrides that give a thread's shell commands the Host's access.
 *
 * Variables reach commands through shell_environment_policy.set, which Codex applies after its default exclusions.
 * With network disabled, Seatbelt denies every Unix socket. The only per-path allowance a thread can carry is the
 * managed network proxy's: a profile with network enabled, whose direct connections stay denied and whose proxy allows
 * no domain. Without the network_proxy feature the same profile would open the internet, so it is used only where the
 * Host imposes the sandbox, on versions and platforms verified to honor it. The sandbox parameter would override the
 * profile, so the profile replaces it. A sandbox from the user's own configuration is left unchanged.
 */
export function codexHostAccess(hostAccess: AgentSessionHostAccess | undefined, access: Access, restrictedNative: boolean, initialization: unknown, yolo = false) {
  const params = sandboxParams(access, restrictedNative, yolo);
  if (!hostAccess) return { params, config: {} };
  const config: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(hostAccess.environment)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error('Invalid Host environment variable name.');
    config[`shell_environment_policy.set.${name}`] = value;
  }
  // Without a sandbox every socket is reachable already.
  if (!('sandbox' in params) || params.sandbox === 'danger-full-access' || !hostAccess.unixSockets.length || !socketProfileSupported(initialization)) return { params, config };
  config['features.network_proxy'] = true;
  config[`permissions.${HOST_ACCESS_PROFILE}`] = { extends: params.sandbox === 'read-only' ? ':read-only' : ':workspace',
    network: { enabled: true, unix_sockets: Object.fromEntries(hostAccess.unixSockets.map(path => [path, 'allow'])) } };
  config.default_permissions = HOST_ACCESS_PROFILE;
  return { params: { approvalPolicy: params.approvalPolicy }, config };
}

function socketProfileSupported(initialization: unknown): boolean {
  if (!initialization || typeof initialization !== 'object') return false;
  const { userAgent, platformOs } = initialization as { userAgent?: unknown; platformOs?: unknown };
  const match = typeof userAgent === 'string' ? /^[^/\s]+\/(\d+)\.(\d+)\.(\d+)/.exec(userAgent) : null;
  if (platformOs !== 'macos' || !match) return false;
  const version = match.slice(1, 4).map(Number);
  for (const [index, minimum] of SOCKET_PROFILE_VERSION.entries()) {
    if (version[index] !== minimum) return version[index]! > minimum;
  }
  return true;
}

const RETIRED_SKILLS = ['agent-remote-sessions'];
/** Folders of the account's skill library start with this prefix and carry the marker in their SKILL.md; no other folder is ever changed or removed. */
const LIBRARY_PREFIX = 'arc-';
const LIBRARY_MARKER = 'arc-managed: true';
const readText = (path: string) => readFile(path, 'utf8').catch(() => undefined);

async function listFiles(directory: string, prefix = ''): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
    if (entry.isDirectory()) files.push(...await listFiles(join(directory, entry.name), `${prefix}${entry.name}/`));
    else if (entry.isFile()) files.push(`${prefix}${entry.name}`);
  }
  return files;
}
async function writeIfDifferent(target: string, contents: string): Promise<boolean> {
  if (await readText(target) === contents) return false;
  await mkdir(dirname(target), { recursive: true });
  const temporary = `${target}.${process.pid}.tmp`;
  await writeFile(temporary, contents, { mode: 0o644 });
  await rename(temporary, target);
  return true;
}

/**
 * Codex has no skills per thread, so Host skills go to the Codex home, where the user's own sessions see them too.
 * The Controller's own skills copy their SKILL.md. The account's library skills (`arc-<name>`) copy every file; one that left the
 * library, or a file that left it, is removed, but only in a folder whose SKILL.md carries the library marker, so a skill the person wrote
 * is never touched. Each file is written only when it differs, through a temporary file. A missing Codex home is left alone.
 * Whether anything changed.
 */
export async function installCodexSkills(skills: string, codexHome: string): Promise<boolean> {
  try { if (!(await stat(codexHome)).isDirectory()) return false; }
  catch { return false; }
  let changed = false;
  // A skill the Controller renamed goes, if the Controller wrote it.
  for (const retired of RETIRED_SKILLS) {
    const directory = join(codexHome, 'skills', retired);
    if ((await readText(join(directory, 'SKILL.md')) ?? '').startsWith(`---\nname: ${retired}\n`)) { await rm(directory, { recursive: true, force: true }); changed = true; }
  }
  const wanted = new Set<string>();
  for (const entry of await readdir(join(skills, 'skills'), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const source = join(skills, 'skills', entry.name), target = join(codexHome, 'skills', entry.name);
    if (!entry.name.startsWith(LIBRARY_PREFIX)) { changed = await writeIfDifferent(join(target, 'SKILL.md'), await readFile(join(source, 'SKILL.md'), 'utf8')) || changed; continue; }
    const mine = await readText(join(target, 'SKILL.md'));
    if (mine !== undefined && !mine.includes(LIBRARY_MARKER)) continue;
    wanted.add(entry.name);
    const files = await listFiles(source);
    for (const file of files) changed = await writeIfDifferent(join(target, file), await readFile(join(source, file), 'utf8')) || changed;
    for (const file of await listFiles(target)) if (!files.includes(file)) { await rm(join(target, file), { force: true }); changed = true; }
  }
  for (const entry of await readdir(join(codexHome, 'skills'), { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory() || !entry.name.startsWith(LIBRARY_PREFIX) || wanted.has(entry.name)) continue;
    const directory = join(codexHome, 'skills', entry.name);
    if ((await readText(join(directory, 'SKILL.md')) ?? '').includes(LIBRARY_MARKER)) { await rm(directory, { recursive: true, force: true }); changed = true; }
  }
  return changed;
}

/** The Controller's own skill folders in the Codex home: the one it ships, and the one it retired. */
const CONTROLLER_SKILLS = ['agent-remote', ...RETIRED_SKILLS];

/**
 * The folders of the Codex home's `skills` that `installCodexSkills` wrote, found by the same signs it uses: a Controller skill whose SKILL.md
 * starts with its own name, and an `arc-` folder whose SKILL.md carries the library marker. `foreign` names the `arc-` folders and the
 * Controller-named folders it did not write, which stay. Nothing is changed; the paths are absolute.
 */
export async function findControllerCodexSkills(codexHome: string): Promise<{ written: string[]; foreign: string[] }> {
  const root = join(codexHome, 'skills'), written: string[] = [], foreign: string[] = [];
  for (const entry of await readdir(root, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory()) continue;
    const directory = join(root, entry.name), text = await readText(join(directory, 'SKILL.md')) ?? '';
    if (CONTROLLER_SKILLS.includes(entry.name)) (text.startsWith(`---\nname: ${entry.name}\n`) ? written : foreign).push(directory);
    else if (entry.name.startsWith(LIBRARY_PREFIX)) (text.includes(LIBRARY_MARKER) ? written : foreign).push(directory);
  }
  return { written: written.sort(), foreign: foreign.sort() };
}
