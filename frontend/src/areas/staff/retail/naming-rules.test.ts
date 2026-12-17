import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { closestName, displayName, likeness, normaliseUnits, tidyCapitals, tidyName, tidySuggestion } from './naming-rules';

// Issue #1207 slice 1 (ADR-186, FR-RET-130): the free naming checks against the cases the server's NamingRulesTest reads too.
const read = (path: string) => JSON.parse(readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8'));
const cases = read('../../../../../fixtures/retail/naming-1207.json') as {
  same: [string, string][]; related: [string, string][]; different: [string, string][]; left_to_ai: [string, string][];
  caps: { typed: string; tidy: string }[]; units: { typed: string; tidy: string }[]; tidy: { typed: string; tidy: string }[];
};
const names698 = read('../../../../../fixtures/retail/names-698.json') as { display: { typed: string; stored: string }[] };

describe('the free naming checks (FR-RET-130)', () => {
  it('finds one category or item twice, whatever the case, plural, punctuation or a few letters', () => {
    for (const [a, b] of cases.same) {
      expect(likeness(a, b), `${a} / ${b}`).toBe('same');
      expect(likeness(b, a), `${b} / ${a}`).toBe('same');
    }
  });

  it('finds a kind of an existing name, and never takes a different thing for it', () => {
    for (const [a, b] of cases.related) expect(likeness(a, b), `${a} / ${b}`).toBe('related');
    for (const [a, b] of [...cases.different, ...cases.left_to_ai]) expect(likeness(a, b), `${a} / ${b}`).toBeNull();
  });

  it('tidies shouting capitals and keeps brand and model codes', () => {
    for (const c of cases.caps) expect(displayName(tidyCapitals(c.typed)), c.typed).toBe(c.tidy);
  });

  it('writes a unit after a number in its short form', () => {
    for (const c of cases.units) expect(normaliseUnits(c.typed), c.typed).toBe(c.tidy);
  });

  it('offers the tidy name only when it differs from what saving would store anyway', () => {
    for (const c of cases.tidy) expect(tidyName(c.typed), c.typed).toBe(c.tidy);
    expect(tidySuggestion('POWER BANK')).toBe('Power Bank');
    expect(tidySuggestion('itel T102')).toBeNull();
    expect(tidySuggestion('  ')).toBeNull();
  });

  it('shows names in the display style the server stores (D86 = A)', () => {
    for (const c of names698.display) expect(displayName(c.typed), c.typed).toBe(c.stored);
  });

  it('prefers the same thing to a kind of it, and skips the name itself', () => {
    const rows = [{ name: 'Blender' }, { name: 'Hotplate' }, { name: 'Hotplates' }];
    expect(closestName('Panda Blender', rows)?.row.name).toBe('Blender');
    expect(closestName('Panda Blender', rows)?.likeness).toBe('related');
    expect(closestName('HOTPLATES', rows)?.row.name).toBe('Hotplate');
    expect(closestName('Kettle', rows)).toBeNull();
  });
});
