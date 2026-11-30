import { createInterface } from 'node:readline/promises';
import { readFile, readdir, rm, rmdir, stat } from 'node:fs/promises';
import { homedir, hostname } from 'node:os';
import { join, posix, win32 } from 'node:path';
import { findControllerCodexSkills } from '@orchardworks/agent-provider-codex';
import { createAgentRemoteRelay, createRemoteHostUplinkClient, type RemoteHostUplinkClientOptions } from '@orchardworks/agent-session-runtime';
import type { ControllerIdentity, HostEnvironment } from '@orchardworks/agent-remote-protocol';
import { CliError, EXIT_FAILED, EXIT_OK, EXIT_USAGE } from './command-output.js';
import { resolveHostConnection, resolveHostEnvironment, saveIssuedCredential, type HostConnection } from './connection-config.js';
import { formatPlan, formatReport, planUninstall, prefixFromLauncher, reportFailed, runUninstall, SHIM_MARKER, type FileSystemPort, type OwnedProcess, type UninstallLocations, type UninstallPlatform, type UninstallPorts } from './uninstall.js';
import { uplinkUrl } from './uplink-url.js';

const USAGE = 'Usage: agent-remote-controller uninstall [--keep-data] [--yes] [--bin-dir DIR] [--prefix DIR]\n';

export interface UninstallOptions { keepData: boolean; yes: boolean; binDir?: string; prefix?: string }

export function parseUninstallArguments(args: string[]): UninstallOptions | 'help' {
  const options: UninstallOptions = { keepData: false, yes: false };
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === '--keep-data') options.keepData = true;
    else if (arg === '--yes' || arg === '-y') options.yes = true;
    else if (arg === '--help' || arg === '-h') return 'help';
    else if (arg === '--bin-dir' || arg === '--prefix') {
      const value = args[++index];
      if (!value || value.startsWith('--')) throw new CliError('invalid_request', `Missing value for ${arg}.`);
      if (arg === '--bin-dir') options.binDir = value; else options.prefix = value;
    } else throw new CliError('invalid_request', `Unknown option ${arg}. ${USAGE.trim()}`);
  }
  return options;
}

export interface UninstallEnvironment {
  platform: NodeJS.Platform; env: NodeJS.ProcessEnv; home: string; stateDir: string;
  /** The shim in the bin directory names the prefix when the launcher does not. */
  readShim?(binDir: string): Promise<string | undefined>;
}

/** Where the installer and the Controller put things on this computer; no default location is guessed for the runtime. */
export async function uninstallLocations(options: UninstallOptions, context: UninstallEnvironment): Promise<UninstallLocations> {
  const { platform, env, home } = context;
  if (platform !== 'darwin' && platform !== 'linux' && platform !== 'win32') throw new CliError('unsupported_platform', 'Uninstall supports macOS, Linux and Windows.');
  const at = platform === 'win32' ? win32 : posix;
  let prefix = options.prefix ?? prefixFromLauncher(env.AGENT_HOST_LAUNCHER) ?? env.AGENT_CONTROLLER_INSTALL_DIR;
  const localAppData = env.LOCALAPPDATA ?? at.join(home, 'AppData', 'Local');
  const binDir = options.binDir ?? env.AGENT_CONTROLLER_BIN_DIR ?? (platform === 'win32' ? at.join(prefix ?? at.join(localAppData, 'agent-remote-controller'), 'bin') : at.join(home, '.local', 'bin'));
  if (!prefix) {
    const shim = await context.readShim?.(binDir);
    const launcher = shim && /['"]([^'"\n]*[\\/]packages[\\/][^'"\n]*[\\/]dist[\\/]launcher\.js)['"]/.exec(shim.replace(/\\\\/g, '\\'))?.[1];
    if (shim?.includes(SHIM_MARKER)) prefix = prefixFromLauncher(launcher || undefined);
  }
  const saved = await resolveHostEnvironment(context.stateDir, env).catch(() => env);
  const codexHome = saved.AGENT_REMOTE_CODEX_HOME ?? saved.CODEX_HOME ?? at.join(home, '.codex');
  return { platform, stateDir: context.stateDir, binDir, ...(prefix ? { prefix } : {}), codexHome };
}

export interface UninstallCommandContext extends UninstallEnvironment {
  tty: boolean;
  write(text: string): void;
  ask(question: string): Promise<string>;
  /** The real ports for these locations; tests give their own. */
  ports(locations: UninstallLocations): UninstallPorts;
}

