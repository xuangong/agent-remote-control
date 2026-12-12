import { startLatencyProxy } from '../../faults/latency-proxy.mjs';
import { FIRST_SCREEN_BUDGET_MS, firstPaintFromDeviceStore, median, journalSequencesContiguous, messagesSettleOnce, noDuplicateItemKey, noSessionConnectionLabel, type InvariantResult } from '../invariants/index.js';
import { PageProbe, withContext, type Paint } from '../lib/probe.js';
import type { Provider } from '../lib/sessions.js';
import { mergeInvariantResults, type TimingBudget } from '../report.js';
import type { Scenario } from '../scenario.js';

interface Condition { provider: Provider; rttMs: number; lossRate: number }

/** Revisits per condition: one sample moved by up to 17 ms between two runs of the same build (0.3.49 and 0.3.50), so M1 takes the median of five. */
const REVISITS = 5;

const label = (condition: Condition) => `${condition.provider} ${condition.rttMs} ms ${Math.round(condition.lossRate * 100)}% loss`;

/**
 * M1: the page opens a session, then revisits it `--revisits` times (5 by default), each time in a new page that paints from the device
 * store the first open kept, while the proxy delays, jitters and drops traffic. `--condition claude:1500:0.1` (repeatable) replaces the
 * default conditions. The first rows of every revisit must come from the device store, their median within the first screen's budget;
 * the last revisit sends a real message at once while the session opens, which must leave the page and settle exactly once.
 */
