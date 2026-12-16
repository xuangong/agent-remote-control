/**
 * The Relay load model: the CPU each hot path of the account's Durable Object costs, as a function of the state that drives it.
 *
 * Each path is measured at four or more sizes of its driver, in this process, with the code the Worker runs: the TeamBroker and its
 * real ports for Team calls, `createRelayState` over the Worker's SQLite store (`SqliteRelayStore` on node:sqlite) with the Worker's
 * succession accounting for state commits, and the hosted Relay (`startRelayHarness`) for HTTP routes and uplink frames. CPU is
 * `process.cpuUsage` around one awaited call (user + system), the same quantity as a Durable Object's CPU time.
 *
 * Run: PATH=/opt/homebrew/opt/node@22/bin:$PATH pnpm --dir packages/agent-relay-cloudflare exec vitest run --config bench/vitest.config.ts
 * LOAD_MODEL_QUICK=1 runs fewer iterations. Results print as a table and are written to bench/load-model.results.json.
 */
import { writeFileSync } from 'node:fs';
import { Session } from 'node:inspector/promises';
import { createHash, randomUUID } from 'node:crypto';
import { it } from 'vitest';
import type { BotChain, WindowGroup } from '@orchardworks/agent-remote-protocol';
import { TeamBroker } from '../../agent-relay-core/src/teams.js';
import { taskAction } from '../../agent-relay-core/src/tasks.js';
import { migrationBotId } from '../../agent-relay-core/src/bot-store.js';
import { committed, detached } from '../../agent-relay-core/src/drafts.js';
import { validSavedTeam, type SavedTeam } from '../../agent-relay-core/src/team-delivery.js';
import { createRelayState, emptyRelayState, validateRelayState, type HostedRelayState } from '../../agent-relay-core/src/state.js';
import { hostedRecordEncodingCosts } from '../../agent-relay-core/src/record-codec.js';
import { startRelayHarness, send, origin, issuer, secret } from '../../agent-relay-core/src/test-utils/relay-harness.js';
import { SqliteRelayStore } from '../src/storage.js';
import { sqliteStorage } from '../test/sqlite-storage.js';

const QUICK = process.env.LOAD_MODEL_QUICK === '1';
const ITERATIONS = QUICK ? 7 : 25;
const auth = { origin, issuer, secret };

// ---------------------------------------------------------------- measurement and fitting

const cpuMs = () => { const usage = process.cpuUsage(); return (usage.user + usage.system) / 1000; };
interface Sample { median: number; p95: number; min: number }
/** CPU of `run` per call: three warm-up calls, then `ITERATIONS` measured ones. */
async function measure(run: () => unknown, iterations = ITERATIONS): Promise<Sample> {
  for (let index = 0; index < 3; index++) await run();
  const values: number[] = [];
  for (let index = 0; index < iterations; index++) { const before = cpuMs(); await run(); values.push(cpuMs() - before); }
  values.sort((a, b) => a - b);
  const at = (q: number) => values[Math.min(values.length - 1, Math.floor(q * values.length))]!;
  return { median: round(at(0.5)), p95: round(at(0.95)), min: round(values[0]!) };
}
const round = (value: number) => Math.round(value * 1000) / 1000;

