import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import ts from 'typescript';

// What amounts-guard.test.ts reads the screens with (issue #1409): which texts hold an amount. Not only money(...) where it stands, but
// a helper whose words hold one (limitWords, receiptNote), in the same file or imported, a constant made from one, and any words made
// by a function that is handed money. A test's tool only, never part of the app.

const FORMATS = new Set(['money', 'retailMoney', 'lendingMoney', 'formatMinor', 'moneyOrNone']);
const LISTS = new Set(['join', 'filter', 'concat', 'trim', 'replace']);

export function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$|\.d\.ts$|-mock\.ts$/.test(name) ? [path] : [];
  });
}

type Fn = ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression;

/** What a function gives back: the expressions it returns. */
function returned(fn: Fn): ts.Expression[] {
  if (!fn.body) return [];
  if (!ts.isBlock(fn.body)) return [fn.body];
  const found: ts.Expression[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isReturnStatement(n) && n.expression) found.push(n.expression);
    else if (!ts.isFunctionLike(n)) ts.forEachChild(n, visit);
  };
  ts.forEachChild(fn.body, visit);
  return found;
}

interface Read { file: ts.SourceFile; fns: Map<string, Fn>; consts: Map<string, ts.Expression[]>; imports: Map<string, { from: string; name: string }> }

export class AmountText {
  private readonly reads = new Map<string, Read | null>();
  private readonly answers = new Map<string, boolean>();

  read(path: string, source?: string): Read | null {
    const kept = this.reads.get(path);
    if (kept !== undefined && source === undefined) return kept;
    let text = source;
    if (text === undefined) {
      try {
        text = readFileSync(path, 'utf8');
      } catch {
        this.reads.set(path, null);
        return null;
      }
    }
    const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, path.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const read: Read = { file, fns: new Map(), consts: new Map(), imports: new Map() };
    const visit = (n: ts.Node) => {
      if (ts.isFunctionDeclaration(n) && n.name) read.fns.set(n.name.text, n);
      if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer) {
        if (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer)) read.fns.set(n.name.text, n.initializer);
        else read.consts.set(n.name.text, [...(read.consts.get(n.name.text) ?? []), n.initializer]);
      }
      if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier) && n.moduleSpecifier.text.startsWith('.') && n.importClause?.namedBindings && ts.isNamedImports(n.importClause.namedBindings)) {
        const from = resolve(dirname(path), n.moduleSpecifier.text);
        for (const e of n.importClause.namedBindings.elements) read.imports.set(e.name.text, { from, name: (e.propertyName ?? e.name).text });
      }
      ts.forEachChild(n, visit);
    };
    visit(file);
    this.reads.set(path, read);
    return read;
  }

  /** Whether `name`, called in the file at `path`, gives words that hold an amount. */
  private helper(path: string, name: string): boolean {
    const key = `${path}#${name}`;
    const known = this.answers.get(key);
    if (known !== undefined) return known;
    this.answers.set(key, false); // a function that calls itself
    const read = this.read(path);
    const fn = read?.fns.get(name);
    let holds = false;
    if (read && fn) holds = returned(fn).some((e) => this.holds(path, e));
    else {
      const at = read?.imports.get(name);
      const file = at && [`${at.from}.ts`, `${at.from}.tsx`].find((p) => this.read(p));
      if (at && file) holds = this.helper(file, at.name);
    }
    this.answers.set(key, holds);
    return holds;
  }

  /** Whether the text of an expression holds an amount. JSX in it draws for itself and is read on its own. */
  holds(path: string, e: ts.Expression, seen: readonly string[] = []): boolean {
    const of = (x: ts.Expression) => this.holds(path, x, seen);
    if (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e) || ts.isAsExpression(e)) return of(e.expression);
    if (ts.isConditionalExpression(e)) return of(e.whenTrue) || of(e.whenFalse);
    if (ts.isBinaryExpression(e)) {
      const op = e.operatorToken.kind;
      if (op === ts.SyntaxKind.AmpersandAmpersandToken) return of(e.right);
      return (op === ts.SyntaxKind.PlusToken || op === ts.SyntaxKind.QuestionQuestionToken || op === ts.SyntaxKind.BarBarToken) && (of(e.left) || of(e.right));
    }
    if (ts.isTemplateExpression(e)) return e.templateSpans.some((s) => of(s.expression));
    if (ts.isArrayLiteralExpression(e)) return e.elements.some(of);
    if (ts.isIdentifier(e)) return !seen.includes(e.text) && (this.read(path)?.consts.get(e.text) ?? []).some((x) => this.holds(path, x, [...seen, e.text]));
    if (!ts.isCallExpression(e)) return false;
    if (ts.isIdentifier(e.expression)) {
      const name = e.expression.text;
      return FORMATS.has(name) || this.helper(path, name) || (/Words|Note|Warning|Sentence|Line|Hint|Title|Problem$/.test(name) && e.arguments.some((a) => ts.isIdentifier(a) && FORMATS.has(a.text)));
    }
    if (ts.isPropertyAccessExpression(e.expression)) {
      const { name, expression } = e.expression;
      const each = e.arguments[0];
      if (name.text === 'map' && each && ts.isArrowFunction(each)) return returned(each).some(of);
      return LISTS.has(name.text) && of(expression);
    }
    return false;
  }

  /** The expressions a screen draws as bare text that hold an amount, each with its place. */
  bare(path: string, source?: string): { text: string; node: ts.JsxExpression }[] {
    const read = this.read(path, source);
    if (!read) return [];
    const { file } = read;
    const found: { text: string; node: ts.JsxExpression }[] = [];
    const visit = (node: ts.Node) => {
      if (ts.isJsxExpression(node) && node.expression && (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent)) && this.holds(path, node.expression)) {
        const open = ts.isJsxElement(node.parent) ? node.parent.openingElement : undefined;
        const tag = open?.tagName.getText(file) ?? '';
        // A cell of figures never wraps (tables.css); an option, a title and a drawing's text cannot. Hint wraps what it is given.
        const whole = /^(?:Amounts|BigAmount|Hint|option|title|text|textarea)$/.test(tag) || (tag === 'td' && /className="num"/.test(open?.attributes.getText(file) ?? '')) || /className="[^"]*\bamount\b/.test(open?.attributes.getText(file) ?? '');
        if (!whole) found.push({ text: node.getText(file), node });
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
    return found;
  }
}
