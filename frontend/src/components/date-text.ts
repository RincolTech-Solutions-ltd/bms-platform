import { readFileSync } from 'node:fs';
import ts from 'typescript';

// What dates-guard.test.ts reads the screens with (issue #1774, docs/ui-rules.md rule 8): where a date reaches a person as the server
// wrote it, 2026-12-29. Which fields are dates is not guessed: the API's own contract says so (`Format: date` in schema.d.ts), and a
// name the app gives a day itself (day, date, today) counts too. A constant is followed to what it was made from, so a day already put
// in words passes. A test's tool only, never part of the app.

/** The fields the API's contract calls a date or a moment. */
export function dateFields(schema: string): Set<string> {
  return new Set([...schema.matchAll(/Format: date(?:-time)?\b(?:(?!\*\/)[\s\S])*\*\/\s*(\w+)\??:/g)].map((m) => m[1] ?? ''));
}

/** A name the app itself gives a day. */
const DAY_NAME = /^(?:day|date|today|yesterday|tomorrow|iso|asOf|from|to|since|until)$|[a-z](?:Date|Day)$/;
/** An attribute, or a field of an object, whose text a person reads or hears; any other is for the machine (min, from, key). */
const SAID = /^(?:label|title|hint|note|text|words|line|sub|meta|detail|message|covers|days|place|head|heading|summary|caption|alt|placeholder|description|aria-label|aria-description)$/;
/** `value` is read beside its label (`<Fact label="Due" value={...} />`, `{ label: 'Due', value: ... }`), but in a field it is the machine's. */
const FIELD = /^(?:input|select|option|textarea|button|progress|meter)$|(?:Field|Fields|Input|Box|Picker|PickRows|Select|Segmented|Provider|Tabs|Radio|Choice|Choices)$/;
/** `date-ok: why`, on the line or the one above it: words already, under a name the contract uses for a date. */
const OK = /date-ok: \S/;
const OR = new Set([ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.PlusToken]);

export interface RawDate { line: number; text: string }

export class DateText {
  private readonly fields: Set<string>;

  constructor(schemaPath: string) {
    this.fields = dateFields(readFileSync(schemaPath, 'utf8'));
  }

  /** Every place in the file where a date is said as the server wrote it. */
  raw(path: string, source: string = readFileSync(path, 'utf8')): RawDate[] {
    const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, path.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const found = new Map<ts.Node, RawDate>();
    const say = (e: ts.Expression | undefined) => {
      for (const n of this.rawIn(e)) found.set(n, { line: file.getLineAndCharacterOfPosition(n.getStart(file)).line + 1, text: n.getText(file) });
    };
    const visit = (n: ts.Node) => {
      if (ts.isJsxExpression(n) && (!ts.isJsxAttribute(n.parent) || saidIn(n.parent, file))) say(n.expression);
      // Words with a space in them are a sentence; `${from}~${to}` and `${day}T00:00:00Z` are for the machine.
      if (ts.isTemplateExpression(n) && [n.head, ...n.templateSpans.map((s) => s.literal)].some((t) => /\s/.test(t.text))) n.templateSpans.forEach((s) => say(s.expression));
      if (ts.isPropertyAssignment(n) && (SAID.test(n.name.getText(file)) || (n.name.getText(file) === 'value' && labelled(n.parent, file)))) say(n.initializer);
      if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken && [n.left, n.right].some((s) => ts.isStringLiteralLike(s) && /\s/.test(s.text))) say(n);
      if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'join' && n.arguments[0] && ts.isStringLiteralLike(n.arguments[0]) && /\s/.test(n.arguments[0].text)) {
        listed(n.expression.expression).forEach(say);
      }
      ts.forEachChild(n, visit);
    };
    visit(file);
    const lines = source.split('\n');
    return [...found.values()].filter((r) => !exempt(lines, r.line)).sort((a, b) => a.line - b.line);
  }

  /** The dates in the text of an expression that nothing has put in words. */
  private rawIn(e: ts.Expression | undefined, seen: readonly ts.Node[] = []): ts.Expression[] {
    if (!e || seen.includes(e)) return [];
    const of = (x: ts.Expression) => this.rawIn(x, [...seen, e]);
    if (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e) || ts.isAsExpression(e)) return of(e.expression);
    if (ts.isConditionalExpression(e)) return [...of(e.whenTrue), ...of(e.whenFalse)];
    if (ts.isBinaryExpression(e)) {
      if (e.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return of(e.right);
      return OR.has(e.operatorToken.kind) ? [...of(e.left), ...of(e.right)] : [];
    }
    // String(x) and `${x}` change nothing of it.
    if (ts.isTemplateExpression(e)) return e.templateSpans.flatMap((s) => of(s.expression));
    if (ts.isCallExpression(e) && e.expression.getText() === 'String') return of(e.arguments[0] as ts.Expression);
    // Cutting the text of a date leaves it as the server wrote it, but for its clock time (from the 11th letter) and its year alone.
    if (ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression)) {
      const { name, expression } = e.expression;
      const [from, to] = e.arguments.map((a) => a.getText());
      if (name.text === 'replace' || name.text === 'trim' || name.text === 'toString' || (/^(?:slice|substring)$/.test(name.text) && from === '0' && to !== '4')) return of(expression);
      return [];
    }
    // `error.fields.to` is the server's words about the field, not its day.
    if (ts.isPropertyAccessExpression(e)) return this.fields.has(e.name.text) && !/\bfields$/.test(e.expression.getText()) ? [e] : [];
    if (!ts.isIdentifier(e)) return [];
    const made = madeFrom(e);
    if (made === undefined) return [];
    if (made === null) return DAY_NAME.test(e.text) || (this.fields.has(e.text) && e.text.includes('_')) ? [e] : [];
    // A constant marked as words already is words wherever it is used.
    const at = made.getSourceFile();
    return !exempt(at.text.split('\n'), at.getLineAndCharacterOfPosition(made.getStart(at)).line + 1) && of(made).length > 0 ? [e] : [];
  }
}

