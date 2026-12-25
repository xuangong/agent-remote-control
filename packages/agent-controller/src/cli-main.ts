import { atomicWriteFile } from '@orchardworks/agent-platform';
import { runWindowCommand } from './window-command.js';
import {runClaudeCommand} from './claude-command.js';
import { confirmEnrollment } from './gateway-device-trust.js';
import { createDaemonMonitor } from './codex-daemon-monitor.js';
import { restartCodexDaemon, supportsCodexDaemonControl } from './codex-daemon-runner.js';
import { controllerIdentity, pruneControllerPackages, refreshInstalledLauncher, requestLauncherRestart } from './controller-update.js';
import { createControllerHealth } from './controller-health.js';
import { readUnknownNativeEvent, resolveAgentProviderBehaviour } from '@orchardworks/agent-provider-sdk';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { appendFileSync, realpathSync } from 'node:fs';
import { chmod, mkdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createConnection, createServer } from 'node:net';
import { homedir, hostname, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAgentHost, type AgentHost, type AgentHostUplinkDiagnostic } from './host.js';
import { detectHostEnvironment } from './environment.js';
import { createHostProviderDiscovery } from './provider-discovery.js';
import { formatLaunchMarker, launchMarkerFor, NATIVE_LAUNCH_SETTING } from './native-processes/launch-marker.js';
import { machineMemoryFacts, machineNativeProcesses, openCodeServers } from './native-processes/platform.js';
import { createHostExecutionPolicy } from './execution-policy.js';
import { createRelayDiagnosticSink } from './relay-diagnostics.js';
import { runDiagnosticsCommand } from './diagnostics-command.js';
import { boundedDiagnosticLine, createDiagnosticLog, DEFAULT_DIAGNOSTIC_LINE_MAX_BYTES, type DiagnosticLog } from './diagnostic-log.js';
import { resolveHostConnection, resolveHostEnvironment, saveIssuedCredential, saveRegisteredConnection, type HostConnection } from './connection-config.js';
import { runCodexCommand } from './codex-command.js';
import { attachOpenCodeSession, runOpenCodeCommand } from './opencode-command.js';
import { serveOpenCodeServerSupervisor } from './opencode-server-supervisor.js';
import { runCopilotCommand } from './copilot-command.js';
import { controllerInstallationSeeds, createCopilotRuntimeStore, useCopilotRuntimeStore } from './copilot-runtime.js';
import { runPiCommand } from './pi-command.js';
import { createLoginStartup, systemdUnavailable } from './platform/services/index.js';
import { autostartEnabled, clearAutostartConnection, prepareAutostartConnection, resolveAutostartConnection } from './autostart-state.js';
import { readWindowsCodexDaemon, serveWindowsCodexDaemon } from './providers.js';
import { spawnWindowsJob } from './platform/processes/windows-job.js';
import { createAgentRemoteRelay, createRemoteHostUplinkClient } from '@orchardworks/agent-session-runtime';
import { configureGatewayProviders } from './gateway-setup.js';
import { runControllerUpdate } from './update-command.js';
import { renderSessionQr } from './share-qr.js';
import { handleSessionCall, listenSessionCalls, sessionCallerEndpoint, SessionCallerStore } from './session-callers.js';
import { SessionRefStore } from './session-refs.js';
import { runSessionCommand } from './session-command.js';
import { sessionTerminal } from './session-terminal.js';
import { runLoginCommand } from './login-command.js';
import { readCredentials, relayRequest } from './relay-client.js';
import { CliError } from './command-output.js';
import { localOwner } from './local-owner.js';
import { ownerKeyAtStartup } from './local-owner-key.js';
import { runHostCommand } from './host-command.js';
import { runRoleCommand } from './role-command.js';
import { runApiCommand } from './api-command.js';
import { relayCall } from './command-client.js';
import { uplinkUrl } from './uplink-url.js';
import { askOnTerminal, realUninstallPorts, runUninstallCommand } from './cli-uninstall.js';
import { openCodeServerLocation, openCodeServerOwners, OpenCodeServerError, readOpenCodeServerPreference, writeOpenCodeServerPreference } from './opencode-server-state.js';
import { openCodeServerCommand } from './opencode-server.js';
import { composedSkills, controllerSkills } from './session-skills.js';

interface DaemonState { launcherPid?: number; pid: number; token: string; socket: string; startedAt: string; supervisor?: 'launchd' | 'systemd' | 'windows' }
const args = process.argv.slice(2);
const command = args[0] ?? 'help';
const stateDir = resolve(process.env.AGENT_HOST_STATE_DIR ?? join(homedir(), '.agent-remote-control', 'agent-host'));
const stateFile = join(stateDir, 'daemon.json');
const installationFile = join(stateDir, 'installation-id');
const daemonLogFile = join(stateDir, 'agent-host.log');
// Copilot's native runtime lives in the state directory; once it is ready, discovery looks again instead of waiting a minute.
let copilotRuntimeReady = () => {};
useCopilotRuntimeStore(createCopilotRuntimeStore({ directory: join(stateDir, 'copilot-runtime'), onReady: () => copilotRuntimeReady(),
  seeds: () => controllerInstallationSeeds(stateDir, [process.env.AGENT_HOST_LAUNCHER, fileURLToPath(new URL('./cli.js', import.meta.url))]) }));

export async function runCli(): Promise<void> {
  await main();
}

async function main(): Promise<void> {
  if (command === '--version') { const identity = await controllerIdentity(import.meta.url); if (!identity) throw new Error('Controller build identity is unavailable.'); process.stdout.write(`${identity.version} ${identity.revision}\n`); }
  else if (command === 'help' || command === '--help' || command === '-h') help();
  else if (command === '--skill') {
    const skills = await controllerSkills();
    if (!skills) throw new Error('The agent-remote skill is missing from this installation.');
    process.stdout.write(await readFile(join(skills, 'skills', 'agent-remote', 'SKILL.md'), 'utf8'));
  }
  else if (command === 'codex') process.exitCode = await runCodexCommand(args.slice(1), stateDir, process.env);
  else if (command === 'claude') process.exitCode = await runClaudeCommand(args.slice(1), stateDir, process.env);
  else if (command === 'opencode') process.exitCode = await runOpenCodeCommand(args.slice(1), stateDir, process.env);
  else if (command === 'pi') process.exitCode = await runPiCommand(args.slice(1), stateDir, process.env);
  else if (command === 'copilot') process.exitCode = await runCopilotCommand(args.slice(1), stateDir, process.env);
  else if (command === 'window') process.exitCode = await runWindowCommand(args.slice(1), () => readCredentials(stateDir));
  else if (command === 'diagnostics') await runDiagnosticsCommand(args.slice(1), stateDir, text => { process.stdout.write(text); });
  else if (command === 'foreground') await serve(false);
  else if (command === '_serve') await serve(true);
  else if (command === '_login') { if (await autostartEnabled(stateDir)) await start(); }
  else if (command === '_opencode-server') {
    if (args.length !== 2 || !args[1]) throw new Error('Invalid OpenCode server supervisor invocation.');
    await serveOpenCodeServerSupervisor(args[1], process.env);
  }
  else if (command === '_codex-daemon') {
    if (process.platform !== 'win32' || !args[1] || !args[2]) throw new Error('Invalid Windows Codex daemon invocation.');
    await serveWindowsCodexDaemon(args[1], args[2], spawnWindowsJob);
  }
  else if (command === 'start') await start();
  else if (command === 'update') await runControllerUpdate(args.slice(1), {
    call: async payload => request(await requiredState(), payload), print: text => { process.stdout.write(text); },
  });
  else if (command === 'owner-key-check') {
    const anchor = await ownerKeyAtStartup(stateDir);
    if (!anchor.key || !anchor.fingerprint) throw new Error('Owner key missing, invalid or changed. Restore the reviewed public file and restart before updating.');
    if (args.length !== 2 || args[1] !== anchor.fingerprint) throw new Error('Expected the approved owner public key SHA-256 fingerprint.');
    process.stdout.write(JSON.stringify({ configured: true, fingerprint: anchor.fingerprint }) + '\n');
  }
  else if (command === 'status') await status();
  else if (command === 'stop') await stop();
  else if (command === 'autostart') await autostart(args[1] ?? 'status');
  else if (command === 'uninstall') process.exitCode = await uninstall();
  else if (command === 'pair') await pair();
  else if (command === 'session') process.exitCode = await runSessionCommand(args.slice(1), process.env, text => { process.stdout.write(text); }, {
    management: managementAccess, credentials: () => readCredentials(stateDir), attach: attachSession, qr: async url => { process.stderr.write(await renderSessionQr(url)); }, terminal: sessionTerminal() });
  else if (command === 'api') process.exitCode = await runApiCommand(args.slice(1), () => readCredentials(stateDir), text => { process.stdout.write(text); });
  else if (command === 'role') process.exitCode = await runRoleCommand(args.slice(1), process.env, text => { process.stdout.write(text); });
  else if (command === 'host') process.exitCode = await runHostCommand(args.slice(1), process.env, text => { process.stdout.write(text); }, managementAccess, undefined, () => readCredentials(stateDir));
  else if (command === 'login' || command === 'logout') process.exitCode = await runLoginCommand(command, args.slice(1), { stateDir, write: text => { process.stdout.write(text); },
    pairedServer: async () => (await resolveHostConnection(stateDir, process.env).catch(() => undefined))?.serverUrl });
  else throw new Error(`Unknown command: ${command}. Run agent-remote-controller --help.`);
}

