// The resource-aware scheduler of the release gate: which tiers of a plan run at the same time on this machine.
// A tier starts when the tiers it needs have reached their milestone and the machine has room for its measured peak memory
// and CPU on top of what is running (plus a reserve for the owner's own apps). The decision is a pure function of the
// readings (`decideNext`); `runSchedule` loops it over injected ports, so tests run it with fake readings and a virtual clock.
// The commands and the reading of the machine live in scripts/release-gate.mjs and scripts/lib/machine-state.mjs.

const GIB = 1024;

/**
 * What each tier costs, measured on the 10-core, 16 GiB Mac mini with each tier run alone on an otherwise idle machine
 * (docs/superpowers/reviews/2026-11-26-test-gate-retrospective.md): `memoryMiB` is the fall of the memory the system can give away
 * (free + inactive + purgeable) while the tier ran, with a margin of about a quarter; `cores` is the CPU it uses at its peak: the
 * flows and component specs wait much of the time (mean 0.2 to 1.4 cores) but their browsers start in bursts, and in a run that
 * counted the mean instead, a flow timed out at 25 s (9 s alone) while three tiers had the machine at 9 of 10 cores. `needs` names the milestone that must be reached
 * first: `verify` is the end of the verify tier. Verify rebuilds the package outputs and the Workbench `dist` the other tiers read,
 * and its process-spawning unit tests fail under load (the opencode supervisor test and the one-second speed rule did, in two of
 * two runs that overlapped it with a browser tier; on the 32-core Linux Host, browser tiers beside verify's tests took the load to 43
 * and four Controller journal tests timed out), so nothing runs beside it. A tier with `workers` can run several workers (`flags(n)` are the arguments that ask for n); each extra worker adds the given
 * memory and cores. The e2e flows were measured with two workers (about half the time, every flow passing); the components ran in half the time
 * with three workers but one WebKit phone spec failed under a load of 16 (it passes alone), so two are the most asked for. `exclusive` tiers run alone and last: smoke rebuilds the Relay, the devbox and the Workbench
 * for the local instance, so nothing may read those outputs while it runs, and its timing budgets hold only on a quiet machine (beside
 * the components on the Linux Host, the first screen of M1 took 307 to 309 ms against its 300 ms budget); while it runs nothing else
 * starts. `apart` names tiers that never run at the same time as this one (either side may name the other): beside the components,
 * the Linux Host's load reached 36.7, the flows got 6 workers and took 144 s against 68 s alone.
 */
/** Vitest runs the flow files one at a time; each file has its own stack on free ports, so files can run in separate workers. */
const E2E_WORKER_FLAGS = count => ['--fileParallelism', `--maxWorkers=${count}`];
export const TIER_PROFILES = {
  verify: { memoryMiB: 3.2 * GIB, cores: 8 },
  components: { memoryMiB: 2 * GIB, cores: 4, needs: 'verify', apart: ['e2e-chromium', 'e2e-webkit'], workers: { max: 2, extraMemoryMiB: 0.7 * GIB, extraCores: 2, flags: count => ['--workers', String(count)] }, retryFlags: ['--retries', '1'] },
  'preview-browser': { memoryMiB: 1.4 * GIB, cores: 3, needs: 'verify' },
  // The Chromium flows hold the Chromium-only bot flows too: one worker takes longer than the tier's 600 s deadline, so the tier starts only with two.
  'e2e-chromium': { memoryMiB: 1 * GIB, cores: 2, needs: 'verify', workers: { min: 2, max: 2, extraMemoryMiB: 0.6 * GIB, extraCores: 1, flags: E2E_WORKER_FLAGS }, retryFlags: ['--retry=1'] },
  // The WebKit flows (116 tests in 0.3.47) also outgrow the deadline with one worker: 623 s beside the preview tier on the Mac.
  'e2e-webkit': { memoryMiB: 1.3 * GIB, cores: 2, needs: 'verify', workers: { min: 2, max: 2, extraMemoryMiB: 0.6 * GIB, extraCores: 1, flags: E2E_WORKER_FLAGS }, retryFlags: ['--retry=1'] },
  smoke: { memoryMiB: 1 * GIB, cores: 7, needs: 'verify', exclusive: true },
};
/** A tier without a measured profile is assumed heavy, so it never overlaps blindly. */
const UNKNOWN_PROFILE = { memoryMiB: 3 * GIB, cores: 3, needs: 'verify' };
export const profileOf = (id, profiles = TIER_PROFILES) => profiles[id] ?? UNKNOWN_PROFILE;

