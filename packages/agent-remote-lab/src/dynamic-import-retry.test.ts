import { expect, it, vi } from 'vitest';
import { retryableImport } from './dynamic-import-retry.js';

it('asks for a chunk whose import failed under a new address each time, and keeps the address that worked', async () => {
  const load = vi.fn<(address: string) => Promise<unknown>>()
    .mockRejectedValueOnce(new TypeError('Failed to fetch dynamically imported module'))
    .mockRejectedValueOnce(new TypeError('Importing a module script failed.'))
    .mockResolvedValueOnce({ ok: true });
  const base = 'https://app.test/assets/App-1.js';
  await expect(retryableImport(base, './Palette-2.js', load)).rejects.toThrow();
  await expect(retryableImport(base, './Palette-2.js', load)).rejects.toThrow();
  await expect(retryableImport(base, './Palette-2.js', load)).resolves.toEqual({ ok: true });
  expect(load.mock.calls.map(([address]) => address)).toEqual(['https://app.test/assets/Palette-2.js', 'https://app.test/assets/Palette-2.js?retry=1', 'https://app.test/assets/Palette-2.js?retry=2']);
});

it('asks for a chunk that never failed at its own address', async () => {
  const load = vi.fn(async (_address: string) => ({}));
  await retryableImport('https://app.test/assets/index-1.js', './Search-3.js', load);
  expect(load).toHaveBeenCalledWith('https://app.test/assets/Search-3.js');
});