const exempt = (lines: string[], line: number) => OK.test(lines[line - 1] ?? '') || OK.test(lines[line - 2] ?? '');

/** Whether a person reads or hears this attribute. */
function saidIn(a: ts.JsxAttribute, file: ts.SourceFile): boolean {
  const name = a.name.getText(file);
  return SAID.test(name) || (name === 'value' && !FIELD.test(a.parent.parent.tagName.getText(file)));
}

/** A label with its value, as a row of facts has them; `{ value, label }` with the value first is a choice, whose value goes to the machine. */
function labelled(o: ts.ObjectLiteralExpression, file: ts.SourceFile): boolean {
  const names = o.properties.map((p) => p.name?.getText(file));
  return names.includes('label') && names.indexOf('label') < names.indexOf('value');
}

/** The items of a list that is joined to a line, through the filter that drops the empty ones. */
function listed(e: ts.Expression): ts.Expression[] {
  if (ts.isArrayLiteralExpression(e)) return [...e.elements];
  if (ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression) && e.expression.name.text === 'filter') return listed(e.expression.expression);
  return [];
}

/** What the nearest declaration of a name gives it: an expression; null for a parameter or a part of an object, which only its name tells; undefined when it is not declared here. */
function madeFrom(id: ts.Identifier): ts.Expression | null | undefined {
  for (let scope: ts.Node | undefined = id.parent; scope; scope = scope.parent) {
    if (ts.isFunctionLike(scope)) {
      const hit = scope.parameters.some((p) => binds(p.name, id.text));
      if (hit) return null;
    }
    if (!ts.isBlock(scope) && !ts.isSourceFile(scope)) continue;
    for (const s of scope.statements) {
      if (!ts.isVariableStatement(s)) continue;
      for (const d of s.declarationList.declarations) {
        if (!binds(d.name, id.text)) continue;
        // A part of a list (`const [year, month, day] = ...`) is a piece that somebody has already cut.
        return ts.isIdentifier(d.name) ? d.initializer : ts.isArrayBindingPattern(d.name) ? undefined : null;
      }
    }
  }
  return undefined;
}

function binds(name: ts.BindingName, text: string): boolean {
  if (ts.isIdentifier(name)) return name.text === text;
  return name.elements.some((e) => !ts.isOmittedExpression(e) && binds(e.name, text));
}
