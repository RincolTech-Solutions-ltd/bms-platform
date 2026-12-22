import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

// Issue #1409 (docs/ui-rules.md rule 55): an amount drawn as text on a staff screen goes through Amounts or Money, which keep it on one
// line. This finds the ones that do not, by reading the screens' own syntax: money(...) or a sentence holding it, straight in the JSX.

const STAFF = fileURLToPath(new URL('../areas/staff/', import.meta.url));
const MONEY = /^(?:money|retailMoney|lendingMoney|formatMinor|moneyOrNone)$/;

/** The expressions a source draws as bare text that hold an amount. */
export function bareAmounts(source: string): string[] {
  const file = ts.createSourceFile('screen.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: string[] = [];
  const text = (e: ts.Expression): boolean => {
    if (ts.isParenthesizedExpression(e)) return text(e.expression);
    if (ts.isConditionalExpression(e)) return text(e.whenTrue) || text(e.whenFalse);
    if (ts.isBinaryExpression(e)) return text(e.right) || (e.operatorToken.kind !== ts.SyntaxKind.AmpersandAmpersandToken && text(e.left));
    if (ts.isTemplateExpression(e)) return e.templateSpans.some((s) => text(s.expression));
    return ts.isCallExpression(e) && MONEY.test(e.expression.getText(file));
  };
  const visit = (node: ts.Node) => {
    if (ts.isJsxExpression(node) && node.expression && (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent)) && text(node.expression)) {
      const open = ts.isJsxElement(node.parent) ? node.parent.openingElement : undefined;
      const tag = open?.tagName.getText(file);
      // A cell of figures never wraps (tables.css); an option, a title and a drawing's text cannot.
      const whole = tag === 'Amounts' || tag === 'option' || tag === 'title' || tag === 'text' || (tag === 'td' && /className="num"/.test(open?.attributes.getText(file) ?? '')) || /className="[^"]*\bamount\b/.test(open?.attributes.getText(file) ?? '');
      if (!whole) found.push(node.getText(file));
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

function screens(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return screens(path);
    return /\.tsx$/.test(name) && !/\.test\.tsx$/.test(name) ? [path] : [];
  });
}

// Screens other pull requests are rewriting now (#1395, #1405): each leaves this list when it takes Amounts. An exact count.
const NOT_YET: Record<string, number> = {
  'lending/application-form.tsx': 3,
  'lending/application-view.tsx': 8,
  'lending/appraise.tsx': 1,
  'lending/investment-certificate.tsx': 3,
  'lending/investment.tsx': 10,
  'lending/loan.tsx': 12,
  'lending/loans.tsx': 1,
  'retail/credit-note.tsx': 1,
  'retail/stock.tsx': 4,
};

describe('an amount on a staff screen', () => {
  it('is drawn by Amounts or Money, so it never breaks over two lines', () => {
    const found = Object.fromEntries(
      screens(STAFF).flatMap((path) => {
        const bare = bareAmounts(readFileSync(path, 'utf8'));
        return bare.length > 0 ? [[relative(STAFF, path), bare.length]] : [];
      }),
    );
    expect(found).toEqual(NOT_YET);
  });

  it('finds an amount in a sentence, a choice and by itself, and passes a whole one', () => {
    expect(bareAmounts('<p>Owes {money(1)}</p>')).toHaveLength(1);
    expect(bareAmounts('<p>{late ? `Owes ${money(1)}` : \'Paid\'}</p>')).toHaveLength(1);
    expect(bareAmounts('<strong>{money(1)}</strong>')).toHaveLength(1);
    expect(bareAmounts('<p>Owes <Amounts>{money(1)}</Amounts></p>')).toEqual([]);
    expect(bareAmounts('<td className="num">{money(1)}</td>')).toEqual([]);
    expect(bareAmounts('<Row label={`Owes ${money(1)}`} />')).toEqual([]);
  });
});
