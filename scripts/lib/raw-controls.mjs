// The ratchet on raw controls: feature code composes the kit (agent-client-web/primitives and agent-remote-lab/src/ui), and writes no bare
// <button>, <input>, <select>, <textarea> or <table> of its own. Each source file has an allowlist entry with the count of each tag it
// still holds; a count above its entry is a new raw control, and one below it asks for the entry to be lowered, so the allowlist only falls.
// A file without an entry holds none. The kit itself (primitives, ui) is where the raw elements belong and is not scanned.
// Held by agent-remote-lab/src/ui/raw-controls.test.ts and run alone by `node scripts/lint-raw-controls.mjs`.
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

export const allowlistPath = 'packages/agent-remote-lab/src/ui/raw-control-allowlist.json';
export const tags = ['button', 'input', 'select', 'textarea', 'table'];
const roots = ['packages/agent-remote-lab/src', 'packages/agent-client-web/src'];
const kit = ['packages/agent-remote-lab/src/ui/', 'packages/agent-client-web/src/primitives/', 'packages/agent-client-web/src/test/', 'packages/agent-remote-lab/src/test/'];

function sources(directory) {
  return readdirSync(directory).flatMap(name => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx$/.test(name) && !/\.test\.tsx$/.test(name) ? [path] : [];
  });
}
/** The text without block comments and whole-line comments, so a tag named in prose is not a use. */
const uncommented = text => text.replace(/\/\*[\s\S]*?\*\//g, comment => comment.replace(/[^\n]/g, ' ')).replace(/^\s*\/\/.*$/gm, '');

/** The count of each raw tag in `text`, omitting the tags it has none of. */
export function countTags(text) {
  const code = uncommented(text);
  return Object.fromEntries(tags.map(tag => [tag, code.match(new RegExp(`<${tag}(?![\\w-])`, 'g'))?.length ?? 0]).filter(([, count]) => count > 0));
}

/** Each scanned file of the repository at `root` that holds a raw control, by its path from the repository root, with its counts. */
export function rawControlCounts(root) {
  return Object.fromEntries(roots.flatMap(base => sources(join(root, base)))
    .map(path => [relative(root, path).split(sep).join('/'), countTags(readFileSync(path, 'utf8'))])
    .filter(([path, counts]) => Object.keys(counts).length > 0 && !kit.some(prefix => path.startsWith(prefix)))
    .sort(([a], [b]) => a.localeCompare(b)));
}

/** A message for each file and tag whose count differs from its entry: above it is a new raw control, below it a stale entry. */
export function differences(counts, allowlist) {
  const paths = [...new Set([...Object.keys(counts), ...Object.keys(allowlist)])].sort();
  return paths.flatMap(path => tags.flatMap(tag => {
    const have = counts[path]?.[tag] ?? 0, allowed = allowlist[path]?.[tag] ?? 0;
    if (have > allowed) return [`${path} has ${have} <${tag}>, allowed ${allowed}: use the kit (Button, Field, TextInput, Select, TextArea, DataTable) instead`];
    if (have < allowed) return [`${path} has ${have} <${tag}>, the allowlist says ${allowed}: lower it with node scripts/lint-raw-controls.mjs --lower`];
    return [];
  }));
}

/** The text of the allowlist file for `counts`. */
export function render(file, counts) {
  return `${JSON.stringify({ ...file, allowlist: counts }, null, 2)}\n`;
}

/** Writes the allowlist of the repository at `root` as the current counts, never raising an entry; says whether it changed the file. */
export function lowerAllowlist(root, { raise = false } = {}) {
  const path = join(root, allowlistPath);
  const before = readFileSync(path, 'utf8');
  const file = JSON.parse(before);
  const counts = rawControlCounts(root);
  const next = raise ? counts : Object.fromEntries(Object.entries(counts).map(([name, found]) =>
    [name, Object.fromEntries(Object.entries(found).map(([tag, count]) => [tag, Math.min(count, file.allowlist[name]?.[tag] ?? 0)]).filter(([, count]) => count > 0))]).filter(([, found]) => Object.keys(found).length > 0));
  const after = render(file, next);
  if (after !== before) writeFileSync(path, after);
  return after !== before;
}
