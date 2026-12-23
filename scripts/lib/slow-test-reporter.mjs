import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { countTiers, realStackTiers, tierOf } from './test-tiers.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/** Record the original timings for periodic review. Vitest owns failures and deadlines. */
export class SlowTestReporter {
  constructor({ history = join(root, '.tmp/slow-tests') } = {}) {
    this.history = history;
  }

  onInit(vitest) {
    this.configFile = vitest.vite?.config?.configFile || undefined;
  }

  onTestRunEnd(testModules) {
    const measured = [];
    const everything = [];
    for (const module of testModules) {
      const file = relative(root, module.moduleId);
      const tier = tierOf(file, module.project?.name);
      for (const test of module.children.allTests()) {
        const duration = test.diagnostic()?.duration;
        if (test.result().state === 'skipped' || duration === undefined) continue;
        const entry = { key: `${file} > ${test.fullName}`, file, name: test.fullName, tier, durationMs: Math.round(duration) };
        everything.push(entry);
        if (!realStackTiers.has(tier)) measured.push(entry);
      }
    }
    // Keep the seams' transport config separate from the package's main config.
    const config = this.configFile ? basename(this.configFile).replace(/^vitest\.?|config\.[mc]?[jt]s$/g, '').replace(/\.$/, '') : '';
    const name = basename(process.cwd()) + (config ? `.${config}` : '');
    const measuredAt = new Date().toISOString();
    const slowest = measured.filter(entry => entry.durationMs > 100).sort((a, b) => b.durationMs - a.durationMs);
    const report = {
      package: name, measuredAt, tests: measured.length,
      over300ms: slowest.filter(entry => entry.durationMs > 300).length,
      over1s: slowest.filter(entry => entry.durationMs > 1000).length,
      tiers: countTiers(everything), slowest,
    };
    try {
      const directory = process.env.ARC_SLOW_TEST_DIR || this.history;
      mkdirSync(directory, { recursive: true });
      if (process.env.ARC_SLOW_TEST_DIR) {
        // test:inventory consumes a snapshot per package and config.
        writeFileSync(join(directory, `${name}.json`), `${JSON.stringify(report, null, 1)}\n`);
      } else {
        appendFileSync(join(directory, `${measuredAt.slice(0, 10)}.jsonl`), `${JSON.stringify(report)}\n`);
      }
    } catch (error) {
      console.warn(`Could not record test timings for ${name}: ${error.message}`);
    }
  }
}
