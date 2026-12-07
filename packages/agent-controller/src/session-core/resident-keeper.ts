import { planResidentRelease, residentCap, type MemoryFacts, type ResidentPlan, type ResidentReleaseReason, type ResidentRuntime } from './resident-budget.js';

/**
 * Resident keeper: carries out the resident budget (`resident-budget.ts`) on this Host every `RESIDENT_PASS_MS`.
 *
 * Contract.
 * - K1 A pass reads the installed memory and the pressure figures, the cap the owner configured (or the one the memory gives) and every resident
 *   runtime, plans, and releases what the plan names through `release`, with its reason and whether it is a warm member (released through the warm
 *   keeper, so it is no failure and is not started again while the budget holds). One pass runs at a time; nothing happens while the Controller is
 *   not `usable`.
 * - K2 `view` gives the last plan's figures: cap, resident runtimes, the pressure reasons, and whether new starts are held.
 * - K3 `hold` says whether the warm keeper may start nothing (B5); `cap` is the last cap, which also bounds the warm limit.
 * - K4 With neither memory figures nor a cap the owner set there is no budget: a pass releases nothing, holds nothing, and the view has no cap.
 *
 * Ports: the memory, the runtimes, the configured cap, the release, the timer.
 */
export const RESIDENT_PASS_MS = 10_000;

export interface ResidentKeeperPorts {
  usable(): boolean;
  memory(): Promise<MemoryFacts | undefined>;
  runtimes(): ResidentRuntime[];
  configuredCap(): number | undefined;
  release(key: string, reason: ResidentReleaseReason, warm: boolean): Promise<void>;
  schedule?(pass: () => void, ms: number): () => void;
}
/** `cap` is absent while there is no budget (no memory figures and no cap the owner set). */
export interface ResidentView { cap?: number; resident: number; pressure: ResidentPlan['pressure']; hold: boolean }

export function createResidentKeeper(ports: ResidentKeeperPorts) {
  let last: ResidentView = { resident: 0, pressure: [], hold: false };
  let running: Promise<void> | undefined;
  let closed = false;
  async function once(): Promise<void> {
    if (closed || !ports.usable()) return;
    const memory = await ports.memory().catch(() => undefined);
    const runtimes = ports.runtimes();
    const configured = ports.configuredCap();
    // With neither the memory nor the owner's cap known there is no budget: nothing is released and nothing held.
    if (!memory?.total && configured === undefined) { last = { resident: runtimes.length, pressure: [], hold: false }; return; }
    const cap = residentCap(memory?.total ?? 0, configured);
    const plan = planResidentRelease({ runtimes, cap, ...(memory ? { memory } : {}) });
    last = { cap: plan.cap, resident: plan.resident, pressure: plan.pressure, hold: plan.hold };
    const warm = new Set(runtimes.filter(runtime => runtime.warmRank !== undefined).map(runtime => runtime.key));
    for (const { key, reason } of plan.release) {
      if (closed) return;
      await ports.release(key, reason, warm.has(key)).catch(() => undefined);
    }
  }
  const pass = (): Promise<void> => running ??= once().finally(() => { running = undefined; });
  const schedule = ports.schedule ?? ((run, ms) => { const timer = setInterval(run, ms); timer.unref?.(); return () => clearInterval(timer); });
  const cancel = schedule(() => { void pass(); }, RESIDENT_PASS_MS);
  return {
    pass,
    view: (): ResidentView => ({ ...last, pressure: [...last.pressure] }),
    hold: () => last.hold,
    cap: () => last.cap,
    close(): void { closed = true; cancel(); },
  };
}
export type ResidentKeeper = ReturnType<typeof createResidentKeeper>;