export const DEFAULT_LIMITS = {
  /** Memory kept free for the owner's apps and other agents. The Mac mini has 4 to 5 GiB available when idle, so a larger reserve never overlaps tiers. */
  reserveMiB: 2 * GIB,
  /** Most tiers at once. */
  maxParallel: 3,
  /**
   * The share of the cores the gate may keep busy (the larger of the cores busy now and the running tiers' declared cores). At 1.0,
   * three tiers beside each other held the machine at 9 of 10 cores and the installed-app flow (E14) failed in all three runs, a
   * bot flow (E15) timed out and two layout specs failed; each passes alone.
   */
  cpuCeiling: 0.6,
  /** A core budget in whole cores (`--max-cores`) that replaces `cpuCeiling` on a machine whose owner names its load limit. */
  maxCores: undefined,
  /** How long a tier waits for memory pressure to fall when nothing else is running, before it starts anyway. */
  idleWaitMs: 2 * 60_000,
};

/** The most Playwright workers of a tier that fit in the headroom, down to its minimum (`workers.min`, else one); 0 when not even that fits. */
function workersThatFit(profile, room) {
  const spec = profile.workers;
  if (!spec) return 1;
  const least = spec.min ?? 1;
  for (let workers = spec.max; workers > 1 && workers >= least; workers--) {
    const extra = workers - 1;
    if (profile.memoryMiB + extra * spec.extraMemoryMiB <= room.memoryMiB && profile.cores + extra * spec.extraCores <= room.cores) return workers;
  }
  return least > 1 ? 0 : 1;
}

const gib = mib => `${(mib / GIB).toFixed(1)} GiB`;

/**
 * The next tier to start, or why none can.
 * - `pending`: tiers of the plan not started, in plan order; `running`: `{ tier, workers, rssMiB }` for each running tier (rssMiB is the
 *   observed memory of its process tree); `milestones`: the milestone names reached; `machine`: `{ availableMiB, pressure, load1, busyCores, cores }`.
 * - `idleMs`: how long nothing has been running while a tier waited (see `idleWaitMs`); `stopped`: a tier failed, start nothing new.
 * Returns `{ start: { tier, workers }, reason }` or `{ start: null, reason }`.
 */
