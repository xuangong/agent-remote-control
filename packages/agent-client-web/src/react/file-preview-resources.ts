import type { MarkdownResourceContext } from './local-resource.js';

export function createFilePreviewResourceContext(
  context: MarkdownResourceContext,
  documentLocator: string,
  sourceLocator: string | undefined,
  scopeKey: string,
): MarkdownResourceContext {
  const directoryEnd = Math.max(documentLocator.lastIndexOf('/'), documentLocator.lastIndexOf('\\')) + 1;
  const resolveResource = context.resolveResource;
  const readRange = context.readRange;
  // A path relative to the previewed document names a file beside it, for every read.
  const located = (locator: string, source: string | undefined): [string, string | undefined] =>
    source !== documentLocator || !isRelativeLocator(documentLocator) || !isRelativeLocator(locator)
      ? [locator, source === documentLocator ? localSourceLocator(source) : source]
      : [documentLocator.slice(0, directoryEnd) + locator, sourceLocator];
  return {
    ...context,
    scopeKey,
    readRange: readRange ? (locator, source, offset, length) => readRange(...located(locator, source), offset, length) : undefined,
    // Keep encoded characters and parent segments for the Host's path policy.
    resolveResource: resolveResource ? (locator, source, options) => resolveResource(...located(locator, source), ...(options ? [options] : [])) : undefined,
  };
}

function isRelativeLocator(locator: string): boolean {
  return !!locator && !/^[/\\]|^[a-z][a-z\d+.-]*:/i.test(locator);
}

function localSourceLocator(locator: string): string {
  if (!/^[/\\]|^[a-z]:[/\\]/i.test(locator)) return locator;
  // The Host decodes file locators but uses ordinary source paths directly.
  try { return decodeURI(locator); } catch { return locator; }
}