/** Opens a session's native CLI in this terminal: Claude and Copilot take control from other clients, Codex and OpenCode share it, pi opens the session file. */
async function attachSession(providerId: string, nativeSessionId: string, takeOver: boolean): Promise<number> {
  if (nativeSessionId.startsWith('-')) throw new CliError('invalid_request', 'The session ID is invalid.');
  const take = takeOver ? ['--take-over'] : [];
  if (providerId === 'claude') return runClaudeCommand(['--resume', nativeSessionId, ...take], stateDir, process.env);
  if (providerId === 'copilot') return runCopilotCommand([`--resume=${nativeSessionId}`, ...take], stateDir, process.env);
  if (takeOver) throw new CliError('unsupported_command', `${providerId} shares control of its sessions, so there is nothing to take over.`);
  if (providerId === 'pi') return runPiCommand(['--session', nativeSessionId], stateDir, process.env);
  if (providerId === 'codex') return runCodexCommand(['resume', nativeSessionId], stateDir, process.env);
  if (providerId === 'opencode') return attachOpenCodeSession(nativeSessionId, stateDir, process.env);
  throw new CliError('unsupported_command', `${providerId} sessions cannot be opened in a terminal.`);
}

function help(): void {
  process.stdout.write(`Usage: agent-remote-controller <command> [options]\n\nResources (JSON output; exit 0 done, 1 failed, 2 wrong usage, 3 outcome unknown):\n  session     List, read, create and drive sessions on any of your Hosts (session --help)\n  role        In a session's shell: what its bot role lets it do (role --help)\n  host        Read and manage your Hosts: providers, workspaces, tunnel, previews, updates (host --help)\n  window      Arrange sessions in a Window workspace (window --help)\n  api         Any website request as the signed-in user, for what the commands above do not cover (api --help)\n  login [--server URL] [--no-browser] | login status | logout\n              Let this command line act as you through the Relay, approved in your browser\n  --skill     Print the agent-remote skill, the manual for agents using these commands\n\nThis computer's Controller (works while the Relay is unreachable):\n  start       Start the daemon; Login startup defaults on with the platform login manager\n  status      Report process and uplink state\n  stop        Stop the daemon and release its resources; retain login startup\n  foreground  Run in the foreground\n  pair        Replace the uplink key/URL without restarting sessions\n  autostart enable|disable|status  Manage login startup (crash recovery on macOS/Linux)\n  uninstall [--keep-data] [--yes]  Remove this computer's Controller and tell the Relay, so the website says uninstalled\n  owner-key-check SHA256  Verify the durable owner public key before installing or rotating a Controller\n  update --check [--version X.Y.Z]  Check a running Controller for compatible updates\n  update --version X.Y.Z --yes [--clean]  Safely update the running Controller\n  diagnostics [--paths] [--source controller|server|daemon|all] [--since ISO] [--limit 1..1000]\n              Read local Controller, Server and Codex daemon diagnostic logs\n\nNative CLIs with this Controller's configuration (open a session with session attach):\n  codex [args...]  Run native Codex with the configured shared socket and LC_ALL=C\n  codex daemon start|restart|stop|status  Manage the matching shared Codex daemon\n  claude [args...]  Run native Claude Code with the configured executable and profile\n  copilot [args...]  Run native Copilot with the configured executable and profile\n  pi [args...]  Run native pi with the configured executable and profile\n  opencode [args...]  Attach to the configured OpenCode server or run native commands\n  opencode server start|stop|restart|status  Manage the local authenticated OpenCode server\n  opencode callbacks setup <private-directory>  Create explicit native plugin configuration for Ask\n\nOptions are supplied through AGENT_HOST_SERVER, AGENT_HOST_REMOTE_KEY, AGENT_HOST_PROVIDERS,\nAGENT_HOST_CODEX, AGENT_HOST_CODEX_CONNECTION, AGENT_HOST_CODEX_AUTO_START, AGENT_HOST_CODEX_SOCKET, AGENT_HOST_CODEX_TRUST_SHARED, AGENT_HOST_CLAUDE, AGENT_HOST_CLAUDE_HOME, AGENT_HOST_COPILOT, AGENT_HOST_COPILOT_HOME, AGENT_HOST_PI, AGENT_HOST_PI_HOME,\nAGENT_HOST_OPENCODE (native CLI), AGENT_HOST_OPENCODE_URL, AGENT_HOST_OPENCODE_AUTO_START, AGENT_HOST_OPENCODE_TRUST_SHARED, AGENT_HOST_OPENCODE_USERNAME, AGENT_HOST_OPENCODE_PASSWORD, AGENT_HOST_OPENCODE_CALLBACK_CONFIG,\nAGENT_HOST_VSCODE (VS Code CLI executable), AGENT_HOST_VSCODE_DISCONNECT_TIMEOUT_MS (default 300000), AGENT_HOST_WORKSPACE, AGENT_HOST_ALLOWED_WORKSPACE_ROOTS (JSON paths), AGENT_HOST_NAME, and AGENT_HOST_STATE_DIR.\nAGENT_HOST_SESSION_BIN (absolute directory) goes first on the PATH of session commands; AGENT_HOST_CODEX_USER_SKILLS=0 leaves the Codex home's skills alone. AGENT_REMOTE_CODEX_EXECUTABLE,\nAGENT_REMOTE_CODEX_HOME, and AGENT_REMOTE_WORKSPACE remain supported. Keys are never accepted\non the command line. Providers are detected automatically at startup and once per minute. Disable individual providers in website Settings. AGENT_HOST_PROVIDERS only selects Gateway initialization targets; it does not restrict automatic discovery.\nAccepted connection settings are saved privately for later starts without environment settings.\nSet AGENT_HOST_SERVER to your Relay URL (for example https://agents.example.com).\nThe first pairing requires that URL and AGENT_HOST_REMOTE_KEY; no Relay is selected by default.\nThe workspace defaults to the launch directory; remote permission controls support trusted shared Codex and supported Claude modes.\nAGENT_HOST_TRUSTED_FULL_CONTROL=1 locally opts out of workspace and native sandbox defaults.\nCodex Controller sessions use the shared daemon; legacy AGENT_HOST_CODEX_CONNECTION=private is ignored.\nWindows, macOS and Linux check/start the local shared Codex daemon by default during Host startup without restarting an existing daemon. AGENT_HOST_CODEX_AUTO_START=0 opts out for non-Gateway shared homes; custom sockets keep their external lifecycle owner.\nShared Codex uses daemon permissions by default (AGENT_HOST_CODEX_TRUST_SHARED=1); start it with codex daemon start.\nAGENT_HOST_CODEX_SOCKET optionally selects an absolute local socket path.\nAGENT_HOST_CODEX_NOFILE sets the Unix Codex daemon soft file limit on start/restart (default 8192; unsupported on Windows).\nOpenCode checks/starts an authenticated local server by default (http://127.0.0.1:4096). Controller updates and detach preserve its work.\nExisting healthy servers are reused without lifecycle ownership. Custom URLs remain external unless a local endpoint explicitly sets AGENT_HOST_OPENCODE_AUTO_START=1. Set it to 0 to disable auto-start; opencode server stop also persists that preference.\nOpenCode trusts the existing server policy by default; AGENT_HOST_OPENCODE_TRUST_SHARED=0 rejects connection unless trusted full control is enabled.\nA workspace check does not isolate the filesystem; Copilot has no enforced native sandbox.\nSet server and key together to replace a connection. A rejected key requires pairing again, then running pair.\nOn macOS/Linux/Windows, stop stops the managed job without disabling future login startup.\nWindows uses the current user Startup folder; shared Codex uses a managed authenticated local WebSocket.\nWindows managed VS Code tunnels require code-tunnel.exe and Windows PowerShell.\nLinux requires an accessible systemd user manager for autostart; otherwise start runs manually.\nFor Linux startup before login and after logout, ask the administrator to enable user lingering.\nContainers can run foreground under their own restart policy.\nAutostart disable persists; later start runs manually until autostart enable.\nAn already running manual daemon is left running when login startup is enabled.\n`);
}