/** Least squares of y over the columns of x (each row a list of regressors, an intercept first). */
function leastSquares(rows: number[][], y: number[]): number[] {
  const k = rows[0]!.length, a = Array.from({ length: k }, () => new Array<number>(k + 1).fill(0));
  rows.forEach((row, n) => { for (let i = 0; i < k; i++) { for (let j = 0; j < k; j++) a[i]![j]! += row[i]! * row[j]!; a[i]![k]! += row[i]! * y[n]!; } });
  for (let col = 0; col < k; col++) {
    let pivot = col; for (let r = col + 1; r < k; r++) if (Math.abs(a[r]![col]!) > Math.abs(a[pivot]![col]!)) pivot = r;
    [a[col], a[pivot]] = [a[pivot]!, a[col]!];
    const p = a[col]![col]! || 1e-12;
    for (let r = 0; r < k; r++) if (r !== col) { const f = a[r]![col]! / p; for (let c = col; c <= k; c++) a[r]![c]! -= f * a[col]![c]!; }
  }
  return a.map((row, i) => row[k]! / (row[i]! || 1e-12));
}
const rSquared = (fit: (x: number) => number, xs: number[], ys: number[]) => {
  const mean = ys.reduce((s, v) => s + v, 0) / ys.length, total = ys.reduce((s, v) => s + (v - mean) ** 2, 0);
  const residual = ys.reduce((s, v, i) => s + (v - fit(xs[i]!)) ** 2, 0);
  return total === 0 ? 1 : 1 - residual / total;
};
interface Fit { shape: 'constant' | 'linear' | 'quadratic'; a: number; b: number; c: number; r2: number }
/** The simplest of constant, linear and quadratic in x that explains the medians (R² gain under 0.02 keeps the simpler one). */
function fitShape(xs: number[], ys: number[]): Fit {
  const [a1, b1] = leastSquares(xs.map(x => [1, x]), ys);
  const linear: Fit = { shape: 'linear', a: a1!, b: b1!, c: 0, r2: rSquared(x => a1! + b1! * x, xs, ys) };
  const [a2, b2, c2] = xs.length >= 4 ? leastSquares(xs.map(x => [1, x, x * x]), ys) : [a1!, b1!, 0];
  const quadratic: Fit = { shape: 'quadratic', a: a2!, b: b2!, c: c2!, r2: rSquared(x => a2! + b2! * x + c2! * x * x, xs, ys) };
  const mean = ys.reduce((s, v) => s + v, 0) / ys.length, spread = Math.max(...ys) - Math.min(...ys);
  // A path whose cost moves by less than a tenth of a millisecond, or a fifth of its mean, over the whole range is constant.
  if (spread < 0.1 || spread < 0.2 * mean && linear.r2 < 0.8) return { shape: 'constant', a: mean, b: 0, c: 0, r2: 1 };
  return quadratic.r2 - linear.r2 > 0.02 && quadratic.c > 0 ? quadratic : linear;
}

interface Row { path: string; driver: string; formula: string; points: Array<{ x: number; median: number; p95: number }>; fit: Fit; note: string }
const rows: Row[] = [];
function record(path: string, driver: string, formula: string, points: Array<{ x: number; sample: Sample }>, note = '') {
  const xs = points.map(point => point.x), ys = points.map(point => point.sample.median);
  const row: Row = { path, driver, formula, points: points.map(point => ({ x: point.x, median: point.sample.median, p95: point.sample.p95 })), fit: fitShape(xs, ys), note };
  rows.push(row);
  console.log(`${path} [${driver}] ${row.fit.shape} a=${row.fit.a.toFixed(3)} b=${row.fit.b.toExponential(3)} c=${row.fit.c.toExponential(3)} R²=${row.fit.r2.toFixed(3)} :: ${row.points.map(p => `${p.x}→${p.median}/${p.p95}`).join('  ')}`);
}

// ---------------------------------------------------------------- the account's Teams, built by the real TeamBroker

const SUBJECT = 'owner';
const text = (length: number, seed: string) => (seed + ' ').repeat(Math.ceil(length / (seed.length + 1))).slice(0, length);
const hex = (length: number) => randomUUID().replaceAll('-', '').repeat(2).slice(0, length);
interface Shape { hosts: number; bots: number; live: number; ended: number; boardItems: number; chains: number; bindings: number }
const hostIdOf = (index: number) => `host-${String(index).padStart(2, '0')}`;
const botSession = (index: number) => `bot-session-${index}`;
const botHost = (shape: Shape, index: number) => hostIdOf(index % shape.hosts);

