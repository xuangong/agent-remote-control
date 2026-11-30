import { posix, win32 } from 'node:path';

/**
 * Removes a Controller from this computer: the plan says what exists and would go, the run does it in an order that cannot leave a
 * Controller running without its files, and the report says what went and what stayed.
 *
 * Contract: everything the module touches is a port. `planUninstall` reads and changes nothing; `runUninstall` removes only the paths of
 * the plan it is given. Only what the Controller wrote goes: the shim only when it carries the installer's marker and names this
 * installation, the runtime only under a prefix the installer made, processes only through what the Controller recorded. A step that
 * fails is reported and the steps that depend on it are skipped, so state and runtime stay while the Controller still runs.
 */
export type UninstallPlatform = 'darwin' | 'linux' | 'win32';
export interface UninstallLocations {
  platform: UninstallPlatform;
  /** The Controller's state directory: credentials, pairing, history, the Claude plugin it composes. */
  stateDir: string;
  /** Where the installer put the command. */
  binDir: string;
  /** Where the installer put `packages` and `native`; absent when this run cannot tell. */
  prefix?: string;
  /** The Codex home that holds the skills the Controller placed. */
  codexHome: string;
}
export interface FileSystemPort {
  exists(path: string): Promise<boolean>;
  read(path: string): Promise<string | undefined>;
  list(path: string): Promise<string[]>;
  /** Removes a file or a directory with its contents; a missing path is not an error. */
  remove(path: string): Promise<void>;
  /** Removes a directory only when it is empty. */
  removeIfEmpty(path: string): Promise<boolean>;
}
export interface OwnedProcess { label: string; pid: number; kind: 'opencode-server' | 'codex-daemon' }
export interface UninstallPorts {
  fs: FileSystemPort;
  /** The login startup entry (launchd plist, systemd unit or Windows Startup file); `disable` turns it off and stops what it runs. */
  autostart?: { files(): Promise<string[]>; disable(): Promise<void> };
  /** The Controller daemon this state directory records. */
  controller: { pid(): Promise<number | undefined>; stop(): Promise<void> };
  /** Processes the Controller started and recorded: never found by name. */
  owned: { list(): Promise<OwnedProcess[]>; stop(process: OwnedProcess): Promise<void> };
  /** The skill folders in the Codex home: those the Controller wrote, and look-alikes it did not. */
  skills(codexHome: string): Promise<{ written: string[]; foreign: string[] }>;
  relay: {
    /** The Relay this computer is paired with, when it is. */
    server(): Promise<string | undefined>;
    /** Tells the Relay on a connection of its own, with the saved credential; the time it recorded. */
    notify(): Promise<{ uninstalledAt: number }>;
  };
}

/** The installer writes this line into every command it makes. */
export const SHIM_MARKER = 'Managed by Agent Remote Controller';

export type PlanStepId = 'autostart' | 'controller' | 'owned' | 'relay' | 'skills' | 'shim' | 'runtime' | 'state';
export interface PlanStep { id: PlanStepId; action: 'stop' | 'notify' | 'remove'; title: string; paths: string[]; processes?: OwnedProcess[] }
export interface UninstallPlan { locations: UninstallLocations; keepData: boolean; steps: PlanStep[]; kept: Array<{ title: string; paths: string[] }> }

const pathsFor = (platform: UninstallPlatform) => platform === 'win32' ? win32 : posix;

/** The directory the installer made when the launcher or the command shim names a package inside it, so no default location is ever guessed. */
export function prefixFromLauncher(path: string | undefined): string | undefined {
  if (!path) return undefined;
  return /^(.+?)[\\/]packages[\\/][^\\/]+[\\/]node_modules[\\/]@orchardworks[\\/]agent-remote-controller[\\/]dist[\\/]launcher\.js$/.exec(path)?.[1];
}

/** A shim belongs to this installation when it carries the installer's marker and names this state directory or a package under this prefix. */
function namesInstallation(text: string, locations: UninstallLocations): boolean {
  const mentions = (value: string) => [value, JSON.stringify(value).slice(1, -1), value.replace(/\\/g, '/')].some(form => text.includes(form));
  return mentions(locations.stateDir) || (locations.prefix !== undefined && mentions(locations.prefix));
}

