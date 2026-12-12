import { randomBytes } from 'node:crypto';
import { expect, it } from 'vitest';
import { BUNDLE_HEADROOM_WARNING_BYTES, gzipSize, measureBundle } from '../bundle-budget.js';

// Random text does not compress, so its gzip size is close to its length.
const code = (bytes: number) => randomBytes(bytes).toString('base64').slice(0, bytes);
const chunks = [
  { fileName: 'assets/index-a.js', name: 'index', isEntry: true, code: code(20_000) },
  { fileName: 'assets/App-b.js', name: 'App', isEntry: false, code: code(50_000) },
  { fileName: 'assets/jsQR-c.js', name: 'jsQR', isEntry: false, code: code(40_000) },
];

it('measures each chunk gzip-compressed and passes the chunks within their budgets', () => {
  const result = measureBundle(chunks, [{ chunk: 'entry', gzipBytes: 30_000 }, { chunk: 'App', gzipBytes: 60_000 }]);
  expect(result.exceeded).toEqual([]);
  expect(result.chunks.map(chunk => chunk.name)).toEqual(['index', 'App', 'jsQR']);
  for (const chunk of result.chunks) expect(chunk.gzipBytes).toBeGreaterThan(0);
});

it('names the chunk over its budget and a budget whose chunk no longer exists', () => {
  const result = measureBundle(chunks, [{ chunk: 'entry', gzipBytes: 10_000 }, { chunk: 'Workbench', gzipBytes: 60_000 }]);
  expect(result.exceeded).toHaveLength(2);
  expect(result.exceeded[0]).toMatch(/^assets\/index-a\.js is \d+\.\d KB gzip, over its 10\.0 KB budget \(entry\)/);
  expect(result.exceeded[1]).toBe('No chunk Workbench to measure: update the bundle budget with the chunk it means.');
});

it('compresses repetitive code well below its length', () => {
  const [chunk] = measureBundle([{ fileName: 'a.js', name: 'App', isEntry: false, code: 'const a = 1;\n'.repeat(10_000) }], []).chunks;
  expect(chunk!.gzipBytes).toBeLessThan(2_000);
});

// Code-like text from a seeded generator: the same 200 KB on every run and every platform.
function seededCode(): string {
  const words = ['const', 'return', 'function', 'await', 'props', 'state', 'chunk', '=>', '{', '}', '(', ')', ';', '\n', 'if', 'else', 'item', 'name', '0', '1'];
  let seed = 1;
  let text = '';
  while (text.length < 200_000) {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    text += `${words[Math.floor(seed / 2147483648 * words.length)]} `;
  }
  return text;
}

it('measures the same bytes to the same size on every platform, so a budget passes or fails alike on the Mac and on Linux', () => {
  // The size of this input under pako's level-9 gzip. Node's zlib gives another number on macOS (40,987 there) and on other builds.
  expect(gzipSize(seededCode())).toBe(40_994);
  expect(measureBundle([{ fileName: 'a.js', name: 'App', isEntry: false, code: seededCode() }], []).chunks[0]!.gzipBytes).toBe(40_994);
});

it('warns on a chunk within its budget but less than the headroom under it, and not on one with room', () => {
  const [, app] = measureBundle(chunks, []).chunks;
  const close = measureBundle(chunks, [{ chunk: 'App', gzipBytes: app!.gzipBytes + BUNDLE_HEADROOM_WARNING_BYTES - 1 }]);
  expect(close.exceeded).toEqual([]);
  expect(close.warnings).toHaveLength(1);
  expect(close.warnings[0]).toMatch(/^assets\/App-b\.js is \d+\.\d KB gzip, 10\.0 KB under its \d+\.\d KB budget \(App\), less than 10\.0 KB/);
  const roomy = measureBundle(chunks, [{ chunk: 'App', gzipBytes: app!.gzipBytes + BUNDLE_HEADROOM_WARNING_BYTES }]);
  expect(roomy.warnings).toEqual([]);
  const over = measureBundle(chunks, [{ chunk: 'App', gzipBytes: app!.gzipBytes - 1 }]);
  expect(over.exceeded).toHaveLength(1);
  expect(over.warnings).toEqual([]);
});