export function createControllerDiagnosticLog(daemon: boolean, path = daemonLogFile): DiagnosticLog {
  const log = createDiagnosticLog({ path, ...(daemon ? {} : { sink: (line: string) => {
    appendFileSync(path, line, { mode: 0o600 });
    process.stderr.write(line);
  } }) });
  return { ...log, write(line, secrets) {
    let record: Record<string, unknown> = { message: line.trimEnd() };
    try {
      const parsed: unknown = JSON.parse(line);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) record = parsed as Record<string, unknown>;
    } catch { /* Native diagnostic text receives the same source and timestamp envelope. */ }
    const timestamp = record.timestamp ?? record.time;
    const metadata = { source: 'controller',
      timestamp: typeof timestamp === 'string' && Number.isFinite(Date.parse(timestamp)) ? timestamp : new Date().toISOString() };
    let output = JSON.stringify({ ...record, ...metadata });
    if (Buffer.byteLength(output) + 1 > DEFAULT_DIAGNOSTIC_LINE_MAX_BYTES) {
      // Reserve room for JSON escaping so the source and timestamp remain parseable.
      output = JSON.stringify({ ...metadata, message: boundedDiagnosticLine(line, secrets ?? [],
        Math.floor(DEFAULT_DIAGNOSTIC_LINE_MAX_BYTES / 8)).trimEnd(), truncated: true });
    }
    log.write(output, secrets);
  } };
}

async function serve(daemon: boolean): Promise<void> {
  await privateDirectory();
  const diagnosticLog = createControllerDiagnosticLog(daemon);
  const diagnosticSecrets = new Set<string>();
  try {
    await serveConfigured(daemon, diagnosticLog, diagnosticSecrets);
  } catch (error) {
    diagnosticLog?.dispose();
    throw new Error(boundedDiagnosticLine(error instanceof Error ? error.message : String(error), diagnosticSecrets).trimEnd());
  }
}