/** The installer's command files in the bin directory that belong to this installation; a file it did not make, or made for another one, stays. */
async function shimPaths(locations: UninstallLocations, fs: FileSystemPort): Promise<string[]> {
  const at = pathsFor(locations.platform);
  const read = async (name: string) => { const path = at.join(locations.binDir, name); return { path, text: await fs.read(path) }; };
  const owned = (shim: { text: string | undefined }) => shim.text !== undefined && shim.text.includes(SHIM_MARKER) && namesInstallation(shim.text, locations);
  if (locations.platform !== 'win32') { const shim = await read('agent-remote-controller'); return owned(shim) ? [shim.path] : []; }
  // On Windows the .cjs holds the settings and the .cmd and .ps1 only start it.
  const script = await read('agent-remote-controller.cjs');
  if (!owned(script)) return [];
  const found = [script.path];
  for (const name of ['agent-remote-controller.cmd', 'agent-remote-controller.ps1']) {
    const starter = await read(name);
    if (starter.text?.includes('agent-remote-controller.cjs')) found.push(starter.path);
  }
  return found;
}

export async function planUninstall(locations: UninstallLocations, options: { keepData: boolean }, ports: UninstallPorts): Promise<UninstallPlan> {
  const { fs } = ports, at = pathsFor(locations.platform);
  const steps: PlanStep[] = [], kept: UninstallPlan['kept'] = [];
  const autostart = ports.autostart ? await ports.autostart.files() : [];
  const existing = async (paths: string[]) => { const present: string[] = []; for (const path of paths) if (await fs.exists(path)) present.push(path); return present; };
  const server = await ports.relay.server();
  const pid = await ports.controller.pid(), owned = await ports.owned.list();
  const autostartFiles = await existing(autostart);
  if (ports.autostart) steps.push({ id: 'autostart', action: 'remove', title: 'Login startup entry', paths: autostartFiles });
  if (pid !== undefined) steps.push({ id: 'controller', action: 'stop', title: `Stop the Controller (pid ${pid})`, paths: [] });
  if (owned.length) steps.push({ id: 'owned', action: 'stop', title: 'Stop the processes the Controller started', paths: [], processes: owned });
  if (server) steps.push({ id: 'relay', action: 'notify', title: `Tell the Relay at ${server} this computer was uninstalled`, paths: [] });
  const skills = await ports.skills(locations.codexHome);
  if (skills.written.length) steps.push({ id: 'skills', action: 'remove', title: 'Skills the Controller placed in the Codex home', paths: skills.written });
  const shims = await shimPaths(locations, fs);
  if (shims.length) steps.push({ id: 'shim', action: 'remove', title: 'The agent-remote-controller command', paths: shims });
  if (locations.prefix) {
    const runtime = await existing([at.join(locations.prefix, 'packages'), at.join(locations.prefix, 'native')]);
    if (runtime.length) steps.push({ id: 'runtime', action: 'remove', title: 'The installed Controller runtime', paths: runtime });
  }
  if (options.keepData) kept.push({ title: 'State directory (credentials, pairing, history), kept by --keep-data', paths: [locations.stateDir] });
  else if (await fs.exists(locations.stateDir)) steps.push({ id: 'state', action: 'remove', title: 'State directory (credentials, pairing, history)', paths: [locations.stateDir] });
  if (skills.foreign.length) kept.push({ title: 'Skill folders you wrote, left alone', paths: skills.foreign });
  kept.push({ title: 'Your own Claude and Codex sessions, settings and logins', paths: [at.join(at.dirname(locations.codexHome), '.claude'), locations.codexHome] });
  if (locations.platform !== 'win32') kept.push({ title: 'A shared Codex daemon, which native Codex owns and the Controller does not record', paths: [] });
  return { locations, keepData: options.keepData, steps, kept };
}

