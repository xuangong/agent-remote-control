// The ratchet on literal sizes in stylesheets: font sizes and corner radii are written as the Orchard tokens (--orchard-type-*-size,
// --orchard-radius-*), not as px. Each stylesheet has an allowlist entry with the count of each kind of literal it still holds; a count above
// its entry is a new literal, and one below it asks for the entry to be lowered, so the allowlist only falls. A stylesheet without an entry
// holds none. Colour literals are held to zero outside ui/tokens.css by agent-remote-lab/src/ui/stylesheets.test.ts. The token files
// (ui/tokens.css, theme/theme.css) define the values and are not scanned.
// Held by agent-remote-lab/src/ui/style-literals.test.ts and run alone by `node scripts/lint-style-literals.mjs`.
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

export const allowlistPath = 'packages/agent-remote-lab/src/ui/style-literal-allowlist.json';
export const kinds = ['fontSize', 'fontShorthand', 'radius'];
const roots = ['packages/agent-remote-lab/src', 'packages/agent-client-web/src'];
const tokenFiles = ['packages/agent-remote-lab/src/ui/tokens.css', 'packages/agent-client-web/src/theme/theme.css'];

function stylesheets(directory) {
  return readdirSync(directory).flatMap(name => {
    const path = join(directory, name);
    return statSync(path).isDirectory() ? stylesheets(path) : name.endsWith('.css') ? [path] : [];
  });
}
const uncommented = text => text.replace(/\/\*[\s\S]*?\*\//g, comment => comment.replace(/[^\n]/g, ' '));
const px = /(?<![\w.-])\d*\.?\d+px\b/;

/** The count of each kind of literal size in a stylesheet's text, omitting the kinds it has none of. Each declaration counts once. */
export function countLiterals(text) {
  const counts = { fontSize: 0, fontShorthand: 0, radius: 0 };
  for (const [, property, value] of uncommented(text).matchAll(/(?<![\w-])((?:border-(?:top|bottom|start|end)-(?:left|right|start|end)-)?(?:font-size|font|border-radius|border-[a-z]+-[a-z]+-radius))\s*:([^;}]*)/g)) {
    if (property === 'font-size' && px.test(value)) counts.fontSize++;
    // A shorthand's size is the length before the family; a px line height after a slash is not a size.
    else if (property === 'font' && px.test(value.replace(/\/\s*\d*\.?\d+px/g, ''))) counts.fontShorthand++;
    else if (property.endsWith('radius') && px.test(value)) counts.radius++;
  }
  return Object.fromEntries(Object.entries(counts).filter(([, count]) => count > 0));
}

/** Each scanned stylesheet of the repository at `root` that holds a literal, by its path from the repository root, with its counts. */
export function literalCounts(root) {
  return Object.fromEntries(roots.flatMap(base => stylesheets(join(root, base)))
    .map(path => [relative(root, path).split(sep).join('/'), countLiterals(readFileSync(path, 'utf8'))])
    .filter(([path, counts]) => Object.keys(counts).length > 0 && !tokenFiles.includes(path))
    .sort(([a], [b]) => a.localeCompare(b)));
}

const advice = { fontSize: 'use var(--orchard-type-<step>-size)', fontShorthand: 'use var(--orchard-type-<step>-size) in the font shorthand', radius: 'use var(--orchard-radius-<name>)' };
/** A message for each stylesheet and kind whose count differs from its entry: above it is a new literal, below it a stale entry. */
export function differences(counts, allowlist) {
  const paths = [...new Set([...Object.keys(counts), ...Object.keys(allowlist)])].sort();
  return paths.flatMap(path => kinds.flatMap(kind => {
    const have = counts[path]?.[kind] ?? 0, allowed = allowlist[path]?.[kind] ?? 0;
    if (have > allowed) return [`${path} has ${have} literal px ${kind} declarations, allowed ${allowed}: ${advice[kind]}`];
    if (have < allowed) return [`${path} has ${have} literal px ${kind} declarations, the allowlist says ${allowed}: lower it with node scripts/lint-style-literals.mjs --lower`];
    return [];
  }));
}

export function render(file, counts) {
  return `${JSON.stringify({ ...file, allowlist: counts }, null, 2)}\n`;
}

/** Writes the allowlist of the repository at `root` as the current counts, never raising an entry; says whether it changed the file. */
export function lowerAllowlist(root) {
  const path = join(root, allowlistPath);
  const before = readFileSync(path, 'utf8');
  const file = JSON.parse(before);
  const next = Object.fromEntries(Object.entries(literalCounts(root)).map(([name, found]) =>
    [name, Object.fromEntries(Object.entries(found).map(([kind, count]) => [kind, Math.min(count, file.allowlist[name]?.[kind] ?? 0)]).filter(([, count]) => count > 0))]).filter(([, found]) => Object.keys(found).length > 0));
  const after = render(file, next);
  if (after !== before) writeFileSync(path, after);
  return after !== before;
}