export function decideNext({ pending, running, milestones, machine, limits = DEFAULT_LIMITS, profiles = TIER_PROFILES, idleMs = 0, stopped = false }) {
  if (stopped) return { start: null, reason: 'a tier failed; nothing new starts' };
  const costOf = ({ tier, workers = 1 }) => { const profile = profileOf(tier.id, profiles); const extra = (profile.workers ? workers - 1 : 0); return { memoryMiB: profile.memoryMiB + extra * (profile.workers?.extraMemoryMiB ?? 0), cores: profile.cores + extra * (profile.workers?.extraCores ?? 0) }; };
  const growthMiB = running.reduce((sum, entry) => sum + Math.max(0, costOf(entry).memoryMiB - entry.rssMiB), 0);
  const demandCores = running.reduce((sum, entry) => sum + costOf(entry).cores, 0);
  const coreBudget = limits.maxCores ?? machine.cores * limits.cpuCeiling;
  const room = {
    memoryMiB: machine.availableMiB - limits.reserveMiB - growthMiB,
    cores: coreBudget - Math.max(machine.busyCores ?? machine.load1, demandCores),
  };
  const numbers = `${gib(machine.availableMiB)} available, ${gib(limits.reserveMiB)} reserved, ${gib(growthMiB)} still to be used by ${running.length} running; ${(machine.busyCores ?? machine.load1).toFixed(1)} of ${machine.cores} cores busy; pressure ${machine.pressure}`;
  const reasons = [];
  const alone = running.find(entry => profileOf(entry.tier.id, profiles).exclusive);
  const apart = (a, b) => Boolean(profileOf(a, profiles).apart?.includes(b) || profileOf(b, profiles).apart?.includes(a));
  for (const tier of pending) {
    const profile = profileOf(tier.id, profiles);
    if (alone) { reasons.push(`${tier.id} waits: ${alone.tier.id} runs alone`); continue; }
    if (profile.needs && !milestones.has(profile.needs)) { reasons.push(`${tier.id} waits for ${profile.needs}`); continue; }
    if (profile.exclusive && (running.length || pending.length > 1)) { reasons.push(`${tier.id} runs alone and last`); continue; }
    const kept = running.find(entry => apart(tier.id, entry.tier.id));
    if (kept) { reasons.push(`${tier.id} waits: never beside ${kept.tier.id}`); continue; }
    if (running.length >= limits.maxParallel) { reasons.push(`${tier.id} waits: ${limits.maxParallel} tiers are running`); continue; }
    if (!running.length) {
      if (machine.pressure !== 'normal' && idleMs < limits.idleWaitMs) { reasons.push(`${tier.id} waits for memory pressure to fall`); continue; }
      // Alone, a tier always starts, with at least its minimum of workers.
      const workers = Math.max(profile.workers?.min ?? 1, workersThatFit(profile, { memoryMiB: Math.max(room.memoryMiB, profile.memoryMiB), cores: coreBudget }));
      return { start: { tier, workers }, reason: `${tier.id} starts, nothing else running (${numbers})` };
    }
    if (machine.pressure !== 'normal') { reasons.push(`${tier.id} waits: memory pressure is ${machine.pressure}`); continue; }
    if (room.memoryMiB < profile.memoryMiB) { reasons.push(`${tier.id} waits: needs ${gib(profile.memoryMiB)}, ${gib(Math.max(0, room.memoryMiB))} free to use`); continue; }
    if (room.cores < profile.cores) { reasons.push(`${tier.id} waits: needs ${profile.cores} cores, ${Math.max(0, room.cores).toFixed(1)} free`); continue; }
    const workers = workersThatFit(profile, room);
    if (!workers) { reasons.push(`${tier.id} waits: needs room for ${profile.workers.min} workers`); continue; }
    return { start: { tier, workers }, reason: `${tier.id} starts (${numbers}; needs ${gib(profile.memoryMiB)}, ${profile.cores} cores)` };
  }
  return { start: null, reason: reasons.length ? `${reasons.join('; ')} (${numbers})` : 'nothing pending' };
}

/**
 * Runs a plan's tiers with `decideNext`. Ports:
 * - `readMachine()`: the machine reading; `memoryOf(pid, tier)`: the MiB of a tier's process tree (0 if gone);
 * - `launch(tier, { workers })`: starts a tier and returns `{ handle, done }`; `handle.pid` is the process now running
 *   for the tier and `done` resolves `{ code }`;
 * - `sleep(ms)`, `now()`, `log(line)`.
 * `limits.maxParallel` of 1 is the serial run. A failed tier stops new starts; the running ones finish. Returns one result per
 * started tier, `{ tier, code, startedMs, endedMs, peakMiB, workers }`, `skipped` ids that never started, and the lowest available
 * memory and worst pressure seen as `observed`.
 */