async function serveConfigured(daemon: boolean, diagnosticLog: DiagnosticLog | undefined, diagnosticSecrets: Set<string>): Promise<void> {
  const writeDiagnostic = (line: string, secrets: Iterable<string> = []) => {
    if (diagnosticLog) diagnosticLog.write(line, secrets);
    else process.stderr.write(daemonDiagnosticLine(line, secrets));
  };
  const supervisor = daemon ? (process.env.AGENT_HOST_SUPERVISOR === 'windows' ? 'windows' : process.env.AGENT_HOST_SUPERVISOR === 'systemd' ? 'systemd'
    : process.env.AGENT_HOST_LAUNCHD === '1' ? 'launchd' : undefined) : undefined;
  const anchor = await ownerKeyAtStartup(stateDir, daemon ? undefined : process.env.AGENT_REMOTE_OWNER_PUBLIC_KEY);
  const launch = supervisor ? await resolveAutostartConnection(stateDir, process.env) : undefined;
  const configuration = launch?.connection ?? await resolveHostConnection(stateDir, process.env);
  const { serverUrl, environment } = configuration;
  const hostEnvironment = await detectHostEnvironment(undefined, environment);
  {
    const existing = await readState();
    if (existing && existing.pid !== process.pid && processAlive(existing.pid))
      throw new Error(`A saved Agent Host process is still alive (pid ${existing.pid}); wait for it to exit before starting another daemon.`);
  }
  const installationId = await installation();
  const token = process.env.AGENT_HOST_MANAGEMENT_TOKEN ?? randomBytes(32).toString('hex');
  diagnosticSecrets.add(configuration.remoteKey); diagnosticSecrets.add(token);
  await enrollHost(configuration, installationId, hostEnvironment, diagnosticSecrets, async hostId => {
    if (configuration.pairingPurpose === 'gateway-setup') {
      const managed = await configureGatewayProviders(stateDir, configuration, hostId, secret => diagnosticSecrets.add(secret));
      Object.assign(environment, managed);
    }
  });
  const executionPolicy = await createHostExecutionPolicy(environment);
  if (executionPolicy) environment.AGENT_HOST_WORKSPACE = executionPolicy.defaultWorkspace;
  let daemonMonitor: ReturnType<typeof createDaemonMonitor> | undefined;
  let healthRegistrations: () => Array<{ directory: { providerId: string }; nativeVersion?: string; adapter: { descriptor: Parameters<typeof resolveAgentProviderBehaviour>[0] } }> = () => [];
  const health = createControllerHealth({ natives: () => healthRegistrations().map(item => ({ providerId: item.directory.providerId, version: item.nativeVersion,
    verified: resolveAgentProviderBehaviour(item.adapter.descriptor).verifiedVersion })),
    launcher: { managed: !!process.env.AGENT_HOST_LAUNCHER, ...(process.env.AGENT_HOST_LAUNCHER_VERSION ? { version: process.env.AGENT_HOST_LAUNCHER_VERSION } : {}) } });
  // This run's launch marker: every session CLI carries it, so reconciliation and a stop find this Controller's children by parent pid and marker.
  const nativeLaunch = launchMarkerFor(stateDir, process.pid, Date.now());
  environment[NATIVE_LAUNCH_SETTING] = formatLaunchMarker(nativeLaunch);
  const providerDiscovery = await createHostProviderDiscovery({ stateDir, env: environment,
    onDiagnostic: (line) => {
      writeDiagnostic(line, diagnosticSecrets);
      const unknown = readUnknownNativeEvent(line);
      if (unknown) health.unknownNativeEvent(unknown.providerId, unknown.kind);
      if (line.includes('"event":"native_process_exited"')) {
        try { const exit = JSON.parse(line) as { providerId?: unknown; outcome?: unknown }; if (typeof exit.providerId === 'string' && typeof exit.outcome === 'string') health.nativeExit(exit.providerId, exit.outcome); }
        catch { /* Health only counts well-formed exits. */ }
      }
      if (line.includes('"outcome":"unavailable"') || line.includes('"phase":"initialize"')) void daemonMonitor?.sample('native_connection');
    } });
  healthRegistrations = () => providerDiscovery.registrations;
  if (supportsCodexDaemonControl(environment)) {
    try {
      daemonMonitor = createDaemonMonitor(stateDir, environment.AGENT_REMOTE_CODEX_HOME ?? environment.CODEX_HOME ?? join(homedir(), '.codex'));
      void daemonMonitor.sample('controller_start');
    } catch { /* Diagnostic storage must not prevent Host startup. */ }
  }
  const registrations = providerDiscovery.registrations;
  const identity = await controllerIdentity(import.meta.url);
  const sessionCallers = await prepareSessionCallers(line => writeDiagnostic(line, diagnosticSecrets));
  const host = createAgentHost({ confirmDevice: confirmEnrollment, summarySampling: true, ...(sessionCallers ? { sessionCallers } : {}),
    nativeProcesses: machineNativeProcesses(nativeLaunch, line => writeDiagnostic(line, diagnosticSecrets), join(stateDir, 'native-launches.json')), residentMemory: machineMemoryFacts,
    nativeServers: openCodeServers(() => providerDiscovery.registrations.some(item => item.directory.providerId === 'opencode'), () => openCodeServerCommand('status', stateDir, environment)),
    async forwardCommand(scope, hostId, request) {
      const credentials = await readCredentials(stateDir).catch(() => undefined);
      if (!credentials) return { error: { code: 'signed_out', message: 'Other Hosts are reached through the Relay: run agent-remote-controller login on this computer first.' } };
      return relayCall(credentials, scope, request, fetch, hostId || undefined);
    },
    async relayRequest(method, path, body) {
      const credentials = await readCredentials(stateDir).catch(() => undefined);
      if (!credentials) throw new CliError('signed_out', 'The Relay is reached as the signed-in owner: run agent-remote-controller login first.');
      return relayRequest(credentials, method, path, body);
    }, sessionRefs: new SessionRefStore(join(stateDir, 'session-refs.json'), atomicWriteFile), succession: { controllerId: installationId, stateDirectory: join(stateDir, 'succession'), enrollment: true }, team: { stateDirectory: join(stateDir, 'teams-v1') }, ...(identity ? { controller: { identity, stateDir, ...(daemon && identity.remoteUpdate && process.platform === 'darwin'
      ? { checkOwnerKey: anchor.checkUpdate, rememberUpdate: anchor.rememberUpdate }
      : { checkOwnerKey: anchor.check }), restart: requestLauncherRestart } } : {}),
    maintenance: { stateDir, startedAt: Math.round(Date.now() - process.uptime() * 1000), ...(identity ? { version: identity.version } : {}), exit: () => stopDaemon(),
      ...(supervisor ? { supervisor: supervisor === 'windows' ? { kind: 'windows' as const, relaunchAfterExit: async () => { const windows = loginStartup(configuration); if (windows?.kind === 'windows') await windows.relaunchAfterExit(process.pid); } } : { kind: supervisor } } : {}),
      // Only fields an allow-list names leave the Controller (maintenance/diagnostics-bundle.ts); nothing from the environment or the connection is handed over but the Relay's address.
      config: () => ({ controllerVersion: identity?.version, launcherVersion: process.env.AGENT_HOST_LAUNCHER_VERSION, nodeVersion: process.versions.node, platform: process.platform, arch: process.arch, supervisor,
        launcherManaged: !!process.env.AGENT_HOST_LAUNCHER, remoteUpdate: identity?.remoteUpdate === true, relayUrl: serverUrl }),
      versions: () => ({ ...(identity ? { controller: identity.version } : {}), node: process.versions.node, ...(process.env.AGENT_HOST_LAUNCHER_VERSION ? { launcher: process.env.AGENT_HOST_LAUNCHER_VERSION } : {}) }),
      log: line => writeDiagnostic(line, diagnosticSecrets) }, registrations, providerDiscovery, providerEnabled: providerDiscovery.enabled, providerState: id => providerDiscovery.snapshot().providers.find(provider => provider.providerId === id), environment: hostEnvironment, installationId, name: environment.AGENT_HOST_NAME?.trim() || hostname(),
    ...(supportsCodexDaemonControl(environment)
      ? { codexDaemon: { stateDir, restart: operationId => restartCodexDaemon({ stateDir, environment, operationId }) } } : {}),
    vscodeTunnel: { stateDirectory: stateDir, executable: environment.AGENT_HOST_VSCODE?.trim() || undefined,
      disconnectTimeoutMs: environment.AGENT_HOST_VSCODE_DISCONNECT_TIMEOUT_MS ? Number(environment.AGENT_HOST_VSCODE_DISCONNECT_TIMEOUT_MS) : undefined },
    preview: { stateDirectory: stateDir, ttlMs: Number(environment.AGENT_HOST_PREVIEW_TTL_MS ?? 3_600_000),
      protectedPorts: (environment.AGENT_HOST_PREVIEW_PROTECTED_PORTS ?? '').split(',').filter(Boolean).map(Number),
      diagnostic: event => { writeDiagnostic(JSON.stringify({ event, time: new Date().toISOString() }), diagnosticSecrets); } },
    onSessionLifecycleDiagnostic: diagnostic => { writeDiagnostic(JSON.stringify({ ...diagnostic, timestamp: new Date().toISOString(), pid: process.pid }), diagnosticSecrets); },
    onJournalDiagnostic: diagnostic => { writeDiagnostic(JSON.stringify({ ...diagnostic, timestamp: new Date().toISOString(), pid: process.pid }), diagnosticSecrets); },
    incidents: { stateDir, controllerVersion: identity?.version ?? 'unknown',
      ...(Number.isSafeInteger(Number(environment.AGENT_HOST_OPEN_HANG_MS)) && Number(environment.AGENT_HOST_OPEN_HANG_MS) > 0 ? { openHangMs: Number(environment.AGENT_HOST_OPEN_HANG_MS) } : {}) },
    onApprovalRefused: note => { writeDiagnostic(JSON.stringify({ event: 'approval_refused', ...note, timestamp: new Date().toISOString(), pid: process.pid }), diagnosticSecrets); },
    onRequestSummary: summary => { writeDiagnostic(JSON.stringify({ ...summary, timestamp: new Date().toISOString(), pid: process.pid }), diagnosticSecrets); },
    onRequestDiagnostic: diagnostic => {
      if (diagnostic.event === 'host_request_completed' && diagnostic.status !== undefined) health.request(diagnostic.operation, diagnostic.status, diagnostic.code);
      writeDiagnostic(JSON.stringify({ ...diagnostic, timestamp: new Date().toISOString(), pid: process.pid }), diagnosticSecrets);
    },
    onDiagnostic: diagnostic => { if (diagnostic.event === 'disconnected') health.uplinkDrop(); writeDiagnostic(uplinkDiagnosticLine(diagnostic), diagnosticSecrets); }, health,
    onRelayDiagnostics: createRelayDiagnosticSink({ path: join(stateDir, 'relay-diagnostics.log') }).append,
    executionPolicy, uplink: { url: uplinkUrl(serverUrl), remoteKey: configuration.remoteKey, onCredential: credential => {
      diagnosticSecrets.add(credential); return saveIssuedCredential(stateDir, configuration, credential);
    } }, shutdownTimeoutMs: shutdownTimeout() });
  copilotRuntimeReady = () => { void providerDiscovery.refresh().catch(() => undefined); };
  const discoveryTimer = setInterval(() => { void providerDiscovery.refresh().catch(() => undefined); }, 60_000);
  discoveryTimer.unref();
  if (!daemon) process.stdout.write('Agent Host is running in the foreground.\n');
  const registered = saveRegisteredConnection(stateDir, configuration, host.ready).then(async () => {
    if (daemon) await clearAutostartConnection(stateDir, launch?.pendingId);
    else process.stdout.write('Agent Host uplink is registered.\n');
  });
  void registered.catch(error => {
    writeDiagnostic(error instanceof Error ? error.message : 'Could not save registered Host connection.', diagnosticSecrets);
  });
  const scope = createHash('sha256').update(stateDir).digest('hex').slice(0, 16);
  const socket = process.platform === 'win32'
    ? `\\\\.\\pipe\\agent-host-${scope}-${process.pid}`
    : join(tmpdir(), `agent-host-${scope}-${process.pid}.sock`);
  if (process.platform !== 'win32') await rm(socket, { force: true });
  const owner = localOwner(installationId, anchor.key);
  const management = createServer({ allowHalfOpen: true }, (connection) => {
    let input = '';
    let handled = false;
    const handle = () => {
      if (handled || connection.destroyed) return;
      handled = true;
      void handleManagement(input, token, owner, anchor.check, host, configuration, diagnosticSecrets, connection, stopDaemon);
    };
    connection.setEncoding('utf8');
    connection.setTimeout(30_000, () => connection.destroy());
    connection.on('data', (chunk) => {
      input += chunk;
      if (input.length > 64 * 1024) connection.destroy();
      else if (input.includes('\n')) handle();
    });
    connection.on('error', () => connection.destroy());
    connection.on('end', handle);
  });
  await new Promise<void>((resolve, reject) => { management.once('error', reject); management.listen(socket, resolve); });
  if (process.platform !== 'win32') await chmod(socket, 0o600);
  const sessionCalls = sessionCallers ? await listenSessionCalls(sessionCallers.endpoint.listen, input => handleSessionCall(input, sessionCallers.store,
    ({ scope, ...request }, caller) => host.command(typeof scope === 'string' ? scope : 'session', request, caller))).catch(error => {
    writeDiagnostic(JSON.stringify({ event: 'session_calls_unavailable', message: error instanceof Error ? error.message.slice(0, 200) : 'unknown', timestamp: new Date().toISOString() }), diagnosticSecrets);
    return undefined;
  }) : undefined;
  await atomicJson(stateFile, { ...(process.env.AGENT_HOST_LAUNCHER_PID ? { launcherPid: Number(process.env.AGENT_HOST_LAUNCHER_PID) } : {}), pid: process.pid, token, socket, startedAt: new Date().toISOString(), ...(supervisor ? { supervisor } : {}) });
  const shutdown = async () => {
    clearInterval(discoveryTimer);
    // An in-flight provider scan can wait on native startup for tens of seconds; it must not delay closing sessions.
    await within(providerDiscovery.stop(), shutdownTimeout());
    daemonMonitor?.dispose();
    management.close();
    await sessionCalls?.close();
    try { await within(host.close(), shutdownTimeout()); }
    finally {
      diagnosticLog?.dispose();
      if (process.platform !== 'win32') await rm(socket, { force: true });
      await removeOwnedDaemonState(stateFile, { pid: process.pid, token });
    }
  };
  let stopping = false;
  function stopDaemon() {
    if (stopping) return;
    stopping = true;
    void shutdown().finally(() => process.exit());
  }
  process.once('SIGTERM', stopDaemon);
  process.once('SIGINT', stopDaemon);
  watchLauncherShutdown(stopDaemon);
  void registered.then(async () => {
    // Older launchers commit as soon as they receive ready. During the first upgrade
    // let the candidate survive startup before releasing that launcher's rollback guard.
    if (identity?.remoteUpdate) {
      const { status } = await host.controllerInfo();
      if (process.env.AGENT_HOST_READY_GRACE !== '1' && status?.phase === 'restarting' && status.version === identity.version) {
        await new Promise(resolve => setTimeout(resolve, 3000));
        if (host.state !== 'registered') return;
      }
    }
    if (!stopping && process.connected) process.send?.({ type: 'controller-ready', version: identity?.version });
  }).catch(() => undefined);
  if (identity?.remoteUpdate) {
    // The launcher commits the running release after readiness; act on installed files only once that is durable.
    const record = (value: Record<string, unknown>) => writeDiagnostic(JSON.stringify({ ...value, timestamp: new Date().toISOString(), pid: process.pid }), diagnosticSecrets);
    void registered.then(() => new Promise(resolve => setTimeout(resolve, 60_000).unref())).then(async () => {
      const removed = await pruneControllerPackages(stateDir, identity.version).catch(() => []);
      if (removed.length) record({ event: 'controller_packages_pruned', versions: removed });
      try {
        const launcher = await refreshInstalledLauncher({ stateDir, runningVersion: identity.version, installed: process.env.AGENT_HOST_LAUNCHER,
          release: fileURLToPath(new URL('./launcher.js', import.meta.url)) });
        if (launcher === 'replaced') record({ event: 'controller_launcher_replaced', version: identity.version });
      } catch (error) { record({ event: 'controller_launcher_refresh_failed', message: error instanceof Error ? error.message.slice(0, 200) : 'unknown' }); }
    }).catch(() => undefined);
  }
  await new Promise<void>(() => undefined);
}

