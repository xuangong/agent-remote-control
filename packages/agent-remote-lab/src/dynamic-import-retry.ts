// A dynamic import that failed stays failed for its address until the page reloads: Chromium and WebKit keep the failure in the page's
// module map, so a Retry could never fetch a lazy surface's chunk again. The build writes each dynamic import of its chunks as a call to
// `__arcImport` (`retryable-imports-plugin.ts`), which asks for an address that failed again with a query of its own, a new module.

declare global {
  // eslint-disable-next-line no-var
  var __arcImport: ((base: string, specifier: string) => Promise<unknown>) | undefined;
}

/** How many times each address failed, so each new attempt asks for an address the module map has not seen. */
const failures = new Map<string, number>();

/** Imports `specifier` relative to `base`, asking again under a new query for an address whose import failed before. */
export function retryableImport(base: string, specifier: string, load: (address: string) => Promise<unknown> = address => import(/* @vite-ignore */ address)): Promise<unknown> {
  const url = new URL(specifier, base).href;
  const failed = failures.get(url) ?? 0;
  const address = failed ? `${url}${url.includes('?') ? '&' : '?'}retry=${failed}` : url;
  return load(address).catch(failure => { failures.set(url, failed + 1); throw failure; });
}

globalThis.__arcImport = retryableImport;
