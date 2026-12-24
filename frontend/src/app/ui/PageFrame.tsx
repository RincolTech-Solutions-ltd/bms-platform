import type { ReactNode } from 'react';

// The one frame of a signed in page (issue #1505, docs/ui-rules.md rule 67): one title, one left edge and one set of widths, on a phone
// and on a laptop. PageTitle draws the only <h1> of a page, always in the same place under the top bar and always in sight.
// PageFrame is the page with its title; PageColumns puts the facts of a page beside its work where there is room, and under it where
// there is none. page-frame.css holds the sizes, and page-frame-guard.test.ts fails a page that draws a title of its own.

/** The page's name, with what belongs beside it (the days, Filter). A long title takes a second line, never a cut word. */
export function PageTitle({ title, children, note, tour }: { title: ReactNode; /** Small controls at the end of the title's row. */ children?: ReactNode; /** One quiet line under the title. */ note?: ReactNode; tour?: string }) {
  return (
    <>
      <div className="page-title" data-tour={tour}>
        <h1>{title}</h1>
        {children && <div className="page-title-controls">{children}</div>}
      </div>
      {note && <p className="page-title-note">{note}</p>}
    </>
  );
}

/** A page with its title. `form`: a page to fill in, which keeps a readable width at the same left edge. */
export function PageFrame({ title, controls, note, form = false, className = '', tour, children }: {
  title: ReactNode;
  controls?: ReactNode;
  note?: ReactNode;
  form?: boolean;
  className?: string;
  tour?: string;
  children: ReactNode;
}) {
  return (
    <main className={`${className}${form ? ' page-form' : ''}`.trim() || undefined} data-tour={tour}>
      <PageTitle title={title} note={note}>{controls}</PageTitle>
      {children}
    </main>
  );
}

/** The work of a page and, beside it from 1200px, its facts (How it was paid, Who sold). Narrower, the facts stand under the work. */
export function PageColumns({ facts, label, children }: { facts?: ReactNode; /** Names the facts for a screen reader. */ label: string; children: ReactNode }) {
  if (!facts) return <>{children}</>;
  return (
    <div className="page-columns">
      <div className="page-work">{children}</div>
      <aside className="page-facts" aria-label={label}>{facts}</aside>
    </div>
  );
}