/** Credentials and the socket through which sessions' shell commands reach this Controller; without them sessions still work. */
async function prepareSessionCallers(diagnostic: (line: string) => void) {
  try {
    const store = new SessionCallerStore(join(stateDir, 'session-callers.json'), atomicWriteFile);
    await store.ready;
    const composed = await composedSkills(stateDir), skills = composed?.path;
    const sessionBin = process.env.AGENT_HOST_SESSION_BIN;
    if (sessionBin && !isAbsolute(sessionBin)) throw new Error('AGENT_HOST_SESSION_BIN must be an absolute directory.');
    return { store, endpoint: await sessionCallerEndpoint(stateDir), ...(skills ? { skills } : {}), ...(composed?.library ? { skillLibrary: true as const } : {}), ...(sessionBin ? { sessionBin } : {}) };
  } catch (error) {
    diagnostic(JSON.stringify({ event: 'session_calls_unavailable', message: error instanceof Error ? error.message.slice(0, 200) : 'unknown', timestamp: new Date().toISOString() }));
    return undefined;
  }
}

async function enrollHost(configuration: HostConnection, installationId: string, hostEnvironment: Awaited<ReturnType<typeof detectHostEnvironment>>,
  diagnosticSecrets: Set<string>, onAccepted?: (hostId: string) => Promise<void>) {
  const { environment } = configuration;
  const relay = createAgentRemoteRelay({ providers: [] });
  const enrollment = createRemoteHostUplinkClient({ relay, installationId, name: environment.AGENT_HOST_NAME?.trim() || hostname(),
    environment: hostEnvironment, providers: [], url: uplinkUrl(configuration.serverUrl), remoteKey: configuration.remoteKey,
    resolveSession: () => undefined, control: async () => ({ status: 503, body: JSON.stringify({ error: 'Host initialization is in progress.' }) }),
    onCredential: credential => { diagnosticSecrets.add(credential); return saveIssuedCredential(stateDir, configuration, credential); },
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const accepted = await Promise.race([enrollment.ready, new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Host enrollment timed out. Restart the Controller to retry.')), 15_000);
    })]);
    clearTimeout(timer);
    configuration.pairingPurpose = accepted.pairingPurpose ?? 'host-only';
    delete environment.AGENT_HOST_BOOTSTRAP_CODEX;
    delete environment.AGENT_HOST_GATEWAY_SETUP;
    if (configuration.pairingPurpose === 'gateway-setup') environment.AGENT_HOST_GATEWAY_SETUP = '1';
    await saveRegisteredConnection(stateDir, configuration, Promise.resolve(accepted));
    await onAccepted?.(accepted.hostId);
    return accepted;
  } finally {
    clearTimeout(timer);
    try { await within(enrollment.close(), shutdownTimeout()); }
    finally { await within(relay.close(), shutdownTimeout()); }
  }
}

