import { fileURLToPath } from 'node:url';
import { build, type BuildOptions } from 'esbuild';

export interface FixtureBundle { script: string; css: string }

/**
 * Bundles a fixture page against the app source the way the app build treats it: every stylesheet a module imports,
 * including the ones behind a lazy import, lands in one CSS output, and fonts are inlined. A page serves `script` and
 * puts `css` in its document, so a lazily imported surface renders with its own styles.
 */
export async function bundleFixturePage(source: string, options: { nodeEnv?: 'production' | 'development'; define?: Record<string, string>; plugins?: BuildOptions['plugins'] } = {}): Promise<FixtureBundle> {
  const result = await build({
    stdin: { contents: source, loader: 'tsx', resolveDir: fileURLToPath(new URL('../src/', import.meta.url)) },
    bundle: true, write: false, outfile: 'fixture.js', format: 'iife', platform: 'browser',
    loader: { '.woff2': 'dataurl' }, plugins: options.plugins,
    define: { 'process.env.NODE_ENV': JSON.stringify(options.nodeEnv ?? 'production'), ...options.define },
  });
  return {
    script: result.outputFiles.find(file => file.path.endsWith('.js'))!.text,
    css: result.outputFiles.find(file => file.path.endsWith('.css'))?.text ?? '',
  };
}
