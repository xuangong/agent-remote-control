import type { Plugin } from 'vite';

/** A chunk of the build as this plugin reads it: its name, the chunks it imports statically and the stylesheets it loads. */
export interface StyledChunk { readonly name?: string; readonly imports?: readonly string[]; readonly css?: readonly string[] }

/** The stylesheets that a chunk and the chunks it imports statically load with them, each once, in import order. */
export function stylesheetsOf(chunks: ReadonlyMap<string, StyledChunk>, name: string): string[] {
  const start = [...chunks].find(([, chunk]) => chunk.name === name);
  if (!start) throw new Error(`No chunk ${name} to link the stylesheets of.`);
  const seen = new Set<string>(), sheets: string[] = [];
  const visit = (fileName: string) => {
    if (seen.has(fileName)) return;
    seen.add(fileName);
    const chunk = chunks.get(fileName);
    for (const next of chunk?.imports ?? []) visit(next);
    for (const sheet of chunk?.css ?? []) if (!sheets.includes(sheet)) sheets.push(sheet);
  };
  visit(start[0]);
  return sheets;
}

/**
 * Links stylesheets from the page just before the stylesheets it links already (or at the end of its head), and skips one it links
 * already. The cascade keeps the order the preload helper gave them: it appended a chunk's stylesheets to the head, so they came before
 * the entry's, which `launch-screen-plugin.ts` moves to the end of the body.
 */
export function linkStylesheets(html: string, hrefs: readonly string[]): string {
  const missing = hrefs.filter(href => !html.includes(`href="${href}"`));
  if (!missing.length) return html;
  const links = missing.map(href => `<link rel="stylesheet" crossorigin href="${href}">`).join('\n    ');
  const firstSheet = html.search(/<link rel="stylesheet"/);
  if (firstSheet >= 0) return `${html.slice(0, firstSheet)}${links}\n    ${html.slice(firstSheet)}`;
  if (!html.includes('</head>')) throw new Error('The page has no head to link its stylesheets from.');
  return html.replace('</head>', `  ${links}\n  </head>`);
}

/**
 * Links the stylesheets of a chunk that the entry imports at once (the workbench's `App`) from the page itself. Vite's preload helper
 * holds an `import()` until the chunk's stylesheets have loaded when it has to add them itself, so the fetch and compile of the largest
 * chunk waited for a stylesheet and for the entry's first render. With the stylesheets on the page the helper finds them linked and
 * imports the chunk at once; its stylesheets load beside the entry's, before anything of the chunk renders.
 */
export function startChunkStyles(name: string): Plugin {
  let base = '/';
  return {
    name: 'orchard-start-chunk-styles',
    apply: 'build',
    configResolved(config) { base = config.base; },
    transformIndexHtml: {
      order: 'post',
      handler(html, context) {
        if (!context.bundle) return html;
        const chunks = new Map(Object.values(context.bundle).flatMap(item => item.type === 'chunk'
          ? [[item.fileName, { name: item.name, imports: item.imports, css: [...item.viteMetadata?.importedCss ?? []] }] as const] : []));
        return linkStylesheets(html, stylesheetsOf(chunks, name).map(sheet => `${base}${sheet}`));
      },
    },
  };
}