async function handleManagement(input: string, token: string, owner: ReturnType<typeof localOwner>, checkOwnerKey: () => Promise<void>, host: AgentHost, configuration: HostConnection, diagnosticSecrets: Set<string>, connection: import('node:net').Socket, stopDaemon: () => void): Promise<void> {
  try {
    const request = JSON.parse(input) as { token?: string; action?: string; request?: unknown; nonce?: unknown; signature?: unknown; server?: string; key?: string; hostId?: string; providerId?: string; nativeSessionId?: string; cursor?: string; serverUrl?: string; version?: string; operationId?: string; clean?: boolean };
    if (request.token !== token) throw new Error('Unauthorized local management request.');
    if (request.action === 'status') connection.end(JSON.stringify({ running: true, uplink: host.state }));
    else if (request.action === 'owner-challenge') connection.end(JSON.stringify(owner.challenge()));
    else if (request.action === 'session' || request.action === 'role' || request.action === 'host') {
      connection.end(JSON.stringify(await host.command(request.action, request.request, owner.caller(request))));
    }
    else if (request.action === 'controller-info') connection.end(JSON.stringify({ ...await host.controllerInfo(), ownerKeyReady: await checkOwnerKey().then(() => true, () => false), cleanInstall: process.env.AGENT_HOST_CLEAN_INSTALL === '1' }));
    else if (request.action === 'controller-update') {
      if (typeof request.version !== 'string' || typeof request.operationId !== 'string' || (request.clean !== undefined && typeof request.clean !== 'boolean')) throw new Error('Invalid Controller update request.');
      if (request.clean && process.env.AGENT_HOST_CLEAN_INSTALL !== '1') throw new Error('This launcher does not support clean install. Install the latest bootstrap launcher first.');
      connection.end(JSON.stringify(await host.updateController(request.version, request.operationId, request.clean)));
    }
    else if (request.action === 'pair') {
      let response: Record<string, unknown> = {};
      let restartRequired = false;
      await withDaemonLifecycleLock(stateDir, async () => {
        assertLivePairAllowed(configuration.environment);
        if (!request.server || !request.key) throw new Error('Repair requires a server and key.');
        diagnosticSecrets.add(request.key);
        const replacement = { ...configuration, environment: { ...configuration.environment }, serverUrl: request.server, remoteKey: request.key };
        const accepted = await enrollHost(replacement, await installation(), await detectHostEnvironment(undefined, replacement.environment), diagnosticSecrets);
        if (replacement.pairingPurpose === 'gateway-setup') {
          Object.assign(configuration, replacement);
          await within(host.close(), shutdownTimeout());
          restartRequired = true;
          response = { running: false, restartRequired: true, hostId: accepted.hostId };
        } else {
          const registered = await saveRegisteredConnection(stateDir, replacement,
            host.replaceUplink({ url: uplinkUrl(replacement.serverUrl), remoteKey: replacement.remoteKey, onCredential: credential => {
              diagnosticSecrets.add(credential); return saveIssuedCredential(stateDir, replacement, credential);
            } }));
          Object.assign(configuration, replacement);
          response = { running: true, uplink: host.state, hostId: registered.hostId };
        }
      });
      connection.end(JSON.stringify(response), () => { if (restartRequired) stopDaemon(); });
    } else if (request.action === 'stop') { connection.end(JSON.stringify({ stopping: true }), stopDaemon); }
    else throw new Error('Unknown local management action.');
  } catch (error) { connection.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) })); }
}