/** The bots' window: one group, a primary view per bot, as the legacy shape the Relay migrates into bot records on load. */
function botWindow(shape: Shape) {
  const views = Array.from({ length: shape.bots }, (_, index) => ({ id: `v${index}`, placement: 'primary' as const, width: 440, collapsed: false, display: { mode: 'preview' as const, lettersVisible: true },
    binding: { hostId: botHost(shape, index), providerId: 'claude', nativeSessionId: botSession(index), title: `Bot ${index}` } }));
  return { schemaVersion: 3 as const, id: 'g1', title: 'Bots', revision: 1, selectedViewId: 'v0', selectedPrimaryViewId: 'v0', views };
}
const botIdOf = (index: number) => migrationBotId(SUBJECT, 'g1', `v${index}`);
function botGroup(shape: Shape): WindowGroup {
  return { window: botWindow(shape), bots: { rank: 'm', members: Object.fromEntries(Array.from({ length: shape.bots }, (_, index) => [`v${index}`, { botId: botIdOf(index), name: `Bot ${index}` }])) } } as unknown as WindowGroup;
}

/**
 * The Teams of an account of this shape, written by the TeamBroker the Relay runs: each bot's inbox with a board of `boardItems` items
 * (half done, briefs and results at realistic length), `live` working sub-sessions spread over the bots, and `ended` finished ones,
 * copies of a real finished sub-session under new identities (the Relay keeps up to TASK_FINISHED_KEEP of them).
 */
async function buildTeams(shape: Shape): Promise<SavedTeam[]> {
  let state: SavedTeam[] = [], now = Date.now() - 3_600_000;
  const groups = [botGroup(shape)];
  const broker = new TeamBroker({
    resolveSession: (hostId, providerId, nativeSessionId) => ({ controllerId: hostId, providerId, nativeSessionId }),
    read: () => state, now: () => ++now, assertHost: () => {},
    change: async update => { let result: unknown; const next = committed.produce(state, draft => { result = structuredClone(detached(update(draft))); });
      const invalid = next.find(team => !state.includes(team) && !validSavedTeam(team)); if (invalid) throw new Error(`Generated an invalid Team ${invalid.id}.`);
      state = next; return result as never; },
    createSeat: async (_, seat) => ({ ...seat.member, creation: 'ready', activity: 'idle', cwd: '/Users/owner/projects/app', nativeSessionId: seat.member.nativeSessionId ?? `worker-${randomUUID()}` }),
    tasks: { capable: () => true, assertHost: () => {} },
    assistants: { groups: () => groups, capable: () => true },
  });
  const call = (index: number, action: Record<string, unknown>) => broker.hostCall(botHost(shape, index), { ...action, owner: { providerId: 'claude', nativeSessionId: botSession(index) } } as never) as Promise<any>;
  for (let bot = 0; bot < shape.bots; bot++) {
    for (let made = 0; made < shape.boardItems; made += 10) {
      const count = Math.min(10, shape.boardItems - made);
      // Every other ten are finished, so the board holds as many open items as it may and the rest done.
      const done = (made / 10) % 2 === 1;
      await call(bot, { action: 'update_board', items: Array.from({ length: count }, (_, n) => ({ title: text(80, `Item ${made + n} of bot ${bot}`), brief: text(900, 'Goal and acceptance of the item'),
        links: [{ kind: 'branch', value: `fix/item-${made + n}` }], ...(done ? { status: 'done', result: text(280, 'Merged and verified') } : {}) })) });
    }
  }
  let template: SavedTeam | undefined;
  for (let index = 0; index < Math.max(shape.live, shape.ended ? 1 : 0); index++) {
    const bot = index % shape.bots;
    await call(bot, { action: 'create_sub_session', operationId: `op-${index}`, name: text(60, `Sub-session ${index}`), prompt: text(2400, 'Brief of the sub-session with its goal and tests') });
    // Its brief reached the worker and started its turn.
    state = committed.produce(state, draft => { for (const team of draft) for (const message of team.messages) if (message.status === 'queued') { message.status = 'accepted'; message.acceptance = 'started'; } });
  }
  template = state.find(team => team.task);
  if (shape.ended && template) {
    const finished = committed.produce(state, draft => { const team = draft.find(item => item.id === template!.id)!; taskAction(team, ++now, 'chain'); }).find(team => team.id === template!.id)!;
    const copies: SavedTeam[] = [];
    for (let index = 0; index < shape.ended; index++) {
      let json = JSON.stringify(plainCopy(finished));
      for (const id of [finished.id, ...finished.members.map(member => member.id), finished.members[0]!.nativeSessionId!]) json = json.replaceAll(id, randomUUID());
      for (const message of finished.messages) json = json.replaceAll(message.id, hex(message.id.length));
      json = json.replaceAll(finished.operationId, `op-ended-${index}`);
      const copy = JSON.parse(json) as SavedTeam;
      if (!validSavedTeam(copy)) throw new Error('A copied finished sub-session is invalid.');
      copies.push(copy);
    }
    // Without live sub-sessions the one made as the template goes.
    state = [...(shape.live === 0 ? state.filter(team => team.id !== template.id) : state), ...copies];
  }
  return state.map(plainCopy);
}
const plainCopy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** Chains as the Relay keeps them (at most CHAIN_LIMIT), each through a few bots with usage. */
function buildChains(shape: Shape): BotChain[] {
  const start = Date.now() - 86_400_000;
  return Array.from({ length: shape.chains }, (_, index) => ({ id: `c_${index.toString(16).padStart(16, '0')}`, cause: index % 3 ? 'person' as const : 'routine' as const, bot: botIdOf(index % shape.bots),
    bots: [botIdOf(index % shape.bots), botIdOf((index + 1) % shape.bots)], messages: 6, turns: 9, created: 1, subSessions: 1, depth: 2,
    usage: { tokens: 120_000 + index, estimatedUsd: 0.4 }, startedAt: start + index * 1000, updatedAt: start + index * 1000 + 500 }));
}

