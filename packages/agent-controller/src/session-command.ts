import { readFile } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { commandChannel, type CommandChannel, type ManagementAccess } from './command-client.js';
import { CliError, EXIT_OK, operationId, printError, printResult, usage } from './command-output.js';
import type { CliCredentials } from './relay-client.js';
import { hostDirectory, withHost } from './host-label.js';
import { findSessions, FIND_DEFAULT_LIMIT, FIND_MAX_LIMIT } from './session-find.js';
import { handoffSession, namedSession, starSession } from './session-relay.js';
import { resolveLinkTarget, type TargetTerminal } from './session-target.js';

const help = `Usage: agent-remote-controller session <command>

Sessions are addressed as <hostId>/<providerId>/<nativeSessionId>; a session's own shell may say self.
Every command prints JSON. Exit 0 done, 1 failed (see error.code), 2 wrong usage, 3 a change may or
may not have happened (inspect before trying again with the same --operation-id).

  session list [--host H] [--provider P] [--cwd DIR] [--refresh] [--limit 1..50] [--cursor C]
  session find <text> [--limit 1..50]
  session read <address> [--limit 0..10] [--cursor C] [--search TEXT] [--turn TURN_ID] [--text-offset N]
  session inspect <address>
  session link (<address> | --here [--provider P] | --pick [--provider P]) [--bot [NAME]] [--qr]
  session create --provider P [--host H] [--cwd DIR] [--model M] [--effort E] [--planning]
                 [--from ADDRESS [--context]] [--ref ADDRESS]... [--message TEXT | --file PATH]
  session send <address> (TEXT | --file PATH) [--steer]
  session cancel <address>
  session answer <address> <request-id> --response JSON
  session set <address> [--setting ID=VALUE]... [--planning true|false] [--title TEXT] [--star true|false]
  session release <address>
  session handoff <address> [--to PROVIDER]
  session attach <address> [--take-over]
  session ref list [--session ADDRESS]
  session ref add|remove <address> [--session ADDRESS]

Changes take --operation-id ID: repeating a change with the same ID does it once.
link without an address means the calling session inside a session's shell; --here the newest session of this directory
(Claude Code's shell names its own session; other providers need --provider); --pick lists this directory's recent sessions
to choose by number. --bot asks the page to make the session a bot, with NAME if given: put the address before --bot, or
write --bot=NAME. --qr draws the link on stderr; the page asks before it changes anything.
Reads, lists and inspections say which computer the session is on (host: { id, name }). find looks for the words of a title, directory or
address on every online Host and names each session's Host; Hosts that cannot be read are in unreachableHosts. It needs agent-remote-controller login
or a running Controller that is logged in.
read --limit 0 describes a session without its history. attach opens the session's native CLI in this terminal,
on the Host that has it. Stars and handoffs are kept by the Relay, so they need agent-remote-controller login.
`;

/** `optional` takes the next word as its value unless that is another option, or `--name=value`. */
type Spec = Record<string, 'value' | 'flag' | 'many' | 'optional'>;
const common: Spec = { 'operation-id': 'value' };
const specs: Record<string, Spec> = {
  list: { host: 'value', provider: 'value', cwd: 'value', refresh: 'flag', limit: 'value', cursor: 'value' },
  read: { limit: 'value', cursor: 'value', search: 'value', turn: 'value', 'text-offset': 'value' },
  inspect: {},
  find: { limit: 'value' },
  link: { qr: 'flag', here: 'flag', pick: 'flag', provider: 'value', bot: 'optional' },
  attach: { 'take-over': 'flag' },
  handoff: { ...common, to: 'value' },
  create: { ...common, provider: 'value', host: 'value', cwd: 'value', model: 'value', effort: 'value', planning: 'flag', from: 'value', context: 'flag', ref: 'many', message: 'value', file: 'value' },
  send: { ...common, file: 'value', steer: 'flag' },
  cancel: { ...common },
  answer: { ...common, response: 'value' },
  set: { ...common, setting: 'many', planning: 'value', title: 'value', star: 'value' },
  release: {},
  ref: { session: 'value' },
};

