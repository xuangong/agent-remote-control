import type { Plugin } from 'vite';

/** A dynamic import of a sibling chunk as the build writes it: `import("./Name-hash.js")`. */
const SIBLING_IMPORT = /(?<![.\w$])import\((["'])(\.\/[\w.-]+\.js)\1\)/g;

/** Rewrites each dynamic import of a sibling chunk as `__arcImport(import.meta.url, "./Name-hash.js")` (`src/dynamic-import-retry.ts`). */
export function retryableImports(code: string): string {
  return code.replace(SIBLING_IMPORT, (_match, quote: string, path: string) => `__arcImport(import.meta.url,${quote}${path}${quote})`);
}

/**
 * Makes every lazily loaded chunk retryable: a browser keeps a failed `import()` failed for its address until the page reloads, so the
 * build routes each one through `__arcImport`, which the entry defines before it loads anything. It runs after Vite's own analysis has
 * written the imports with their final file names, and before the bundle budget measures the chunks.
 */
export function retryableImportsPlugin(): Plugin {
  return {
    name: 'agent-remote-retryable-imports',
    apply: 'build',
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        for (const item of Object.values(bundle)) if (item.type === 'chunk') item.code = retryableImports(item.code);
      },
    },
  };
}