// ---------------------------------------------------------------- the hosted Relay over the Worker's SQLite store, seeded with that account

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
type Harness = Awaited<ReturnType<typeof startRelayHarness>>;
interface ConnectedHost { hostId: string; teamCall(call: Record<string, unknown>): Promise<{ status: number; body: any }>; frame(data: Record<string, unknown>): Promise<void> }
interface Account { f: Harness; cookie: string; basePath: string; hosts: ConnectedHost[]; teams: SavedTeam[]; catalogItems: { count: number }; startup: { register: number; firstPoll: number } }
/** Every state commit's metrics (`RelayStateCommitMetrics`: change, capacity and store time, records and bytes), as the Worker logs them. */
const commits: Array<{ durationMs: number; changeMs: number; capacityMs: number; storeMs: number; store?: { records: number; bytes: number; encoded?: number; written?: number } }> = [];
const relayOptions = (storage: ReturnType<typeof sqliteStorage>['storage']) => ({ configure: { storage: new SqliteRelayStore(storage, auth), successionEncodingCosts: hostedRecordEncodingCosts(auth),
  onStateCommit: (metrics: (typeof commits)[number]) => { commits.push(metrics); } } });

async function startAccount(shape: Shape): Promise<Account> {
  const teams = await buildTeams(shape);
  const { storage } = sqliteStorage();
  // A first start makes the account's namespace, as a first sign-in does.
  const first = await startRelayHarness(relayOptions(storage));
  const signedIn = await first.login(SUBJECT);
  await first.json(signedIn.basePath + 'v1/remote/hosts', signedIn.cookie);
  await first.close();
  const state = plainCopy(new SqliteRelayStore(storage, auth).initial!) as HostedRelayState;
  const namespace = /\/u\/([^/]+)\//.exec(signedIn.basePath)?.[1] ?? fail(`No namespace in ${signedIn.basePath}.`);
  if (!state.tenants.some(item => item.subject === SUBJECT)) state.tenants.push({ subject: SUBJECT, namespace, broker: { keys: [], pairings: [], hosts: [], bindings: [], creations: [] } as never });
  const tenant = state.tenants.find(item => item.subject === SUBJECT)!;
  const keys = Array.from({ length: shape.hosts }, (_, index) => `host-key-${index}-${hex(32)}`);
  tenant.broker.keys = keys.map((key, index) => [sha256(key), { kind: 'device', installationId: `installation-${index}`, expires: Number.MAX_SAFE_INTEGER }]) as never;
  tenant.broker.hosts = keys.map((_, index) => ({ id: hostIdOf(index), installationId: `installation-${index}`, name: `Host ${index}`, legacyDsh: false, teamManagement: true,
    providers: [{ providerId: 'claude', displayName: 'Claude' }] })) as never;
  tenant.broker.bindings = Array.from({ length: shape.bindings }, (_, index) => ({ hostId: hostIdOf(index % shape.hosts), providerId: 'claude', nativeSessionId: `bound-${index}`, agentId: `agent-${index}`, creatorSubject: SUBJECT })) as never;
  tenant.broker.teams = teams;
  if (shape.chains) tenant.broker.chains = buildChains(shape);
  state.workspaceWindows = [{ subject: SUBJECT, id: 'g1', generation: 0, receipts: [], window: botWindow(shape),
    bots: { rank: 'm', members: Object.fromEntries(Array.from({ length: shape.bots }, (_, index) => [`v${index}`, { name: `Bot ${index}` }])) } }] as never;
  const seeded = validateRelayState(state, auth);
  const writer = createRelayState(auth, new SqliteRelayStore(storage, auth), () => {}, () => {}, hostedRecordEncodingCosts(auth));
  await writer.mutate(draft => { Object.assign(draft, structuredClone(seeded)); });
  await writer.close();

  const f = await startRelayHarness(relayOptions(storage));
  const account = await f.login(SUBJECT);
  const catalogItems = { count: 50 };
  const hosts: ConnectedHost[] = [], connects: number[] = [];
  // A Host's registration is what each Controller does after a Durable Object reset (all of them within 250 ms).
  for (const [index, key] of keys.entries()) { const before = cpuMs(); hosts.push(await connectHost(f, key, index, catalogItems)); connects.push(cpuMs() - before); }
  // The first Host poll runs the account-wide retired-bots check; it is measured on its own, not in every poll.
  const before = cpuMs();
  await hosts[0]!.teamCall({ action: 'poll' });
  const firstPoll = cpuMs() - before;
  for (const host of hosts.slice(1)) await host.teamCall({ action: 'poll' });
  connects.sort((a, b) => a - b);
  return { f, cookie: account.cookie, basePath: account.basePath, hosts, teams, catalogItems, startup: { register: round(connects[Math.floor(connects.length / 2)]!), firstPoll: round(firstPoll) } };
}

