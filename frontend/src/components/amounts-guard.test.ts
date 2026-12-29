import { readFileSync } from 'node:fs';
import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { AmountText, sourceFiles } from './amount-text';

// Issue #1409 (docs/ui-rules.md rule 58): an amount drawn as text on a staff screen, or on one that works offline, goes through Amounts
// or Money, which keep it on one line. This finds the ones that do not, by reading the screens' own syntax (amount-text.ts): money(...),
// a sentence holding it, and the words of a helper or a constant that hold it.

const SRC = fileURLToPath(new URL('../', import.meta.url));

describe('an amount on a screen', () => {
  it('is drawn by Amounts or Money, so it never breaks over two lines', () => {
    const reader = new AmountText();
    const found = Object.fromEntries(
      [...sourceFiles(`${SRC}areas/staff`), ...sourceFiles(`${SRC}offline`), ...sourceFiles(`${SRC}app/ui`)].filter((p) => p.endsWith('.tsx')).flatMap((path) => {
        const bare = reader.bare(path);
        return bare.length > 0 ? [[relative(SRC, path), bare.map((b) => b.text)]] : [];
      }),
    );
    expect(found).toEqual({});
    // It reads every screen of the staff app: about a second alone, over five on a busy CI runner.
  }, 30_000);

  const bare = (jsx: string, before = '') => new AmountText().bare('/screen.tsx', `${before}\nconst x = ${jsx};`);

  it('is found in a sentence, a choice and by itself, and a whole one passes', () => {
    expect(bare('<p>Owes {money(1)}</p>')).toHaveLength(1);
    expect(bare('<p>{late ? `Owes ${money(1)}` : \'Paid\'}</p>')).toHaveLength(1);
    expect(bare('<strong>{money(1)}</strong>')).toHaveLength(1);
    expect(bare('<p>Owes <Amounts>{money(1)}</Amounts></p>')).toEqual([]);
    expect(bare('<td className="num">{money(1)}</td>')).toEqual([]);
    expect(bare('<Row label={`Owes ${money(1)}`} />')).toEqual([]);
  });

  it('is found through a helper, a constant and a function that is handed money', () => {
    expect(bare('<p>{owes(1)}</p>', 'const owes = (n) => { if (n) return `Owes ${money(n)}`; return null; };')).toHaveLength(1);
    expect(bare('<h2>{fee}</h2>', 'const fee = money(1);')).toHaveLength(1);
    expect(bare('<p>{limitWords(row, money)}</p>')).toHaveLength(1);
    expect(bare("<p>{list.map((l) => money(l)).join(' and ')}</p>")).toHaveLength(1);
    expect(bare('<p>{days(1)}</p>', 'const days = (n) => `${n} days`;')).toEqual([]);
  });

  it('is whole in the cells of a record\'s facts, which may wrap: Facts draws them through Amounts', () => {
    expect(readFileSync(`${SRC}areas/staff/retail/purchasing-ui.tsx`, 'utf8')).toMatch(/<td className="num"><Amounts>\{v\}<\/Amounts><\/td>/);
  });
});
