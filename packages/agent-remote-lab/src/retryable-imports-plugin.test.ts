import { expect, it } from 'vitest';
import { retryableImports } from '../retryable-imports-plugin.js';

it('routes each dynamic import of a sibling chunk through __arcImport, relative to the importing chunk', () => {
  expect(retryableImports('const a=()=>import("./CommandPalette-C38ghwBi.js"),b=()=>import(\'./App-QQDNq821.js\');'))
    .toBe('const a=()=>__arcImport(import.meta.url,"./CommandPalette-C38ghwBi.js"),b=()=>__arcImport(import.meta.url,\'./App-QQDNq821.js\');');
});

it('leaves static imports, other addresses and computed imports alone', () => {
  const code = 'import{a}from"./index-x.js";import("https://example.com/x.js");import(address);t.import("./y.js")';
  expect(retryableImports(code)).toBe('import{a}from"./index-x.js";import("https://example.com/x.js");import(address);t.import("./y.js")');
});