/** A Controller of the account on the uplink with Teams and tasks: it answers heartbeats and catalog reads and makes Team calls. */
async function connectHost(f: Harness, key: string, index: number, catalogItems: { count: number }): Promise<ConnectedHost> {
  const socket = await f.upgrade('/ws/remote-host?team=1&teamSuccession=1&tasks=1&coordinatorProvider=claude&sessionStates=1', { authorization: `Bearer ${key}` });
  const waiting = new Map<string, (frame: any) => void>();
  let registered!: (frame: any) => void;
  const ready = new Promise<any>(resolve => { registered = resolve; });
  socket.addEventListener('message', event => {
    const frame = JSON.parse(String(event.data));
    if (frame.type === 'registered') registered(frame);
    else if (frame.type === 'heartbeat') send(socket, { type: 'heartbeat_ack', nonce: frame.nonce });
    else if (frame.type === 'team_response') { waiting.get(frame.requestId)?.(frame); waiting.delete(frame.requestId); }
    else if (frame.type === 'rpc_request' && String(frame.path).startsWith('/remote/catalog')) {
      const items = Array.from({ length: catalogItems.count }, (_, n) => ({ providerId: 'claude', nativeSessionId: `catalog-${n}`, title: text(60, `Session ${n}`), cwd: '/Users/owner/projects/app', updatedAt: Date.now() - n * 1000, preview: text(160, 'Last reply') }));
      send(socket, { type: 'rpc_response', requestId: frame.requestId, status: 200, body: JSON.stringify({ items, hasMore: false, revision: 'r1' }) });
    }
  });
  send(socket, { type: 'register', installationId: `installation-${index}`, name: `Host ${index}`, providers: [{ providerId: 'claude', displayName: 'Claude' }] });
  const answer = await ready;
  if (answer.hostId !== hostIdOf(index)) throw new Error(`Host ${index} registered as ${answer.hostId}.`);
  let sequence = 0;
  return {
    hostId: answer.hostId,
    teamCall: call => new Promise(resolve => {
      const requestId = `r${index}-${++sequence}`;
      waiting.set(requestId, frame => resolve({ status: frame.status, body: JSON.parse(frame.body) }));
      send(socket, { type: 'team_request', requestId, call });
    }),
    // An uplink frame with no answer: its handling is done once the microtasks it queued ran.
    frame: async data => { send(socket, data); await settle(); },
  };
}
/** Lets queued microtasks and immediate callbacks run, so a frame without an answer is handled before the clock stops. */
const settle = () => new Promise(resolve => setImmediate(resolve));