export async function runSchedule({ tiers, limits = DEFAULT_LIMITS, profiles = TIER_PROFILES, readMachine, memoryOf, launch, sleep, now, log, pollMs = 2000, heartbeatMs = 60_000 }) {
  const pending = [...tiers];
  const running = new Map();
  const results = [];
  const milestones = new Set(tiers.some(tier => tier.id === 'verify') ? [] : ['verify']);
  let stopped = false, idleSince = null, lastReason = '', lastLogged = -Infinity, lastStatus = now();
  const observed = { minAvailableMiB: Infinity, worstPressure: 'normal' };
  const startedAt = now();
  const stamp = () => `[+${Math.round((now() - startedAt) / 1000)} s]`;
  while (pending.length || running.size) {
    const machine = await readMachine();
    observed.minAvailableMiB = Math.min(observed.minAvailableMiB, machine.availableMiB);
    if (machine.pressure !== 'normal') observed.worstPressure = machine.pressure === 'critical' || observed.worstPressure === 'critical' ? 'critical' : 'warn';
    for (const entry of running.values()) { entry.rssMiB = memoryOf(entry.handle.pid, entry.tier); entry.peakMiB = Math.max(entry.peakMiB, entry.rssMiB); }
    if (running.size && now() - lastStatus >= heartbeatMs) {
      lastStatus = now();
      log(`${stamp()} running: ${[...running.values()].map(entry => `${entry.tier.id} ${gib(entry.rssMiB)}`).join(', ')}; ${gib(machine.availableMiB)} available; ${(machine.busyCores ?? machine.load1).toFixed(1)} of ${machine.cores} cores busy; pressure ${machine.pressure}`);
    }
    if (!running.size && !pending.some(tier => !profileOf(tier.id, profiles).needs || milestones.has(profileOf(tier.id, profiles).needs))) break;
    const idleMs = running.size || idleSince === null ? 0 : now() - idleSince;
    const decision = decideNext({ pending, running: [...running.values()], milestones, machine, limits, profiles, idleMs, stopped });
    if (decision.start) {
      const { tier, workers } = decision.start;
      pending.splice(pending.indexOf(tier), 1);
      idleSince = null;
      log(`${stamp()} ${decision.reason}${workers > 1 ? `; ${workers} workers` : ''}`);
      const entry = { tier, workers, startedMs: now(), rssMiB: 0, peakMiB: 0, handle: undefined };
      const { handle, done } = launch(tier, { workers });
      entry.handle = handle;
      entry.done = done.then(({ code }) => {
        running.delete(tier.id);
        const result = { tier: tier.id, code, startedMs: entry.startedMs, endedMs: now(), peakMiB: entry.peakMiB, workers };
        results.push(result);
        if (code !== 0) stopped = true; else if (tier.id === 'verify') milestones.add('verify');
        log(`${stamp()} ${tier.id} finished with exit ${code} after ${Math.round((result.endedMs - result.startedMs) / 1000)} s; peak ${gib(entry.peakMiB)}`);
        return result;
      });
      running.set(tier.id, entry);
      continue;
    }
    if (stopped && !running.size) break;
    if (!running.size && idleSince === null) idleSince = now();
    // The readings change on every poll; a new line is printed when the cause of the wait changes, and once a heartbeat.
    const cause = decision.reason.replace(/[\d.]+/g, '#');
    if (pending.length && (cause !== lastReason || now() - lastLogged >= heartbeatMs)) {
      lastReason = cause; lastLogged = now();
      log(`${stamp()} waiting: ${decision.reason}`);
    }
    await Promise.race([sleep(pollMs), ...[...running.values()].map(entry => entry.done)]);
  }
  await Promise.all([...running.values()].map(entry => entry.done));
  return { results, skipped: pending.map(tier => tier.id), observed };
}

/**
 * The command of a tier step with the arguments for the granted `workers` (when the tier supports them and more than one was granted)
 * and, with `retry`, one retry of a failed test: tiers that run beside others see load-induced failures that pass alone, and the
 * reporters list a test that passed on its retry as flaky.
 */
export function tierCommand(command, tierId, { workers = 1, retry = false, profiles = TIER_PROFILES } = {}) {
  const profile = profiles[tierId];
  return [...command, ...(workers > 1 && profile?.workers ? profile.workers.flags(workers) : []), ...(retry && profile?.retryFlags ? profile.retryFlags : [])];
}

/**
 * The profiles with a machine's own worker ceilings, from `--workers components=8,e2e-chromium=16`: a larger machine gives a tier more
 * Playwright or Vitest workers than the Mac's two. Only tiers that take workers can be named; the scheduler still fits them in the room.
 */
export function withWorkerCeilings(spec, profiles = TIER_PROFILES) {
  if (!spec) return profiles;
  const next = { ...profiles };
  for (const entry of spec.split(',').map(part => part.trim()).filter(Boolean)) {
    const [id, value] = entry.split('=');
    const max = Number(value);
    if (!profiles[id]?.workers) throw new Error(`--workers names a tier that takes workers (${Object.keys(profiles).filter(key => profiles[key].workers).join(', ')}); got ${JSON.stringify(id)}.`);
    if (!Number.isInteger(max) || max < 1) throw new Error(`--workers ${id} needs a whole number of at least 1; got ${JSON.stringify(value)}.`);
    next[id] = { ...profiles[id], workers: { ...profiles[id].workers, max } };
  }
  return next;
}
