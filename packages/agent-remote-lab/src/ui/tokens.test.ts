// @vitest-environment node
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const source = readFileSync(new URL('./tokens.css', import.meta.url), 'utf8');

/** The index of the first `text` at or after `from` in the token stylesheet; throws when there is none. */
function find(text: string, from = 0): number {
  const index = source.indexOf(text, from);
  if (index < 0) throw new Error(`tokens.css has no "${text}" at or after offset ${from}`);
  return index;
}

/** The declarations of the first `:root` block in the token stylesheet at or after `from`, as written. */
function block(from: number): Map<string, string> {
  const open = find(':root', from);
  const close = find('}', open); // Assumes a flat `:root` block: it ends at the first `}`.
  const body = source.slice(find('{', open) + 1, close).replace(/\/\*[\s\S]*?\*\//g, '');
  return new Map([...body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map(match => [match[1]!, match[2]!.trim()]));
}
/** The two arguments of `light-dark(a, b)`, split at its top-level comma; undefined for any other value. */
function lightDark(value: string): [string, string] | undefined {
  if (!value.startsWith('light-dark(') || !value.endsWith(')')) return undefined;
  const inner = value.slice('light-dark('.length, -1);
  let depth = 0;
  for (let index = 0; index < inner.length; index++) {
    if (inner[index] === '(') depth++;
    else if (inner[index] === ')') depth--;
    else if (inner[index] === ',' && depth === 0) return [inner.slice(0, index).trim(), inner.slice(index + 1).trim()];
  }
  throw new Error(`${value} has no top-level comma`);
}
/** What each token computes to in one appearance: its pair's side, with `var(--ui-*)` references expanded. */
function resolve(declared: Map<string, string>, side: 0 | 1): Map<string, string> {
  const value = (name: string): string => {
    const written = declared.get(name);
    if (written === undefined) throw new Error(`tokens.css does not define ${name}`);
    const chosen = lightDark(written)?.[side] ?? written;
    return chosen.replace(/var\((--ui-[\w-]+)\)/g, (_all, reference: string) => value(reference));
  };
  return new Map([...declared.keys()].map(name => [name, value(name)]));
}
const reducedAt = find('@media (prefers-reduced-motion: reduce)');
const declared = block(0);
const light = resolve(declared, 0);
const dark = resolve(declared, 1);

function luminance(hex: string): number {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) throw new Error(`${hex} is not a #rrggbb color`);
  const channel = (index: number) => {
    const value = parseInt(hex.slice(1 + index * 2, 3 + index * 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2);
}
function contrast(a: string, b: string): number {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (high + 0.05) / (low + 0.05);
}
/** What `color-mix(in srgb, a <weightOfA>, b)` gives for two #rrggbb colors: each 0–255 channel interpolates linearly. */
function mix(a: string, b: string, weightOfA: number): string {
  const channels = (hex: string) => {
    if (!/^#[0-9a-f]{6}$/i.test(hex)) throw new Error(`${hex} is not a #rrggbb color`);
    return [1, 3, 5].map(start => parseInt(hex.slice(start, start + 2), 16));
  };
  const other = channels(b);
  return `#${channels(a).map((value, index) => Math.round(value * weightOfA + other[index]! * (1 - weightOfA)).toString(16).padStart(2, '0')).join('')}`;
}

/** A token such as `rgb(120 120 128 / 0.12)` painted over a #rrggbb surface. */
function over(token: string, surface: string): string {
  const match = /^rgb\((\d+) (\d+) (\d+) \/ ([\d.]+)\)$/.exec(token);
  if (!match) throw new Error(`${token} is not an rgb(r g b / a) color`);
  const hex = `#${[match[1], match[2], match[3]].map(value => Number(value).toString(16).padStart(2, '0')).join('')}`;
  return mix(hex, surface, Number(match[4]));
}

const surfaces = ['--ui-background', '--ui-background-grouped', '--ui-background-elevated', '--ui-sidebar', '--ui-selection'];
const texts = ['--ui-label', '--ui-label-secondary', '--ui-accent-text', '--ui-status-failure', '--ui-status-success', '--ui-status-attention', '--ui-status-working'];
const syntaxColors = ['--ui-syntax-keyword', '--ui-syntax-string', '--ui-syntax-literal', '--ui-syntax-comment', '--ui-syntax-type', '--ui-syntax-definition'];

it('keeps every token at its value from before the light-dark() pairs, so no screen changes colour', () => {
  const frozen = JSON.parse(readFileSync(new URL('./legacy-tokens.frozen.json', import.meta.url), 'utf8')) as { light: Record<string, string>; dark: Record<string, string> };
  const picked = (tokens: Map<string, string>) => Object.fromEntries(Object.keys(frozen.light).map(name => [name, tokens.get(name)]));
  expect(picked(light), 'light').toEqual(frozen.light);
  expect(picked(dark), 'dark').toEqual(frozen.dark);
});

it('declares each color once, follows the system and lets data-theme pin an appearance', () => {
  expect(source.slice(0, reducedAt).match(/:root\s*\{/g), 'one :root block of tokens').toHaveLength(1);
  expect(source).not.toContain('prefers-color-scheme');
  expect(source).toContain('color-scheme: light dark');
  expect(source).toContain(':root[data-theme="light"] { color-scheme: light; }');
  expect(source).toContain(':root[data-theme="dark"] { color-scheme: dark; }');
});

it.each([['light', light], ['dark', dark]] as const)('keeps %s text readable on every surface (WCAG AA)', (_appearance, tokens) => {
  for (const text of texts) for (const surface of surfaces) {
    expect(contrast(tokens.get(text)!, tokens.get(surface)!), `${text} on ${surface}`).toBeGreaterThanOrEqual(4.5);
  }
  expect(contrast(tokens.get('--ui-on-accent')!, tokens.get('--ui-accent')!)).toBeGreaterThanOrEqual(4.5);
  expect(contrast(tokens.get('--ui-on-attention')!, tokens.get('--ui-status-attention')!)).toBeGreaterThanOrEqual(4.5);
  expect(contrast(tokens.get('--ui-on-failure')!, tokens.get('--ui-status-failure')!), 'failure ink on failure fill').toBeGreaterThanOrEqual(4.5);
  expect(contrast(tokens.get('--ui-code-text')!, tokens.get('--ui-code-background')!), 'code text on code background').toBeGreaterThanOrEqual(4.5);
  // The read-only source viewer sits on the background, or on the elevated background inside a raised panel.
  for (const syntax of syntaxColors) for (const surface of ['--ui-background', '--ui-background-elevated']) {
    expect(contrast(tokens.get(syntax)!, tokens.get(surface)!), `${syntax} on ${surface}`).toBeGreaterThanOrEqual(4.5);
  }
  // The Send button and the Session View's --agent-on-signal set the surface color on the action fill, --ui-accent-text.
  expect(contrast(tokens.get('--ui-background')!, tokens.get('--ui-accent-text')!), 'surface ink on the action fill').toBeGreaterThanOrEqual(4.5);
  // app.css mixes --agent-setting-pending-surface from the attention color at 8% over --obs-surface, which is --ui-background.
  const pending = mix(tokens.get('--ui-status-attention')!, tokens.get('--ui-background')!, 0.08);
  expect(contrast(tokens.get('--ui-status-attention')!, pending), `attention text on the pending-setting surface ${pending}`).toBeGreaterThanOrEqual(4.5);
  for (const surface of ['--ui-background', '--ui-background-grouped', '--ui-sidebar']) {
    expect(contrast(tokens.get('--ui-control-border')!, tokens.get(surface)!), `control border on ${surface}`).toBeGreaterThanOrEqual(3);
    expect(contrast(tokens.get('--ui-focus-ring')!, tokens.get(surface)!), `focus ring on ${surface}`).toBeGreaterThanOrEqual(3);
  }
});

it.each([['light', light], ['dark', dark]] as const)('keeps %s state colors readable on their fills', (_appearance, tokens) => {
  const t = (name: string) => tokens.get(name)!;
  expect(contrast(t('--ui-on-accent'), t('--ui-accent-hover')), 'primary hover').toBeGreaterThanOrEqual(4.5);
  for (const surface of ['--ui-background', '--ui-background-grouped', '--ui-background-elevated', '--ui-sidebar']) {
    for (const fill of ['--ui-fill', '--ui-fill-strong']) {
      expect(contrast(t('--ui-failure-on-fill'), over(t(fill), t(surface))), `destructive on ${fill} over ${surface}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(t('--ui-label'), over(t(fill), t(surface))), `label on ${fill} over ${surface}`).toBeGreaterThanOrEqual(4.5);
    }
  }
  const hoveredRow = over(t('--ui-row-hover'), t('--ui-sidebar'));
  expect(contrast(t('--ui-label'), hoveredRow), 'row title on a hovered row').toBeGreaterThanOrEqual(4.5);
  expect(contrast(t('--ui-label-secondary'), hoveredRow), 'row subtitle on a hovered row').toBeGreaterThanOrEqual(4.5);
  for (const [name, surface] of [...['--ui-sidebar', '--ui-background', '--ui-selection'].map(name => [name, t(name)]), ['a hovered row', hoveredRow]]) {
    expect(contrast(t('--ui-accent-text'), surface!), `unread dot on ${name}`).toBeGreaterThanOrEqual(3);
  }
});

it('turns motion off when the system asks for reduced motion', () => {
  const reduced = block(reducedAt);
  expect(Object.fromEntries(reduced)).toMatchObject({ '--ui-duration-short': '0ms' });
});

const app = readFileSync(new URL('../app.css', import.meta.url), 'utf8');
const shared = readFileSync(new URL('../../../agent-client-web/src/styles.css', import.meta.url), 'utf8');

/** The app.css text from `opening` up to the first `}` after it; throws when either is missing. */
function appRule(opening: string): string {
  const start = app.indexOf(opening);
  if (start < 0) throw new Error(`app.css has no "${opening}"`);
  const end = app.indexOf('}', start);
  if (end < 0) throw new Error(`app.css has no "}" after "${opening}"`);
  return app.slice(start, end);
}

it('maps the Lab variables and the Session View code colors onto the tokens', () => {
  const lab = [...appRule(':root {').matchAll(/(--obs-[\w-]+)\s*:\s*([^;]+);/g)];
  expect(lab.length, '--obs-* variables in the app.css :root block').toBeGreaterThanOrEqual(20);
  for (const [, name, value] of lab) {
    expect(value!.trim(), name).toMatch(/^var\(--ui-[\w-]+\)$|^color-mix\(in \w+, var\(--[\w-]+\) \d+%, var\(--[\w-]+\)\)$/);
  }
  const mapping = appRule('.lab-shell, .lab-session-view, .agent-image-preview, .agent-preview-browser {');
  for (const name of ['--agent-panel-raised', '--agent-code-block-background', '--agent-code-block-text', '--agent-code-background', '--agent-overlay-shadow',
    '--agent-shadow-ink', '--agent-backdrop', '--agent-running']) {
    expect(mapping, name).toMatch(new RegExp(`${name}\\s*:\\s*var\\(--ui-`));
  }
  // The pairs the WCAG test checks as the surface ink on the action fill and as the pending-setting surface.
  expect(appRule(':root {')).toContain('--obs-surface: var(--ui-background);');
  expect(appRule(':root {')).toContain('--obs-action: var(--ui-accent-text);');
  expect(mapping).toContain('--agent-signal: var(--obs-action);');
  expect(mapping).toContain('--agent-on-signal: var(--obs-surface);');
  expect(mapping).toContain('--agent-setting-pending-surface: color-mix(in srgb, var(--ui-status-attention) 8%, var(--obs-surface));');
  expect(shared).toMatch(/\.agent-markdown pre \{[^}]*background: var\(--agent-code-block-background\)/);
  expect(shared).toMatch(/\.agent-markdown pre \{[^}]*color: var\(--agent-code-block-text\)/);
});

it('holds the legacy accent, type and radius tokens equal to the Orchard tokens, so there is one accent and one scale', async () => {
  const { orchardColors, orchardRadii, orchardType } = await import('@orchardworks/agent-client-web/theme');
  const colors = [['--ui-accent', 'brand'], ['--ui-accent-text', 'link'], ['--ui-accent-hover', 'brand-hover'], ['--ui-on-accent', 'on-brand'],
    ['--ui-focus-ring', 'focus'], ['--ui-selection', 'tint'], ['--ui-status-working', 'link']] as const;
  for (const [legacy, orchard] of colors) {
    expect(light.get(legacy), `${legacy} in light`).toBe(orchardColors[orchard].light);
    expect(dark.get(legacy), `${legacy} in dark`).toBe(orchardColors[orchard].dark);
  }
  const sizes = [['--ui-size-title', 'title'], ['--ui-size-headline', 'headline'], ['--ui-size-body', 'body'], ['--ui-size-callout', 'footnote'], ['--ui-size-caption', 'caption']] as const;
  for (const [legacy, step] of sizes) expect(light.get(legacy), legacy).toBe(`${orchardType[step].size}px`);
  expect([light.get('--ui-radius-control'), light.get('--ui-radius-pane'), light.get('--ui-radius-sheet')])
    .toEqual([`${orchardRadii.control}px`, `${orchardRadii.card}px`, `${orchardRadii.panel}px`]);
});