// ---------------------------------------------------------------- the hot paths

const get = (account: Account, path: string) => async () => {
  const response = await account.f.json(account.basePath + path, account.cookie);
  const body = await response.text();
  if (response.status !== 200) throw new Error(`${path} answered ${response.status}: ${body.slice(0, 300)}`);
};
const liveTask = (account: Account) => account.teams.find(team => team.task && team.task.state !== 'ended') ?? fail('No live sub-session.');
const hostOf = (account: Account, hostId: string) => account.hosts.find(host => host.hostId === hostId) ?? fail(`No Host ${hostId}.`);
const fail = (message: string): never => { throw new Error(message); };
const answered = async (pending: Promise<{ status: number; body: any }>) => { const result = await pending; if (result.status !== 200) throw new Error(JSON.stringify(result.body).slice(0, 300)); return result.body; };
const paths = {
  hosts: (a: Account) => get(a, 'v1/remote/hosts'),
  teams: (a: Account) => get(a, 'v1/remote/teams'),
  chains: (a: Account) => get(a, 'v1/remote/chains'),
  relations: (a: Account) => get(a, 'v1/session-relations'),
  catalog: (a: Account) => get(a, `v1/remote/hosts/${a.hosts[0]!.hostId}/catalog?providerId=claude`),
  /** One Host's Team poll (TeamBroker.hostCall action poll), from the Host that holds bot 0's main session. */
  poll: (a: Account) => { const host = a.hosts[0]!; return () => answered(host.teamCall({ action: 'poll' })); },
  /** The same Host's poll with the cursor of its last answer (`teamDeltas`), with nothing changed between polls: what each idle tick costs. */
  pollDelta: (a: Account) => {
    const host = a.hosts[0]!; let cursor = '';
    return async () => { const body = await answered(host.teamCall({ action: 'poll', cursor })); cursor = body.cursor; };
  },
  /** A worker's presence that changed: the Team write every busy/idle edge of every seat makes, with its state commit. */
  presence: (a: Account) => {
    const team = liveTask(a), worker = team.members[0]!, host = hostOf(a, worker.hostId); let busy = false;
    return () => { busy = !busy; return answered(host.teamCall({ action: 'presence', teamId: team.id, memberId: worker.id, activity: busy ? 'busy' : 'idle' })); };
  },
  /** The same presence again: what each Host sends every tick (3 s) for every seat it holds, with nothing changed. */
  presenceSame: (a: Account) => {
    const team = liveTask(a), worker = team.members[0]!, host = hostOf(a, worker.hostId);
    return () => answered(host.teamCall({ action: 'presence', teamId: team.id, memberId: worker.id, activity: 'idle' }));
  },
  /** A partial session-state report of one session (the uplink frame a Controller sends on every turn edge). */
  sessionStates: (a: Account) => { const host = a.hosts[0]!; let running = false;
    return () => { running = !running; return host.frame({ type: 'session_states', full: false, states: [{ providerId: 'claude', nativeSessionId: botSession(0), state: running ? 'running' : 'idle', updatedAt: Date.now() }] }); }; },
};
type PathName = keyof typeof paths;

