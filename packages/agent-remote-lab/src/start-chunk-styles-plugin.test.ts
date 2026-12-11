// @vitest-environment node
import { expect, it } from 'vitest';
import { linkStylesheets, stylesheetsOf, type StyledChunk } from '../start-chunk-styles-plugin.js';
import { stylesheetsAfterLaunchScreen } from '../launch-screen-plugin.js';

const chunks = new Map<string, StyledChunk>([
  ['assets/index-1.js', { name: 'index', css: ['assets/index-1.css'] }],
  ['assets/App-1.js', { name: 'App', imports: ['assets/locale-1.js', 'assets/shared-1.js'], css: ['assets/App-1.css'] }],
  ['assets/locale-1.js', { name: 'locale', imports: ['assets/shared-1.js'] }],
  ['assets/shared-1.js', { name: 'shared', css: ['assets/shared-1.css', 'assets/App-1.css'] }],
  ['assets/Settings-1.js', { name: 'Settings', css: ['assets/Settings-1.css'] }],
]);

it('finds the stylesheets a chunk and its static imports load, each once, and none of a chunk it does not import', () => {
  expect(stylesheetsOf(chunks, 'App')).toEqual(['assets/shared-1.css', 'assets/App-1.css']);
  expect(() => stylesheetsOf(chunks, 'Missing')).toThrow('No chunk Missing');
});

const page = '<html><head><script type="module" crossorigin src="/assets/index-1.js"></script><link rel="stylesheet" crossorigin href="/assets/index-1.css"></head><body><div id="root"></div><div id="launch"></div></body></html>';

it('links the chunk\'s stylesheets before the entry\'s, the order the preload helper gave the cascade, and ends after the launch screen', () => {
  const linked = stylesheetsAfterLaunchScreen(linkStylesheets(page, ['/assets/shared-1.css', '/assets/App-1.css']));
  const [head = '', body = ''] = linked.split('<body>');
  expect(head).not.toContain('stylesheet');
  const order = ['id="launch"', '/assets/shared-1.css', '/assets/App-1.css', '/assets/index-1.css'].map(text => body.indexOf(text));
  expect(order.every(at => at >= 0)).toBe(true);
  expect([...order].sort((a, b) => a - b)).toEqual(order);
});

it('adds no second link for a stylesheet the page links already, and links from the head of a page that links none', () => {
  expect(linkStylesheets(page, ['/assets/index-1.css'])).toBe(page);
  const bare = '<html><head><title>Orchard</title></head><body></body></html>';
  expect(linkStylesheets(bare, ['/assets/App-1.css'])).toContain('<link rel="stylesheet" crossorigin href="/assets/App-1.css">\n  </head>');
});
