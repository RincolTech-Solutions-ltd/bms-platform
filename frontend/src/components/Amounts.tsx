import { Children, Fragment, type ReactNode } from 'react';

// Every amount on a screen stays in one piece (issue #1409, docs/ui-rules.md rule 58): "UGX 125,000" is never "UGX" at the end of one
// line and "125,000" on the next. Text drawn through here keeps each amount in it whole; the words around it wrap as before. The
// look is .amount in src/app/ui/amounts.css; one of ten digits or more gives way in size where its row is too narrow for it (issue #1795). money() and formatMinor() still give plain text, for a message, a label or a file.

const AMOUNT = /(-?(?:UGX|KES|TZS|USD) -?\d[\d,]*(?:\.\d+)?)/;

const looks = (amount: string) => (amount.length > 15 ? 'amount amount-long' : 'amount');

const parts = (text: string): ReactNode[] =>
  // split() with one group gives the words at even places and the amounts at odd ones.
  text.split(AMOUNT).flatMap((part, i) => (part === '' ? [] : [i % 2 === 1 ? <span key={i} className={looks(part)}>{part}</span> : part]));

/** A sentence is one piece of its box: in a button or an alert, which lay their parts side by side, its words would else stand in columns beside its amount and run out (issue #1774). Words alone stay as they are. */
const sentence = (pieces: ReactNode[]): ReactNode => (pieces.length > 1 && pieces.some((p) => typeof p === 'object') ? <span>{pieces}</span> : <>{pieces}</>);

/**
 * One amount with its currency small beside the figure (issue #1502): the big figure of a line, a row or a button. Its text is still
 * the amount as money() wrote it, so a screen reader, a search and a copy read "UGX 210,000".
 */
export function BigAmount({ children }: { children: string }) {
  const [, currency, figure] = /^([A-Z]{3}) (.+)$/.exec(children) ?? [];
  return <span className={looks(children)}>{currency ? <><small className="amount-currency">{currency}</small> {figure}</> : children}</span>;
}

/** Its text with every amount kept on one line. A part that is an element already is drawn as it is. */
export function Amounts({ children }: { children?: ReactNode }) {
  return <>{sentence(Children.toArray(children).flatMap<ReactNode>((child, i) => (typeof child === 'string' ? parts(child).map((p, j) => (typeof p === 'string' ? p : <Fragment key={`${i}-${j}`}>{p}</Fragment>)) : [child])))}</>;
}