const base: Shape = { hosts: 12, bots: 10, live: 30, ended: 100, boardItems: 100, chains: 50, bindings: 200 };
/** Measures `names` on an account of each shape the driver gives, then fits each path over the driver's values. */
async function sweep(driver: string, values: number[], shapeOf: (value: number) => Shape, names: PathName[], formula: Partial<Record<PathName, string>>, adjust?: (account: Account, value: number) => void) {
  const points = new Map<PathName, Array<{ x: number; sample: Sample }>>(names.map(name => [name, []]));
  const notes: string[] = [], register: Array<{ x: number; sample: Sample }> = [], firstPoll: Array<{ x: number; sample: Sample }> = [];
  for (const value of values) {
    const account = await startAccount(shapeOf(value));
    register.push({ x: value, sample: { median: account.startup.register, p95: account.startup.register, min: account.startup.register } });
    firstPoll.push({ x: value, sample: { median: account.startup.firstPoll, p95: account.startup.firstPoll, min: account.startup.firstPoll } });
    adjust?.(account, value);
    try {
      for (const name of names) {
        const from = commits.length;
        points.get(name)!.push({ x: value, sample: await measure(paths[name](account)) });
        const made = commits.slice(from);
        if (name === 'presence' && made.length) {
          const mean = (pick: (item: (typeof commits)[number]) => number) => round(made.reduce((sum, item) => sum + pick(item), 0) / made.length);
          const last = made.at(-1)!.store;
          notes.push(`${value}: commit change ${mean(item => item.changeMs)} + capacity ${mean(item => item.capacityMs)} + store ${mean(item => item.storeMs)} ms wall, ${last?.records} records, ${round((last?.bytes ?? 0) / 1e6)} MB, ${last?.written} written`);
        }
        if (name === 'presenceSame' && made.length) notes.push(`${value}: an unchanged presence committed ${made.length} times`);
      }
    }
    finally { await account.f.close(); }
  }
  for (const name of names) record(name, driver, formula[name] ?? '', points.get(name)!, name === 'presence' ? notes.join('; ') : '');
  if (driver === 'hosts' || driver === 'ended sub-sessions') {
    record('register (reconnect)', driver, 'a + b·driver', register, 'one sample per Host, median');
    record('first poll (retired check)', driver, 'a + b·driver', firstPoll, 'one sample');
  }
  if (notes.length) console.log(`  ${driver}: ${notes.join('\n  ')}`);
}

/** The functions with the most self time over `count` calls of `run` (CPU profile through the inspector), with their share. */
async function profile(label: string, run: () => unknown, count = 60): Promise<string> {
  const session = new Session(); session.connect();
  await session.post('Profiler.enable'); await session.post('Profiler.setSamplingInterval', { interval: 100 }); await session.post('Profiler.start');
  for (let index = 0; index < count; index++) await run();
  const { profile: result } = await session.post('Profiler.stop') as { profile: { nodes: Array<{ id: number; callFrame: { functionName: string; url: string; lineNumber: number }; hitCount: number }>; } };
  session.disconnect();
  const total = result.nodes.reduce((sum, node) => sum + node.hitCount, 0) || 1, by = new Map<string, number>();
  for (const node of result.nodes) {
    const frame = node.callFrame; if (!node.hitCount || frame.functionName === '(idle)' || frame.functionName === '(program)') continue;
    const where = frame.url ? `${frame.url.replace(/^.*\/packages\//, '').replace(/^.*node_modules\/\.pnpm\/([^/]+)\/.*$/, '$1')}:${frame.lineNumber + 1}` : 'native';
    const key = `${frame.functionName || '(anonymous)'} ${where}`; by.set(key, (by.get(key) ?? 0) + node.hitCount);
  }
  const top = [...by.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([key, hits]) => `${Math.round(100 * hits / total)}% ${key}`);
  const line = `${label}: ${top.join(' | ')}`;
  console.log(line); return line;
}

