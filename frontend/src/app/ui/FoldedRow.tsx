import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Amounts } from '../../components/Amounts';
import { icons } from '../../components/icons';

// The choices a form does not need every time (issue #1502): each is one row that names it and shows what is set, and opens in place in
// one tap. Folded, its fields are still in the page, so nothing typed is lost; `forced` holds it open while a field in it has an
// error, so a form never refuses for something out of sight. The look is .fold-row in src/app/ui/daily.css.

/** The one card the rows stand in. A ListRow may stand among them (Clear this sale). */
export function FoldedRows({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section className="ui-card">
      <ul className="row-list fold-rows" aria-label={label}>{children}</ul>
    </section>
  );
}

export function FoldedRow({ label, meta, value, forced = false, disabled = false, tour, testId, children }: {
  label: string;
  /** One muted line under the name, as a ListRow has (a day's two amounts in a report, issue #1511). */
  meta?: ReactNode;
  /** What is set now ("Change UGX 5,000", a customer's name), or "None". */
  value?: ReactNode;
  /** A field in it has an error: it stays open. */
  forced?: boolean;
  /** Its fields cannot be changed now; the row still opens, so what is set can be read. */
  disabled?: boolean;
  tour?: string;
  testId?: string;
  /** The fields, or a function given the way to fold the row again. */
  children: ReactNode | ((close: () => void) => ReactNode);
}) {
  const [chosen, setChosen] = useState(false);
  const open = chosen || forced;
  const id = useId();
  const body = useRef<HTMLFieldSetElement>(null);
  // What was opened by a tap comes into view above the bar at the bottom of the screen (scroll-padding).
  useEffect(() => {
    if (chosen) body.current?.scrollIntoView?.({ block: 'nearest' });
  }, [chosen]);
  return (
    <li className="fold-row" data-tour={tour} data-testid={testId}>
      <button type="button" className="list-row" aria-expanded={open} aria-controls={id} onClick={() => setChosen(!open)}>
        <span className="list-row-text"><span className="list-row-title">{label}</span></span>
        {' '}
        {/* What is set and the arrow stay together, on the row or, at a large text size, on the line under its name. */}
        <span className="fold-row-end">
          {value !== undefined && <span className="fold-row-value"><Amounts>{value}</Amounts></span>}
          <span className="list-row-chevron">{icons.chevron}</span>
        </span>
        {/* The whole width of the row, so a day's amounts are one line on a phone too. */}
        {meta !== undefined && <>{' '}<span className="list-row-meta fold-row-meta"><Amounts>{meta}</Amounts></span></>}
      </button>
      {/* Once a person is in a field the row is theirs: it does not fold under them when the error goes. */}
      <fieldset ref={body} id={id} className="fold-row-body" aria-label={label} hidden={!open} disabled={disabled} onFocus={() => setChosen(true)}>
        {typeof children === 'function' ? children(() => setChosen(false)) : children}
      </fieldset>
    </li>
  );
}