async function start(enableAutostart = false): Promise<void> {
  await withDaemonLifecycleLock(stateDir, async () => {
    const configuration = await resolveHostConnection(stateDir, process.env);
    configuration.environment.AGENT_HOST_WORKSPACE ??= configuration.environment.AGENT_REMOTE_WORKSPACE ?? process.cwd();
    const supervisor = loginStartup(configuration);
    let managed = supervisor !== undefined && (enableAutostart || await autostartEnabled(stateDir));
    const existing = await readState();
    if (managed && supervisor?.kind === 'systemd' && !await supervisor.available()) {
      if (enableAutostart || existing?.supervisor === 'systemd' || (await supervisor.status()).installed) throw new Error(systemdUnavailable);
      process.stderr.write('systemd user startup is unavailable; starting a manual background daemon without login startup or crash recovery. Use foreground in containers.\n');
      managed = false;
    }
    if (existing && await authenticateSavedDaemon(existing)) {
      if (!managed) throw new Error(`Agent Host daemon is already running (pid ${existing.pid}).`);
      await supervisor!.install();
      process.stdout.write(existing.supervisor === supervisor!.kind
        ? `Agent Host daemon is already running (pid ${existing.pid}); login startup is enabled.\n`
        : `Login startup is enabled for the next login. The manually started daemon (pid ${existing.pid}) is unchanged; stop then start to use ${supervisor!.kind} now.\n`);
      return;
    }
    if (existing && processAlive(existing.pid)) throw new Error(`Saved Agent Host process ${existing.pid} is alive but its management socket is unavailable. Wait for shutdown; inspect private daemon state before retrying.`);
    if (existing) await rm(stateFile, { force: true });
    const log = await open(daemonLogFile, 'a', 0o600);
    await log.chmod(0o600);
    const logOffset = (await log.stat()).size;
    let childPid: number | undefined;
    try {
      if (managed) {
        await prepareAutostartConnection(stateDir, configuration);
        await supervisor!.install();
        if (supervisor!.kind === 'windows') childPid = await supervisor!.start();
        else await supervisor!.start();
      } else {
        const child = spawn(process.execPath, [process.env.AGENT_HOST_LAUNCHER ?? fileURLToPath(new URL('./cli.js', import.meta.url)), '_serve'], { detached: true, windowsHide: true, stdio: ['ignore', log.fd, log.fd],
          env: { ...configuration.environment, AGENT_HOST_MANAGEMENT_TOKEN: randomBytes(32).toString('hex'), AGENT_HOST_LAUNCHD: undefined, AGENT_HOST_SUPERVISOR: undefined } });
        childPid = child.pid;
        await new Promise<void>((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
        child.unref();
      }
    } finally { await log.close(); }
    // Allow all selected native version probes to finish, including a cold Copilot launch.
    const deadline = Date.now() + 45_000;
    while (Date.now() < deadline) {
      const state = await readState();
      if (state && (managed ? state.supervisor === supervisor!.kind : (state.pid === childPid || state.launcherPid === childPid)) && await authenticateSavedDaemon(state)) {
        process.stdout.write(`Agent Host daemon started (pid ${state.pid}); ${managed ? 'login startup enabled; ' : ''}log: ${daemonLogFile}.\n`); return;
      }
      if (childPid && !processAlive(childPid)) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    let diagnostic = '';
    const reader = await open(daemonLogFile, 'r');
    try {
      const size = (await reader.stat()).size;
      const offset = Math.max(logOffset, size - 4096);
      if (size > offset) {
        const buffer = Buffer.alloc(size - offset);
        const { bytesRead } = await reader.read(buffer, 0, buffer.length, offset);
        diagnostic = boundedDiagnosticLine(buffer.subarray(0, bytesRead).toString('utf8'), [configuration.remoteKey]).trim();
      }
    } finally { await reader.close(); }
    const advice = diagnostic.includes('authorization was rejected')
      ? 'Generate a new pairing key on the Relay, set AGENT_HOST_SERVER and AGENT_HOST_REMOTE_KEY together, then run start again.'
      : 'Run foreground with the same environment for startup diagnostics.';
    throw new Error(`Agent Host daemon did not become ready.${diagnostic ? ` ${diagnostic}` : ''} ${advice} Log: ${daemonLogFile}`);
  });
}

async function status(): Promise<void> {
  const state = await readState();
  if (!state || !processAlive(state.pid)) { process.stdout.write('Agent Host daemon is not running.\n'); process.exitCode = 3; return; }
  const response = await request(state, { action: 'status' });
  process.stdout.write(`Agent Host daemon is running (pid ${state.pid}); uplink: ${String(response.uplink)}; supervisor: ${state.supervisor ?? 'manual'}.\n`);
}
function assertLivePairAllowed(environment: NodeJS.ProcessEnv): void {
  if (environment.AGENT_HOST_GATEWAY_SETUP === '1' || environment.AGENT_HOST_BOOTSTRAP_CODEX === '1') {
    throw new Error('Gateway-managed Hosts cannot replace their live pairing. Initialize a new Host with a separate AGENT_HOST_STATE_DIR to change accounts or Relays.');
  }
}
async function pair(): Promise<void> {
  assertLivePairAllowed(await resolveHostEnvironment(stateDir, {}));
  assertLivePairAllowed(process.env);
  const server = requiredEnv('AGENT_HOST_SERVER'); const key = requiredEnv('AGENT_HOST_REMOTE_KEY');
  const state = await requiredState();
  const response = await request(state, { action: 'pair', server, key });
  process.stdout.write(response.restartRequired
    ? `Agent Host pairing saved as ${String(response.hostId)}. The daemon stopped; restart with agent-remote-controller start to initialize Gateway providers using the saved device credential.\n`
    : `Agent Host uplink registered as ${String(response.hostId)} without restarting sessions.\n`);
}
function loginStartup(configuration?: HostConnection) {
  const options = { stateDir, home: homedir(), nodePath: realpathSync(process.execPath), cliPath: process.env.AGENT_HOST_LAUNCHER ?? fileURLToPath(new URL('./cli.js', import.meta.url)),
    cwd: configuration?.environment.AGENT_HOST_WORKSPACE ?? configuration?.environment.AGENT_REMOTE_WORKSPACE ?? process.cwd(),
    path: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin' };
  return createLoginStartup(options);
}
async function autostart(action: string): Promise<void> {
  const supervisor = loginStartup();
  if (!supervisor) throw new Error('Agent Host login startup requires macOS, Linux or Windows.');
  if (action === 'enable') { await start(true); return; }
  if (action === 'status') {
    const value = await supervisor.status();
    const details = 'unitFile' in value
      ? `systemd user manager ${value.available ? 'available' : 'unavailable'}; service ${value.serviceEnabled ? 'enabled' : 'not enabled'}; unit: ${value.unitFile}`
      : 'startupFile' in value ? `startup file: ${value.startupFile}` : `plist: ${value.plist}`;
    process.stdout.write(`Agent Host autostart is ${value.enabled ? 'enabled' : 'disabled'}; ${value.installed ? 'installed' : 'not installed'}; ${supervisor.kind} job ${value.loaded ? 'loaded' : 'not loaded'}; ${details}.\n`);
    return;
  }
  if (action !== 'disable') throw new Error('Use autostart enable, disable, or status.');
  await withDaemonLifecycleLock(stateDir, async () => {
    const state = await readState();
    const running = state && await authenticateSavedDaemon(state);
    if (state?.supervisor === 'systemd' && processAlive(state.pid) && supervisor.kind === 'systemd' && !await supervisor.available()) throw new Error(systemdUnavailable);
    await supervisor.disable();
    if (running && state.supervisor === supervisor.kind) await waitForDaemonExit(state);
    process.stdout.write(state && state.supervisor !== supervisor.kind && await authenticateSavedDaemon(state)
      ? 'Agent Host autostart is disabled; the manually started daemon is still running.\n'
      : 'Agent Host autostart is disabled; the managed daemon is stopped.\n');
  });
}
/** Removes this computer's Controller (see uninstall.ts); the ports are this process's own lifecycle functions and records. */
async function uninstall(): Promise<number> {
  const supervisor = loginStartup();
  const processes = async () => {
    const found: Array<{ label: string; pid: number; kind: 'opencode-server' | 'codex-daemon' }> = [];
    const environment = await resolveHostEnvironment(stateDir, process.env);
    try {
      for (const owner of await openCodeServerOwners(openCodeServerLocation(stateDir, environment).directory)) if (processAlive(owner.pid)) found.push({ label: 'OpenCode server', pid: owner.pid, kind: 'opencode-server' });
    } catch { /* No recorded OpenCode server. */ }
    if (process.platform === 'win32') {
      const daemon = await readWindowsCodexDaemon(environment.AGENT_REMOTE_CODEX_HOME ?? environment.CODEX_HOME ?? join(homedir(), '.codex')).catch(() => undefined);
      if (daemon && processAlive(daemon.pid)) found.push({ label: 'Codex daemon', pid: daemon.pid, kind: 'codex-daemon' });
    }
    return found;
  };
  return runUninstallCommand(args.slice(1), {
    platform: process.platform, env: process.env, home: homedir(), stateDir,
    readShim: async binDir => await readFile(join(binDir, 'agent-remote-controller'), 'utf8').catch(() => readFile(join(binDir, 'agent-remote-controller.cjs'), 'utf8').catch(() => undefined)),
    tty: !!process.stdin.isTTY && !!process.stdout.isTTY, write: text => { process.stdout.write(text); }, ask: askOnTerminal,
    ports: () => realUninstallPorts({ stateDir, env: process.env,
      ...(supervisor ? { autostart: {
        async files() {
          try { const status = await supervisor.status(); return ['plist' in status ? status.plist : 'unitFile' in status ? status.unitFile : status.startupFile]; } catch { return []; }
        },
        disable: () => autostart('disable'),
      } } : {}),
      controller: { pid: async () => { const state = await readState(); return state && processAlive(state.pid) ? state.pid : undefined; }, stop },
      owned: { list: processes, async stop(owned) {
        if (owned.kind === 'codex-daemon') { if (await runCodexCommand(['daemon', 'stop'], stateDir, process.env) !== 0) throw new Error('the shared Codex daemon did not stop'); return; }
        const environment = await resolveHostEnvironment(stateDir, process.env), { directory } = openCodeServerLocation(stateDir, environment);
        const before = await readOpenCodeServerPreference(directory).catch(() => undefined);
        try { await openCodeServerCommand('stop', stateDir, environment); }
        catch (error) { if (!(error instanceof OpenCodeServerError && error.code === 'opencode_external_server')) throw error; }
        // Stopping records "do not auto-start"; a kept state directory must not carry that into a reinstall.
        if (before?.enabled !== false) await writeOpenCodeServerPreference(directory, true);
      } },
      identity: () => controllerIdentity(import.meta.url),
      environment: connection => detectHostEnvironment(undefined, connection.environment) }),
  });
}
async function stop(): Promise<void> {
  await withDaemonLifecycleLock(stateDir, async () => {
    const state = await readState();
    const running = state && processAlive(state.pid);
    const supervisor = loginStartup();
    if (supervisor?.kind === 'windows' || supervisor?.kind === 'launchd' || (supervisor?.kind === 'systemd' && (state?.supervisor === 'systemd' || await supervisor.available()))) await supervisor.stop();
    if (state && await authenticateSavedDaemon(state)) {
      try { await request(state, { action: 'stop' }); }
      catch (error) {
        // A supervisor can finish shutdown between authentication and the stop RPC.
        // Only treat the request failure as success after observing process exit.
        try { await waitForDaemonExit(state); } catch { throw error; }
      }
    }
    if (running) await waitForDaemonExit(state);
    process.stdout.write('Agent Host daemon is stopped. Login startup preference is unchanged.\n');
  });
}
async function waitForDaemonExit(state: DaemonState): Promise<void> {
  const deadline = Date.now() + 35_000;
  while (Date.now() < deadline) {
    if (!processAlive(state.pid)) return;
    const current = await readState();
    if (current && (current.pid !== state.pid || current.token !== state.token)) return;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('Agent Host daemon has not exited; inspect its private log for shutdown diagnostics.');
}
async function request(state: DaemonState, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const connection = createConnection(state.socket); let output = '';
    connection.setTimeout(payload.action === 'pair' ? 30_000 : 5000, () => connection.destroy(new Error(payload.action === 'pair'
      ? 'Pairing result is unknown: the invitation may already be consumed and saved. Check agent-remote-controller status and private saved connection settings before retrying. Restart with saved settings to finish pending Gateway setup; do not blindly reuse the invitation.'
      : 'Local management request timed out.')));
    // Windows named pipes do not support the Unix socket half-close request framing.
    connection.on('connect', () => {
      const message = JSON.stringify({ ...payload, token: state.token });
      if (process.platform === 'win32') connection.write(`${message}\n`);
      else connection.end(message);
    });
    connection.setEncoding('utf8'); connection.on('data', (chunk) => { output += chunk; });
    connection.on('error', reject); connection.on('close', () => {
      let response: Record<string, unknown>;
      try { response = JSON.parse(output) as Record<string, unknown>; }
      catch { reject(new Error('Agent Host daemon returned an invalid management response.')); return; }
      if (!response || typeof response !== 'object' || Array.isArray(response)) { reject(new Error('Agent Host daemon returned an invalid management response.')); return; }
      if (response.error) reject(new Error(response.error === 'Unknown local management action.' && String(payload.action).startsWith('share-')
        ? 'The running Controller does not support share yet. Update it and restart the Controller, then try again.' : String(response.error)));
      else resolve(response);
    });
  });
}
async function requiredState(): Promise<DaemonState> { const state = await readState(); if (!state || !processAlive(state.pid)) throw new Error('Agent Host daemon is not running.'); return state; }
/** The running Controller's management socket, for resource commands from an ordinary terminal. */
async function managementAccess(): Promise<{ socket: string; token: string } | undefined> {
  const state = await readState();
  return state && processAlive(state.pid) ? { socket: state.socket, token: state.token } : undefined;
}
async function readState(): Promise<DaemonState | undefined> { try { return JSON.parse(await readFile(stateFile, 'utf8')) as DaemonState; } catch { return undefined; } }
function processAlive(pid: number): boolean { try { process.kill(pid, 0); return true; } catch { return false; } }
export async function authenticateSavedDaemon(state: DaemonState, call: typeof request = request): Promise<boolean> {
  if (!processAlive(state.pid)) return false;
  try { await call(state, { action: 'status' }); return true; } catch { return false; }
}
export async function acquireStartupLock(lock: string): Promise<void> {
  try { await mkdir(lock); }
  catch {
    throw new Error(`Another Agent Host lifecycle command owns ${lock}. If no lifecycle command is running, remove this private stale lock and retry.`);
  }
  await writeFile(join(lock, 'owner.json'), JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }), { mode: 0o600 });
}
export async function withDaemonLifecycleLock(directory: string, operation: () => Promise<void>): Promise<void> {
  await mkdir(directory, { recursive: true, mode: 0o700 }); await chmod(directory, 0o700);
  const lock = join(directory, 'startup.lock');
  await acquireStartupLock(lock);
  try { await operation(); } finally { await rm(lock, { recursive: true, force: true }); }
}
export async function removeOwnedDaemonState(path: string, owner: { pid: number; token: string }): Promise<void> {
  try {
    const saved = JSON.parse(await readFile(path, 'utf8')) as DaemonState;
    if (saved.pid === owner.pid && saved.token === owner.token) await rm(path, { force: true });
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
}
async function privateDirectory(): Promise<void> { await mkdir(stateDir, { recursive: true, mode: 0o700 }); await chmod(stateDir, 0o700); }
async function installation(): Promise<string> { try { return (await readFile(installationFile, 'utf8')).trim(); } catch { const id = randomUUID(); await writeFile(installationFile, `${id}\n`, { mode: 0o600 }); return id; } }
async function atomicJson(path: string, value: unknown): Promise<void> { const temporary = join(dirname(path), `.daemon-${process.pid}.tmp`); await writeFile(temporary, JSON.stringify(value), { mode: 0o600 }); await rename(temporary, path); }
function requiredEnv(name: string): string { const value = process.env[name]?.trim(); if (!value) throw new Error(`${name} is required.`); return value; }
function watchLauncherShutdown(stop: () => void): void {
  if (process.env.AGENT_HOST_MANAGED_UPDATES !== '1' || !process.send) return;
  process.on('message', message => { if ((message as { type?: string } | null)?.type === 'controller-shutdown') stop(); });
  process.once('disconnect', stop);
}
function shutdownTimeout(): number { const value = Number(process.env.AGENT_HOST_SHUTDOWN_TIMEOUT_MS ?? 5000); return Number.isSafeInteger(value) && value > 0 ? value : 5000; }
export async function within(operation: Promise<unknown>, timeoutMs: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { await Promise.race([operation, new Promise<void>((resolve) => { timer = setTimeout(resolve, timeoutMs); timer.unref?.(); })]); }
  finally { clearTimeout(timer); }
}
export function daemonDiagnosticLine(line: string, secrets: Iterable<string>, maxBytes?: number): string {
  return boundedDiagnosticLine(line, secrets, maxBytes);
}
export function uplinkDiagnosticLine(diagnostic: AgentHostUplinkDiagnostic): string {
  const { event, uplinkGeneration, connectionId, registered, reason, peerReason, closeCode, httpStatus, errorCode, retryAttempt,
    retryDelayMs, heartbeatTimeoutMs, lastHeartbeatAgeMs, registrationTimeoutMs, connectionMs, drop } = diagnostic;
  return `${JSON.stringify({ timestamp: new Date().toISOString(), pid: process.pid, event: `uplink_${event}`,
    uplinkGeneration, connectionId, registered, reason, peerReason, closeCode, httpStatus, errorCode, retryAttempt,
    retryDelayMs, heartbeatTimeoutMs, lastHeartbeatAgeMs, registrationTimeoutMs, connectionMs, ...(drop ? { eventLoopLagMs: drop.eventLoopLagMs, loadAverage: drop.loadAverage, freeMemoryRatio: drop.freeMemoryRatio } : {}) })}\n`;
}