it('measures the load model of the account Durable Object', async () => {
  const sizes = (full: number[], quick: number[]) => QUICK ? quick : full;
  const only = process.env.LOAD_MODEL_ONLY?.split(',');
  const wanted = (name: string) => !only || only.includes(name);
  // Hosts: the Hosts list, a Host's poll, a session-state frame and the session relations, with the other drivers at the base account.
  if (wanted('hosts')) await sweep('hosts', sizes([1, 4, 12, 32], [1, 4, 12, 32]), hosts => ({ ...base, hosts, bots: Math.min(base.bots, hosts * 4) }), ['hosts', 'poll', 'presence', 'presenceSame', 'sessionStates', 'relations', 'teams'],
    { hosts: 'a + b·hosts', poll: 'a + b·T', presence: 'commit: a + b·state', presenceSame: 'a + b·T', sessionStates: 'a', relations: 'a + b·bindings', teams: 'a + b·T' });
  // Teams: finished sub-sessions kept (up to TASK_FINISHED_KEEP 200; up to ACCOUNT_TEAM_LIMIT 1024 Teams of all kinds) beside 10 bot inboxes and 30 live sub-sessions.
  if (wanted('teams')) await sweep('ended sub-sessions', sizes([0, 100, 200, 400, 800], [0, 200, 400, 800]), ended => ({ ...base, ended }), ['teams', 'poll', 'pollDelta', 'presence', 'presenceSame', 'chains', 'hosts'],
    { teams: 'a + b·T', poll: 'a + b·T', pollDelta: 'a + b·T', presence: 'a + b·T', presenceSame: 'a + b·T', chains: 'a + b·inboxes', hosts: 'a' });
  // Boards: items per bot (BOARD_ITEM_LIMIT 100) across 10 bots.
  if (wanted('boards')) await sweep('board items per bot', sizes([0, 25, 50, 100], [0, 50, 100]), boardItems => ({ ...base, boardItems }), ['teams', 'presence', 'presenceSame', 'poll'],
    { teams: 'a + b·items', presence: 'a + b·items', presenceSame: 'a + b·items', poll: 'a' });
  // Chains (CHAIN_LIMIT 100).
  if (wanted('chains')) await sweep('chains', sizes([0, 25, 50, 100], [0, 50, 100]), chains => ({ ...base, chains }), ['chains'], { chains: 'a + b·chains' });
  // Session bindings (up to 4096 per account; one per session the account opened, removed only with its Host) behind the session relations and every commit.
  if (wanted('bindings')) await sweep('bindings', sizes([10, 500, 1000, 2000, 4000], [10, 1000, 4000]), bindings => ({ ...base, bindings }), ['relations', 'presence', 'presenceSame', 'hosts'],
    { relations: 'a + b·bindings', presence: 'a + b·bindings', presenceSame: 'a', hosts: 'a' });
  // Catalog page size the Host answers with.
  if (wanted('catalog')) await sweep('catalog items', sizes([10, 100, 500, 2000], [10, 500, 2000]), () => base, ['catalog'], { catalog: 'a + b·bytes' }, (account, count) => { account.catalogItems.count = count; });
  // Where the time goes, on an account near the production size (974 records, 3 MB).
  const profiles: string[] = [];
  if (wanted('profile')) {
    const account = await startAccount({ ...base, ended: 400, bindings: 2000 });
    try { for (const name of ['presence', 'presenceSame', 'poll', 'teams', 'hosts'] as PathName[]) profiles.push(await profile(name, paths[name](account))); }
    finally { await account.f.close(); }
  }
  writeFileSync(new URL('./load-model.results.json', import.meta.url), JSON.stringify({ at: new Date().toISOString(), node: process.version, iterations: ITERATIONS, base, rows, profiles }, null, 2));
  console.log('\n' + table(rows));
});

function table(list: Row[]): string {
  const lines = ['| path | driver | formula | shape | a (ms) | b (ms/unit) | c (ms/unit²) | R² | points x→median/p95 ms |', '|---|---|---|---|---|---|---|---|---|'];
  for (const row of list) lines.push(`| ${row.path} | ${row.driver} | ${row.formula} | ${row.fit.shape} | ${row.fit.a.toFixed(2)} | ${row.fit.b.toExponential(2)} | ${row.fit.c.toExponential(2)} | ${row.fit.r2.toFixed(3)} | ${row.points.map(p => `${p.x}→${p.median}/${p.p95}`).join(', ')} |`);
  return lines.join('\n');
}