function parse(args: readonly string[], spec: Spec): { positional: string[]; values: Map<string, string[]> } {
  const positional: string[] = [], values = new Map<string, string[]>();
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (!arg.startsWith('--')) { positional.push(arg); continue; }
    const equals = arg.indexOf('=');
    const name = arg.slice(2, equals < 0 ? undefined : equals), kind = spec[name];
    if (!kind) usage(`Unknown option --${name}. Run agent-remote-controller session --help.`);
    if (kind !== 'many' && values.has(name)) usage(`--${name} is given twice.`);
    if (equals >= 0 && kind !== 'optional') usage(`--${name} takes its value as the next word.`);
    const next = args[index + 1];
    const value = kind === 'flag' ? 'true' : kind === 'optional' ? (equals >= 0 ? arg.slice(equals + 1) : next !== undefined && !next.startsWith('--') ? args[++index]! : '') : args[++index];
    if (value === undefined) usage(`--${name} needs a value.`);
    values.set(name, [...values.get(name) ?? [], value]);
  }
  return { positional, values };
}
const one = (values: Map<string, string[]>, name: string) => values.get(name)?.[0];
function integer(values: Map<string, string[]>, name: string): number | undefined {
  const value = one(values, name);
  if (value === undefined) return undefined;
  if (!/^\d{1,15}$/.test(value)) usage(`--${name} needs a non-negative integer.`);
  return Number(value);
}
function bool(value: string | undefined, name: string): boolean | undefined {
  if (value === undefined) return undefined;
  if (value !== 'true' && value !== 'false') usage(`--${name} is true or false.`);
  return value === 'true';
}
async function text(values: Map<string, string[]>, inline: string | undefined, field: string): Promise<string | undefined> {
  const file = one(values, 'file');
  if (file !== undefined && inline !== undefined) usage(`Give the ${field} as text or --file, not both.`);
  if (file === undefined) return inline;
  try { return await readFile(file === '-' ? '/dev/stdin' : file, 'utf8'); }
  catch { return usage(`The ${field} file could not be read.`); }
}
const defined = <T extends Record<string, unknown>>(value: T) => Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined));

