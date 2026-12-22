import { Children, type ReactNode } from 'react';

// Every amount on a screen stays in one piece (issue #1409, docs/ui-rules.md rule 54): "UGX 125,000" is never "UGX" at the end of one
// line and "125,000" on the next. Text drawn through here keeps each amount in it whole; the words around it wrap as before. The
// look is .amount in src/app/ui/amounts.css. money() and formatMinor() still give plain text, for a message, a label or a file.

const AMOUNT = /(-?(?:UGX|KES|TZS|USD) -?\d[\d,]*(?:\.\d+)?)/;

function whole(text: string): ReactNode {
  const parts = text.split(AMOUNT);
  // split() with one group gives the words at even places and the amounts at odd ones.
  return parts.length === 1 ? text : parts.map((part, i) => (i % 2 === 1 ? <span key={i} className="amount">{part}</span> : part));
}

/** Its text with every amount kept on one line. A part that is an element already is drawn as it is. */
export function Amounts({ children }: { children?: ReactNode }) {
  if (typeof children === 'string') return <>{whole(children)}</>;
  return <>{Children.map(children, (child) => (typeof child === 'string' ? whole(child) : child))}</>;
}
