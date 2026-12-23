import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Rows of figures, each a shade apart (issue #1449, docs/ui-rules.md rule 57): the words read on both shades and on the total, in light
// and dark, and the shading is in one place.

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
const theme = read('../theme.css');
const [light = '', dark = ''] = [theme, theme.slice(theme.indexOf(":root[data-theme='dark'] {\n  --color-bg"))];

type Rgb = [number, number, number];
const hex = (v: string): Rgb => [1, 3, 5].map((i) => parseInt(v.slice(i, i + 2), 16)) as Rgb;

/** The value of a token, followed through var(); a dark one that is not set is the light one. */
function token(name: string, themeOf: string): string {
  const found = new RegExp(`--${name}: ([^;]+);`).exec(themeOf)?.[1] ?? new RegExp(`--${name}: ([^;]+);`).exec(light)?.[1] ?? '';
  const next = /^var\(--([\w-]+)\)$/.exec(found)?.[1];
  return next ? token(next, themeOf) : found;
}

const luminance = (c: Rgb) => {
  const [r, g, b] = c.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: Rgb, b: Rgb) => {
  const [hi = 0, lo = 0] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

function over(surface: Rgb, shade: string): Rgb {
  const [r = 0, g = 0, b = 0, a = 0] = (/rgba\(([^)]+)\)/.exec(shade)?.[1] ?? '').split(',').map(Number);
  return surface.map((v, i) => v * (1 - a) + ([r, g, b][i] ?? 0) * a) as Rgb;
}

describe.each([['light', light], ['dark', dark]] as const)('rows of figures in the %s theme', (_name, themeOf) => {
  const surface = hex(token('color-surface', themeOf));
  const shaded = over(surface, token('color-row-shade', themeOf));
  const alt = hex(token('color-row-alt', themeOf));
  const total = hex(token('color-row-total', themeOf));

  it.each(['color-text', 'color-text-muted', 'color-danger', 'color-warning', 'color-success', 'color-link'])('reads %s at 4.5 to 1 on both shades and on the total', (name) => {
    for (const on of [surface, shaded, alt, total]) expect(contrast(hex(token(name, themeOf)), on)).toBeGreaterThanOrEqual(4.5);
  });

  it('shows a row under the pointer or a finger on both shades, its words still at 4.5 to 1', () => {
    const hover = hex(token('color-row-hover', themeOf));
    for (const on of [surface, shaded, alt]) expect(contrast(hover, on)).toBeGreaterThanOrEqual(1.08);
    for (const name of ['color-text', 'color-text-muted', 'color-danger', 'color-warning', 'color-success']) expect(contrast(hex(token(name, themeOf)), hover), name).toBeGreaterThanOrEqual(4.5);
    // A link takes a fifth of the text's colour there.
    const [link, text] = [hex(token('color-link', themeOf)), hex(token('color-text', themeOf))];
    expect(contrast(link.map((v, i) => v * 0.8 + (text[i] ?? 0) * 0.2) as Rgb, hover), 'color-row-link').toBeGreaterThanOrEqual(4.5);
  });

  it('has a shade that can be told from the row before, and stays light', () => {
    expect(contrast(surface, shaded)).toBeGreaterThan(1.05);
    expect(contrast(surface, shaded)).toBeLessThan(1.25);
    // The solid one, for lists and cells that stay, is the same shade.
    alt.forEach((v, i) => expect(Math.abs(v - (shaded[i] ?? 0))).toBeLessThanOrEqual(1.5));
  });
});

it('leaves out the facts of one record and the receipt, which is as its PDF prints it', () => {
  const shaded = read('./rows.css').match(/table:not\([^)]*\)/g) ?? [];
  expect(shaded.length).toBeGreaterThan(5);
  expect(new Set(shaded)).toEqual(new Set(['table:not(.facts-table, .facts-table *, .receipt-lines)']));
  const screen = (file: string) => read(`../../areas/staff/retail/${file}.tsx`);
  // A table with no headings on these pages is labels and values.
  for (const file of ['sales', 'credit-note', 'advances']) expect(screen(file).match(/<div className="table-wrap"[^>]*><table>\s*<tbody>/g) ?? [], file).toEqual([]);
  expect(screen('receipt-share')).toContain('className="receipt-lines"');
});

it('shades rows in rows.css alone', () => {
  const here = fileURLToPath(new URL('.', import.meta.url));
  const others = readdirSync(here).filter((f) => f.endsWith('.css') && f !== 'rows.css' && /nth-child\((?:even|odd|2n)/.test(read(`./${f}`)));
  expect(others).toEqual([]);
});