export function formatPlan(plan: UninstallPlan): string {
  const lines = ['This will uninstall the Controller on this computer:'];
  for (const step of plan.steps) {
    lines.push(`  - ${step.title}`);
    for (const path of step.paths) lines.push(`      ${path}`);
    for (const process of step.processes ?? []) lines.push(`      ${process.label} (pid ${process.pid})`);
  }
  lines.push('It will leave:');
  for (const item of plan.kept) { lines.push(`  - ${item.title}`); for (const path of item.paths) lines.push(`      ${path}`); }
  return `${lines.join('\n')}\n`;
}

export interface UninstallReport { removed: string[]; left: string[]; warnings: string[]; failures: string[]; relayRecordedAt?: number }
export const reportFailed = (report: UninstallReport) => report.failures.length > 0;

export async function runUninstall(plan: UninstallPlan, ports: UninstallPorts, note: (line: string) => void = () => undefined): Promise<UninstallReport> {
  const report: UninstallReport = { removed: [], left: [], warnings: [], failures: [] };
  const has = (id: PlanStepId) => plan.steps.find(step => step.id === id);
  const attempt = async (what: string, action: () => Promise<void>) => { try { await action(); return true; } catch (error) { report.failures.push(`${what}: ${error instanceof Error ? error.message : String(error)}`); return false; } };
  let stopped = true;
  const autostart = has('autostart');
  if (autostart && ports.autostart) {
    if (await attempt('Login startup could not be turned off', () => ports.autostart!.disable())) report.removed.push(...(autostart.paths.length ? autostart.paths : ['Login startup entry (none was installed)']));
    else stopped = false;
  }
  if (has('controller') && await attempt('The Controller could not be stopped', () => ports.controller.stop())) report.removed.push('Stopped the Controller');
  else if (has('controller')) stopped = false;
  for (const process of has('owned')?.processes ?? []) {
    if (await attempt(`${process.label} (pid ${process.pid}) could not be stopped`, () => ports.owned.stop(process))) report.removed.push(`Stopped ${process.label} (pid ${process.pid})`);
    else stopped = false;
  }
  if (!stopped) {
    report.left.push(...plan.steps.filter(step => ['skills', 'shim', 'runtime', 'state'].includes(step.id)).flatMap(step => step.paths));
    report.warnings.push('Something it must stop is still running, so nothing else was removed. Stop it, then run uninstall again.');
    return finish(plan, report);
  }
  if (has('relay')) {
    try { const { uninstalledAt } = await ports.relay.notify(); report.relayRecordedAt = uninstalledAt; note('The Relay recorded this computer as uninstalled.'); }
    catch (error) {
      report.warnings.push(`The Relay was not told (${error instanceof Error ? error.message : String(error)}). The website will show this computer as offline, not uninstalled, until you remove it there.`);
    }
  }
  for (const id of ['skills', 'shim', 'runtime', 'state'] as const) {
    const step = has(id);
    if (!step) continue;
    for (const path of step.paths) {
      if (await attempt(`Could not remove ${path}`, () => ports.fs.remove(path))) report.removed.push(path); else report.left.push(path);
    }
  }
  // The directories the installer made around what it removed go too, when nothing else is in them.
  const { locations } = plan, at = pathsFor(locations.platform);
  const stateParent = at.dirname(locations.stateDir);
  const tidy = [locations.prefix, plan.keepData || at.basename(stateParent) !== '.agent-remote-control' ? undefined : stateParent];
  for (const directory of tidy) if (directory && await ports.fs.removeIfEmpty(directory).catch(() => false)) report.removed.push(directory);
  return finish(plan, report);
}

function finish(plan: UninstallPlan, report: UninstallReport): UninstallReport {
  for (const item of plan.kept) report.left.push(...(item.paths.length ? item.paths : [item.title]));
  return report;
}

export function formatReport(report: UninstallReport): string {
  const lines: string[] = [];
  lines.push('Removed:', ...(report.removed.length ? report.removed.map(item => `  ${item}`) : ['  nothing']));
  lines.push('Left:', ...(report.left.length ? report.left.map(item => `  ${item}`) : ['  nothing']));
  for (const warning of report.warnings) lines.push(`Warning: ${warning}`);
  for (const failure of report.failures) lines.push(`Failed: ${failure}`);
  return `${lines.join('\n')}\n`;
}
