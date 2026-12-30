import { readFileSync } from 'node:fs';
import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { showDate as dayWords } from '../app/ui/DateField';
import { sourceFiles } from './amount-text';
import { DateText, dateFields } from './date-text';

// Issue #1774 (docs/ui-rules.md rule 8): a day reads "29 Dec 2026" to a person, never 2026-12-29 as the server writes it. This reads the
// syntax of every source file (date-text.ts) and lists each date that reaches a screen, a label or a sentence without the formatter.

const SRC = fileURLToPath(new URL('../', import.meta.url));
const SCHEMA = `${SRC}api/schema.d.ts`;
const reader = new DateText(SCHEMA);

describe('a date on a screen', () => {
  it('is put in words by showDate, showDayMonth or showWhen', () => {
    const found = sourceFiles(SRC).flatMap((path) => reader.raw(path).map((r) => `${relative(SRC, path)}:${r.line} ${r.text}`));
    expect(found).toEqual([]);
    // It reads every file of the app: seconds alone, more on a busy CI runner.
  }, 60_000);

  const raw = (source: string) => reader.raw('/screen.tsx', source).map((r) => r.text);

  it.each([
    // What stood on the screens before this change.
    ['<h2>Today, {data.date}</h2>', 'data.date'],
    ['<caption>From {statement.from} to {statement.to}</caption>', 'statement.from'],
    ['<dd>{p.maturity_date}</dd>', 'p.maturity_date'],
    ["<dd>{p.next_due_date ?? 'Nothing more'}</dd>", 'p.next_due_date'],
    ['<td>{a.created_at?.slice(0, 10)}</td>', 'a.created_at'],
    ["<td>{f.failed_at?.slice(0, 16).replace('T', ' ')}</td>", 'f.failed_at'],
    ['<p>{s.last_sent_on ? `Last sent ${s.last_sent_on}.` : null}</p>', 's.last_sent_on'],
    // Other ways to the same fault.
    ['<Fact label={x.due_date} />', 'x.due_date'],
    ["<p>{[x.name, x.due_date].filter(Boolean).join(', ')}</p>", 'x.due_date'],
    ["<p>{'Due ' + x.due_date}</p>", 'x.due_date'],
    ['<p>{x.late && x.due_date}</p>', 'x.due_date'],
    // The usual ways to show a fact and a time (review of #1775).
    ['<Fact label="Due" value={x.due_date} />', 'x.due_date'],
    ["{ label: 'Due', value: x.due_date }", 'x.due_date'],
    ['(from: string, to: string) => `${from} to ${to}`', 'to'],
    ['({ from, to }: Days) => <p>{from} to {to}</p>', 'from'],
    ['<p>{String(x.due_date)}</p>', 'x.due_date'],
    ['<p>{x.due_date.toString()}</p>', 'x.due_date'],
    ['<p>{`${x.due_date}`}</p>', 'x.due_date'],
  ])('is found raw in %s', (jsx, text) => {
    expect(raw(`const x = ${jsx};`)).toContain(text);
  });

  it('is found through a constant, a parameter and the words of a list', () => {
    expect(raw('const since = c.effective_from;\nconst p = <p>{since}</p>;')).toEqual(['since']);
    expect(raw('const words = (day: string) => `Saved for ${day}`;')).toEqual(['day']);
    expect(raw('const points = rows.map((d) => ({ label: d.date, values: [1] }));')).toEqual(['d.date']);
  });

  it('passes in words, and where a machine reads it', () => {
    for (const fine of [
      'const x = <p>Due {showDate(x.due_date)}</p>;',
      'const since = showDate(c.effective_from);\nconst p = <p>{since}</p>;',
      'const x = <DateField label="Date" value={form.date} min={x.due_date} onChange={go} />;',
      'const x = <input value={x.due_date} />;',
      'const days = rows.map((r) => ({ value: r.due_date, label: showDate(r.due_date) }));',
      'const x = <Fact label="Due" value={showDate(x.due_date)} />;',
      '// date-ok: whenSaved gives it in words\nconst when = ` on ${x.created_at}`;\nconst p = <p>Saved{when}</p>;',
      'const url = `/report?from=${range.from}&to=${range.to}`;',
      'const t = Date.parse(`${x.due_date}T00:00:00Z`);',
      'const name = `statement-${x.issue_date}.pdf`;',
      'const x = <li key={x.due_date}>{x.paid_at.slice(11, 16)}</li>;',
      '// date-ok: the server sends it in words\nconst x = <p>{p.issued_on}</p>;',
    ]) expect(raw(fine), fine).toEqual([]);
    // The mark needs its reason.
    expect(raw('// date-ok:\nconst x = <p>{p.issued_on}</p>;')).toEqual(['p.issued_on']);
  });

  it('knows the dates from the contract of the API', () => {
    const fields = dateFields(readFileSync(SCHEMA, 'utf8'));
    for (const name of ['maturity_date', 'business_date', 'created_at', 'paid_on', 'from', 'to']) expect(fields.has(name), name).toBe(true);
    expect(fields.has('description')).toBe(false);
  });

  it('is one form, from a day and from a moment', () => {
    expect(dayWords('2026-12-29')).toBe('29 Dec 2026');
    expect(dayWords('2026-12-29T08:15:00Z')).toBe('29 Dec 2026');
    expect(dayWords(undefined)).toBe('');
    expect(dayWords('soon')).toBe('soon');
  });
});