/** Builds the request a session command sends; the Controller checks it again. */
export async function sessionRequest(args: readonly string[]): Promise<Record<string, unknown>> {
  const [command, ...rest] = args;
  const spec = command ? specs[command] : undefined;
  if (!command || !spec) usage(`Unknown session command: ${command ?? ''}. Run agent-remote-controller session --help.`);
  const { positional, values } = parse(rest, spec);
  const change = 'operation-id' in spec ? { operationId: operationId(one(values, 'operation-id')) } : {};
  const address = (index: number, what = 'session') => positional[index] ?? usage(`Name the ${what}: self or <hostId>/<providerId>/<nativeSessionId>.`);
  const extra = (count: number) => { if (positional.length > count) usage(`Unexpected argument: ${positional[count]}.`); };
  switch (command) {
    case 'list': extra(0); return defined({ command, host: one(values, 'host'), providerId: one(values, 'provider'), cwd: one(values, 'cwd'), refresh: values.has('refresh') ? true : undefined, limit: integer(values, 'limit'), cursor: one(values, 'cursor') });
    case 'find': {
      const words = positional.join(' ').trim();
      if (!words) usage('Give the words to look for in a title, directory or address.');
      const limit = integer(values, 'limit');
      if (limit !== undefined && (limit < 1 || limit > FIND_MAX_LIMIT)) usage(`--limit is 1 to ${FIND_MAX_LIMIT}.`);
      return defined({ command, text: words, limit });
    }
    case 'read': extra(1); return defined({ command, target: address(0), limit: integer(values, 'limit'), cursor: one(values, 'cursor'), search: one(values, 'search'),
      turnId: one(values, 'turn'), textOffset: integer(values, 'text-offset') });
    case 'link': {
      extra(1);
      const here = values.has('here'), pick = values.has('pick');
      if (positional.length && (here || pick)) usage('Name the session with its address, or with --here or --pick, not both.');
      if (here && pick) usage('Use --here or --pick, not both.');
      if (values.has('provider') && !here && !pick) usage('--provider goes with --here or --pick; an address names its provider.');
      const bot = one(values, 'bot');
      return defined({ command, target: positional[0], here: here ? true : undefined, pick: pick ? true : undefined, providerId: one(values, 'provider'),
        use: bot === undefined ? undefined : bot ? { kind: 'bot', name: bot } : { kind: 'bot' }, ...change });
    }
    case 'inspect': case 'cancel': case 'release': extra(1); return { command, target: address(0), ...change };
    case 'attach': extra(1); return { command, target: address(0), ...(values.has('take-over') ? { takeOver: true } : {}) };
    case 'handoff': extra(1); return defined({ command, target: address(0), ...change, targetProviderId: one(values, 'to') });
    case 'create': {
      extra(0);
      if (values.has('context') && !values.has('from')) usage('--context copies the conversation of the session given with --from.');
      return defined({ command, ...change, providerId: one(values, 'provider') ?? usage('Name the provider with --provider.'), host: one(values, 'host'), cwd: one(values, 'cwd'),
        model: one(values, 'model'), reasoningEffort: one(values, 'effort'), planning: values.has('planning') ? true : undefined, from: one(values, 'from'),
        context: values.has('context') ? true : undefined, refs: values.get('ref'), message: await text(values, one(values, 'message'), 'message') });
    }
    case 'send': {
      const target = address(0);
      const inline = positional.length > 1 ? positional.slice(1).join(' ') : undefined;
      const message = await text(values, inline, 'message') ?? usage('Give the text to send, or --file PATH.');
      return { command: values.has('steer') ? 'steer' : 'send', target, text: message, ...change };
    }
    case 'answer': {
      extra(2);
      let response: unknown;
      try { response = JSON.parse(one(values, 'response') ?? usage('Give the answer with --response JSON.')); } catch (error) { if (error instanceof CliError) throw error; usage('--response must be JSON.'); }
      return { command, target: address(0), requestId: positional[1] ?? usage('Name the request to answer.'), response, ...change };
    }
    case 'set': {
      extra(1);
      const settings: Record<string, string> = {};
      for (const pair of values.get('setting') ?? []) {
        const at = pair.indexOf('=');
        if (at < 1) usage('--setting is ID=VALUE.');
        settings[pair.slice(0, at)] = pair.slice(at + 1);
      }
      return defined({ command, target: address(0), ...change, ...(Object.keys(settings).length ? { settings } : {}), planning: bool(one(values, 'planning'), 'planning'),
        title: one(values, 'title'), star: bool(one(values, 'star'), 'star') });
    }
    case 'ref': {
      const [action, target] = positional;
      if (action === 'list') { extra(1); return defined({ command, action, session: one(values, 'session') }); }
      if (action !== 'add' && action !== 'remove') usage('Use session ref list, or session ref add|remove <address>.');
      extra(2);
      return defined({ command, action, target: target ?? usage('Name the session to reference.'), session: one(values, 'session') });
    }
  }
  return usage('Unknown session command.');
}

/** What session commands reach beyond the Controller: the command line's sign-in, the native CLIs, the terminal. */
export interface SessionCommandIO {
  management?(): Promise<ManagementAccess | undefined>;
  connect?: typeof createConnection;
  credentials?(): Promise<CliCredentials | undefined>;
  fetcher?: typeof fetch;
  /** Runs a session's native CLI in this terminal and returns its exit code. */
  attach?(providerId: string, nativeSessionId: string, takeOver: boolean): Promise<number>;
  /** Shows a link as a QR code beside the JSON output. */
  qr?(url: string): Promise<void>;
  /** Asks the person to choose, for `link --pick`. */
  terminal?: TargetTerminal;
  /** Answers session commands instead of the Controller's sockets. */
  channel?: CommandChannel;
  /** The directory `link --here` and `--pick` look in; the process's own by default. */
  cwd?: string;
}