export const badNetwork: Scenario = {
  id: 'M1',
  title: 'Bad network: latency, jitter and loss',
  quick: true,
  async run(context) {
    const chosen = process.argv.flatMap((arg, at) => arg === '--condition' ? [process.argv[at + 1] ?? ''] : []);
    const conditions: Condition[] = chosen.length > 0 ? chosen.map(text => { const [provider, rttMs, lossRate] = text.split(':'); return { provider: provider as Provider, rttMs: Number(rttMs), lossRate: Number(lossRate) }; }) : context.quick
      ? [{ provider: 'claude', rttMs: 300, lossRate: 0.02 }, { provider: 'codex', rttMs: 300, lossRate: 0.02 }]
      : [...[50, 300, 1500].flatMap(rttMs => [0.02, 0.1].map(lossRate => ({ provider: 'claude' as const, rttMs, lossRate }))), { provider: 'codex', rttMs: 300, lossRate: 0.02 }];
    // `--revisits N`: how many revisits make one measurement of the first rows (their median); 5 unless named.
    const revisitsArgument = process.argv.indexOf('--revisits');
    const revisits = revisitsArgument >= 0 ? Math.max(1, Math.floor(Number(process.argv[revisitsArgument + 1]))) || REVISITS : REVISITS;
    const schedule = context.evidence.schedule;
    const results = context.evidence.conditions;
    const budgets: TimingBudget[] = [];
    const measurements: Record<string, unknown> = Object.assign(context.evidence.measurements, { conditions: [] as unknown[], budgets });
    const recorder = context.evidence.recorder;
    for (const condition of conditions) {
      const name = label(condition);
      context.log(`M1: ${name}`);
      context.evidence.step(`condition ${name}: preparing a session`);
      const address = await context.sessionWithHistory(condition.provider);
      const url = await context.pool.link(address);
      const proxy = await startLatencyProxy({ target: context.instance.origin, rttMs: condition.rttMs, jitterMs: Math.round(condition.rttMs * 0.2), lossRate: condition.lossRate,
        seed: context.seed, tap: recorder.tap, onSocket: recorder.socket });
      const conditionStart = recorder.clock();
      schedule.push({ t: conditionStart, action: 'proxy-start', detail: { ...condition } });
      try {
        const viaProxy = url.replace(context.instance.origin, proxy.origin);
        const word = `ZEPHYR${context.random.int(100, 999)}`;
        const condition_ = await withContext(context.browser, proxy.origin, async browserContext => {
          const first = await PageProbe.create(browserContext, recorder.origin);
          context.evidence.step(`condition ${name}: first open`);
          const firstOpen = await first.open(viaProxy, `first open, ${name}`, { rowsDeadlineMs: 90_000 });
          const kept = firstOpen.timedOut || await first.waitForKeptRecord();
          await first.close();
          if (!kept) context.log(`M1: ${name}: the first open left no record on the device`);
          // The earlier revisits each open a page of their own and close it; the last one stays and sends.
          const samples: Paint[] = [];
          for (let round = 1; round < revisits && !firstOpen.timedOut; round += 1) {
            const sample = await PageProbe.create(browserContext, recorder.origin);
            context.evidence.step(`condition ${name}: revisit ${round} of ${revisits}`);
            samples.push(await sample.open(viaProxy, `revisit ${round}, ${name}`, { rowsDeadlineMs: 90_000 }));
            await sample.close();
            if (samples.at(-1)!.timedOut) break;
          }
          const probe = await PageProbe.create(browserContext, recorder.origin);
          context.evidence.step(`condition ${name}: revisit ${revisits} of ${revisits}`);
          const revisit = firstOpen.timedOut ? firstOpen : samples.at(-1)?.timedOut ? samples.at(-1)! : await probe.open(viaProxy, `revisit ${revisits}, ${name}`, { rowsDeadlineMs: 90_000 });
          if (!revisit.timedOut || samples.length === 0) samples.push(revisit);
          const ready = !revisit.timedOut && await probe.page.waitForFunction(() => (window as any).__smoke.read().composer === 'enabled', undefined, { timeout: 90_000 }).then(() => true, () => false);
          if (!ready) {
            // The person meant to send the message: a composer that never took it fails message-settles-once, as a held one does.
            recorder.mark('turn-sent', { condition: name, word, composer: revisit.timedOut ? 'no rows' : 'never enabled' });
            const page = await probe.report();
            await probe.close();
            return { revisit, samples, replied: false, page: { ...page, paints: [...samples.slice(0, -1), ...page.paints, ...(revisit.timedOut ? [revisit] : [])] } };
          }
          recorder.mark('turn-sent', { condition: name, word });
          schedule.push({ t: recorder.clock(), action: 'send', detail: { word } });
          await probe.send(`Reply with the single word ${word} and nothing else.`);
          const replied = await probe.waitForReplyContaining(word, 150_000 + condition.rttMs * 40);
          await probe.page.waitForTimeout(2000);
          await probe.snapshotKeys();
          const page = await probe.report();
          await probe.close();
          return { revisit, samples, replied, page: { ...page, paints: [...samples.slice(0, -1), ...page.paints] } };
        });
        const transcript = recorder.transcript();
        const forCondition = transcript.filter(entry => entry.t >= conditionStart);
        const verdicts = [
          firstPaintFromDeviceStore({ ...condition_.page, paints: condition_.page.paints.filter(paint => /^revisit/.test(paint.label) || paint.timedOut) }),
          // The condition is over: its message has left the page and settled, whether or not the model replied in time.
          messagesSettleOnce(forCondition),
          noDuplicateItemKey(forCondition, condition_.page),
          journalSequencesContiguous(forCondition),
          noSessionConnectionLabel(condition_.page),
        ];
        results.push({ label: name, results: verdicts });
        const painted = condition_.samples.filter(paint => paint.fromDeviceStore && !paint.timedOut).map(paint => paint.ms);
        const firstRowsMs = median(painted);
        context.log(`M1: ${name}: first rows on revisit, median ${firstRowsMs ?? 'none'} ms of ${condition_.samples.map(paint => paint.timedOut ? 'timed out' : paint.ms).join(', ')}, replied ${condition_.replied}`);
        (measurements.conditions as unknown[]).push({ name, revisit: condition_.revisit, revisits: condition_.samples, firstRowsMedianMs: firstRowsMs, replied: condition_.replied, retransmits: proxy.counts.retransmits, webSocketsCrossed: proxy.counts.webSocketsCrossed });
        // The budget's value is the median of every revisit that painted from the store, compared by the release gate with the last release's.
        if (firstRowsMs !== undefined && painted.length === condition_.samples.length) budgets.push({ check: 'first-paint-from-device-store', label: name, valueMs: firstRowsMs, budgetMs: FIRST_SCREEN_BUDGET_MS, samplesMs: painted });
        if (!condition_.revisit.timedOut && proxy.counts.webSocketsCrossed === 0) throw new Error(`No WebSocket crossed the proxy for ${name}; these would not be network results.`);
      } finally { await proxy.close(); }
    }
    return { measurements, invariants: mergeInvariantResults(results), schedule, transcript: recorder };
  },
};