/** The command: the plan, the confirmation, the run, the report. Exit 0 done, 1 something stayed that should have gone, 2 refused or wrong usage. */
export async function runUninstallCommand(args: string[], context: UninstallCommandContext): Promise<number> {
  const options = parseUninstallArguments(args);
  if (options === 'help') { context.write(`${USAGE}\nRemoves this computer's Controller: it tells the Relay the computer was uninstalled, stops the Controller and what it started, turns off login startup, and removes the skills it placed in the Codex home, the command, the installed runtime and, unless --keep-data, its state (credentials, pairing, history). Your own Claude and Codex sessions and settings stay.\n  --keep-data   Keep the state directory\n  --yes         Do not ask for confirmation (required without a terminal)\n  --bin-dir     Where the installer put the command (default ~/.local/bin)\n  --prefix      Where the installer put the runtime (default: the running installation)\n`); return EXIT_OK; }
  const locations = await uninstallLocations(options, context);
  const ports = context.ports(locations);
  const plan = await planUninstall(locations, { keepData: options.keepData }, ports);
  context.write(formatPlan(plan));
  if (!options.yes) {
    if (!context.tty) { context.write('Nothing was changed. Run it in a terminal to confirm, or add --yes.\n'); return EXIT_USAGE; }
    const answer = (await context.ask('Uninstall? [y/N] ')).trim().toLowerCase();
    if (answer !== 'y' && answer !== 'yes') { context.write('Nothing was changed.\n'); return EXIT_OK; }
  }
  const report = await runUninstall(plan, ports, line => context.write(`${line}\n`));
  context.write(formatReport(report));
  return reportFailed(report) ? EXIT_FAILED : EXIT_OK;
}

/** The real file system for the plan and the run. */
export const nodeFileSystem: FileSystemPort = {
  exists: async path => stat(path).then(() => true, () => false),
  read: async path => readFile(path, 'utf8').catch(() => undefined),
  list: async path => readdir(path).catch(() => []),
  remove: async path => { await rm(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); },
  removeIfEmpty: async path => rmdir(path).then(() => true, () => false),
};

export interface RelayNoticeOptions {
  connection: HostConnection; installationId: string; name: string; environment?: HostEnvironment; controller?: ControllerIdentity;
  onCredential(credential: string): Promise<void>;
  connect?: RemoteHostUplinkClientOptions['connect'];
  timeoutMs?: number;
  /** How long to wait for the connection to close after the Relay answered. */
  closeWaitMs?: number;
}

/**
 * Tells the Relay this Controller is uninstalled, on a connection of its own that registers with the saved credential. It runs after
 * the Controller stopped, so it cannot replace a live connection or be undone by one reconnecting; it registers no providers.
 */
export async function tellRelayUninstalled(options: RelayNoticeOptions): Promise<{ uninstalledAt: number }> {
  const relay = createAgentRemoteRelay({ providers: [] });
  const client = createRemoteHostUplinkClient({ relay, installationId: options.installationId, name: options.name, providers: [],
    ...(options.environment ? { environment: options.environment } : {}), ...(options.controller ? { controller: options.controller } : {}),
    url: uplinkUrl(options.connection.serverUrl), remoteKey: options.connection.remoteKey, onCredential: options.onCredential,
    resolveSession: () => undefined, control: async () => ({ status: 503, body: JSON.stringify({ error: 'This Controller is being uninstalled.' }) }),
    ...(options.connect ? { connect: options.connect } : {}), registrationTimeoutMs: options.timeoutMs ?? 10_000 });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([client.ready, new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error('the Relay did not answer in time')), options.timeoutMs ?? 10_000); })]);
    return await client.uninstalling();
  } finally {
    clearTimeout(timer);
    await Promise.race([client.close(), new Promise(resolve => setTimeout(resolve, options.closeWaitMs ?? 3000).unref())]);
    await relay.close();
  }
}

export interface RealPortsContext {
  stateDir: string; env: NodeJS.ProcessEnv;
  autostart?: UninstallPorts['autostart'];
  controller: UninstallPorts['controller'];
  owned: UninstallPorts['owned'];
  identity(): Promise<ControllerIdentity | undefined>;
  environment(connection: HostConnection): Promise<HostEnvironment>;
}

/** The ports of a real uninstall: the real file system, the Codex home, the saved connection and the Controller's own processes. */
export function realUninstallPorts(context: RealPortsContext): UninstallPorts {
  const installationFile = join(context.stateDir, 'installation-id');
  return {
    fs: nodeFileSystem,
    ...(context.autostart ? { autostart: context.autostart } : {}),
    controller: context.controller,
    owned: context.owned,
    skills: findControllerCodexSkills,
    relay: {
      server: async () => (await resolveHostConnection(context.stateDir, {}).catch(() => undefined))?.serverUrl,
      async notify() {
        const connection = await resolveHostConnection(context.stateDir, {});
        const installationId = (await readFile(installationFile, 'utf8').catch(() => '')).trim();
        if (!installationId) throw new Error('this computer has no installation id');
        return tellRelayUninstalled({ connection, installationId, name: connection.environment.AGENT_HOST_NAME?.trim() || hostname(),
          environment: await context.environment(connection), ...(await context.identity() ? { controller: (await context.identity())! } : {}),
          onCredential: credential => saveIssuedCredential(context.stateDir, connection, credential) });
      },
    },
  };
}

export const defaultHome = () => homedir();
export type { OwnedProcess, UninstallPlatform };

/** An interactive question on the terminal. */
export async function askOnTerminal(question: string): Promise<string> {
  const lines = createInterface({ input: process.stdin, output: process.stdout });
  try { return await lines.question(question); } finally { lines.close(); }
}