/** Session commands: from a session's shell as that session, from an ordinary terminal as the Host owner. */
export async function runSessionCommand(args: readonly string[], env: NodeJS.ProcessEnv, write: (text: string) => void, io: SessionCommandIO = {}): Promise<number> {
  if (!args.length || ['help', '--help', '-h'].includes(args[0]!)) { write(help); return args.length ? EXIT_OK : 2; }
  const credentials = () => io.credentials?.() ?? Promise.resolve(undefined);
  try {
    const request = await sessionRequest(args);
    // A native CLI opens a session of this computer without the Controller; other addresses are checked with it.
    if (request.command === 'attach') {
      if (!io.attach) throw new CliError('unsupported_configuration', 'This command line cannot open native sessions.');
      let target = request.target as string;
      if (!target.startsWith('local/')) {
        const channel = await commandChannel(env, io.management ?? (async () => undefined), io.connect ?? createConnection, credentials, io.fetcher);
        const [read, here] = await Promise.all([channel.call('session', { command: 'read', target, limit: 0 }), channel.call('host', { command: 'read' })]);
        if ('error' in read) throw new CliError(read.error.code, read.error.message);
        target = (read.result.session as { address: string }).address;
        const hostId = 'result' in here ? (here.result.host as { id?: string } | undefined)?.id : undefined;
        if (hostId && !target.startsWith(`${hostId}/`) && !target.startsWith('local/')) throw new CliError('session_elsewhere', `The session is on Host ${target.split('/')[0]}; attach to it on that computer.`);
      }
      const [, providerId, ...rest] = target.split('/');
      if (!providerId || !rest.length) usage('Name the session as local/<providerId>/<nativeSessionId> or <hostId>/<providerId>/<nativeSessionId>.');
      return await io.attach(providerId, rest.join('/'), request.takeOver === true);
    }
    const channel = io.channel ?? await commandChannel(env, io.management ?? (async () => undefined), io.connect ?? createConnection, credentials, io.fetcher);
    const call = async (value: Record<string, unknown>) => {
      const answer = await channel.call('session', value);
      if ('error' in answer) throw new CliError(answer.error.code, answer.error.message, answer.error.code === 'outcome_unknown' && typeof value.operationId === 'string' ? { operationId: value.operationId } : undefined);
      return answer.result;
    };
    if (request.command === 'find') return printResult(write, await findSessions(channel, request.text as string, (request.limit as number | undefined) ?? FIND_DEFAULT_LIMIT));
    if (request.command === 'handoff') {
      return printResult(write, await handoffSession(await namedSession(channel, request.target as string), { operationId: request.operationId as string,
        ...(typeof request.targetProviderId === 'string' ? { targetProviderId: request.targetProviderId } : {}) }, await credentials(), io.fetcher));
    }
    if (request.command === 'set' && typeof request.star === 'boolean') {
      const { star, ...rest } = request;
      const changed = Object.keys(rest).some(key => !['command', 'target', 'operationId'].includes(key)) ? await call(rest) : {};
      const starred = await starSession(await namedSession(channel, request.target as string), star, await credentials(), io.fetcher);
      return printResult(write, { ...changed, ...starred });
    }
    if (request.command === 'link') {
      const { here, pick, providerId, ...link } = request;
      if (link.target === undefined) link.target = await resolveLinkTarget({ here: here === true, pick: pick === true, ...(typeof providerId === 'string' ? { providerId } : {}) },
        { call, env, cwd: io.cwd ?? process.cwd(), ...(io.terminal ? { terminal: io.terminal } : {}) });
      const result = await call(link);
      if (args.includes('--qr') && typeof result.url === 'string') await io.qr?.(result.url);
      return printResult(write, result);
    }
    const result = await call(request);
    if (request.command !== 'read' && request.command !== 'list' && request.command !== 'inspect') return printResult(write, result);
    const asked = (command: 'list' | 'read') => channel.call('host', { command });
    return printResult(write, await withHost(request, result, hostDirectory(asked)));
  } catch (error) {
    return printError(write, error);
  }
}
