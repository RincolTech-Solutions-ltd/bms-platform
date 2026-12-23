import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { icons } from '../../components/icons';
import { useTour } from '../../tour/host';
import { nextHeader, type HeaderState } from './list-header-state';
import { Sheet } from './Sheet';

// The header of a list on a phone (issue #1395, ADR-216), under the staff area's one-row top bar: the search with its Filter
// button, one row of chips, and the column headings. Scrolling down slides the top bar and the chips away, and only the search,
// the shop's name and the headings stay; scrolling up brings them back. Only transforms move, so nothing in the page is laid out
// again and the list never jumps: the rows stick one under the other, and `data-list-header="small"` on the root (set here, read
// by list-header.css) shifts them. Scrolling draws nothing again in React. For a person who asks for reduced motion nothing
// slides: the top bar and the chips scroll away with the page, and the search and the headings stay.

/** Rows of the header whose height the stylesheet needs, as a custom property on the root. */
const HEIGHTS = ['--lh-bar', '--lh-search', '--lh-chips', '--lh-heads', '--lh-where'] as const;
const root = () => document.documentElement;

/** True while a keyboard user is on a control of `box`: it is then never slid out of sight. */
const keyboardIn = (box: Element | null) => {
  const at = document.activeElement;
  return at !== null && box?.contains(at) === true && at.matches(':focus-visible');
};

export function ListHeader({ search, chips, tools, heads, where, tour }: {
  /** The SearchBox, with the Filter button in its field. */
  search: ReactNode;
  /** None on a list with nothing to filter: the row is then left out. */
  chips?: ReactNode;
  /** Icon buttons at the right end of the chips, which never scroll away sideways. */
  tools?: ReactNode;
  /** The column headings, when the rows on screen have columns. */
  heads?: ReactNode;
  /** The shop on screen, in words: shown over the headings while the top bar, which names it, is away. */
  where: ReactNode;
  tour?: string;
}) {
  const searchRow = useRef<HTMLDivElement>(null);
  const chipsRow = useRef<HTMLDivElement>(null);
  const headsRow = useRef<HTMLDivElement>(null);
  const whereLine = useRef<HTMLParagraphElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const state = useRef<HeaderState>({ small: false, turn: 0 });
  const { running } = useTour();
  const touring = useRef(running);
  touring.current = running;

  // The rows' own heights, so a large font or a wrapped heading never leaves one over another.
  useLayoutEffect(() => {
    const rows = [document.querySelector('.staff-bar'), searchRow.current, chipsRow.current, headsRow.current, whereLine.current];
    const measure = () => rows.forEach((row, i) => {
      const height = row?.getBoundingClientRect().height ?? 0;
      if ((row && height > 0) || i >= 2) root().style.setProperty(HEIGHTS[i] as string, `${height}px`);
    });
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    rows.forEach((row) => row && observer?.observe(row));
    return () => {
      observer?.disconnect();
      HEIGHTS.forEach((name) => root().style.removeProperty(name));
    };
  }, []);

  useEffect(() => {
    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const bar = document.querySelector('.staff-bar');
    let frame = 0;
    const show = (next: HeaderState) => {
      state.current = next;
      if (next.small) root().dataset.listHeader = 'small';
      else delete root().dataset.listHeader;
    };
    const read = () => {
      frame = 0;
      // The open side menu holds the page still at a position of its own.
      if (!end.current || document.body.classList.contains('side-menu-open')) return;
      // A phone bounces past the end of the page: that is not a scroll up.
      const y = Math.min(window.scrollY, Math.max(0, root().scrollHeight - window.innerHeight));
      const stays = [searchRow, headsRow, whereLine].reduce((sum, row) => sum + (row.current?.offsetHeight ?? 0), 0);
      // A list with a heading of its own that stays in view (the groups of My stock) starts at that heading.
      const start = document.querySelector('[data-list-start]') ?? end.current;
      const past = start.getBoundingClientRect().top <= stays;
      if (still?.matches) show({ small: past, turn: y });
      else if (touring.current || keyboardIn(bar) || keyboardIn(chipsRow.current) || bar?.querySelector('[aria-expanded="true"]')) show({ small: false, turn: y });
      else show(nextHeader(state.current, y, past));
    };
    const onScroll = () => {
      if (frame === 0) frame = window.requestAnimationFrame(read);
    };
    // Tabbed back to a control that slid away: it comes back at once.
    const onFocus = () => {
      if (!still?.matches && state.current.small && (keyboardIn(bar) || keyboardIn(chipsRow.current))) show({ small: false, turn: window.scrollY });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    document.addEventListener('focusin', onFocus);
    return () => {
      window.removeEventListener('scroll', onScroll);
      document.removeEventListener('focusin', onFocus);
      window.cancelAnimationFrame(frame);
      show({ small: false, turn: 0 });
    };
  }, []);

  // A tour points at what is in the header, so it shows whole while one runs.
  useEffect(() => {
    if (!running) return;
    state.current = { small: false, turn: window.scrollY };
    delete root().dataset.listHeader;
  }, [running]);

  return (
    <>
      <div ref={searchRow} className="lh-search" data-tour={tour}>{search}</div>
      {(chips || tools) && (
        <div ref={chipsRow} className="lh-chips">
          {chips}
          {tools}
        </div>
      )}
      <div ref={headsRow} className="lh-heads">
        {/* The top bar's picker says it to a screen reader. */}
        <p ref={whereLine} className="lh-where" aria-hidden="true">{where}</p>
        {heads}
      </div>
      <div ref={end} className="lh-end" />
    </>
  );
}

/** One chip of the row. A filter that is on carries a cross, and a tap takes it off. */
export interface ListChip {
  key: string;
  label: string;
  count?: number;
  on: boolean;
  onTap: () => void;
}

/**
 * The filters that are on, each a tap from off, then the ones used most. `found` is how many items a search found, in the row
 * because the search field has no line of its own under it; the field's live region says it to a screen reader.
 */
export function ListChips({ chips, found }: { chips: ListChip[]; found?: string }) {
  const row = useRef<HTMLDivElement>(null);
  return (
    <div ref={row} className="lh-chip-row" role="group" aria-label="Filters">
      {found && <span className="lh-found" aria-hidden="true">{found}</span>}
      {chips.map((c) => (
        <button
          key={c.key}
          type="button"
          className="lh-chip"
          aria-pressed={c.on}
          onClick={() => {
            c.onTap();
            // A chip that goes once it is off hands the focus to the row, never to the top of the page.
            window.setTimeout(() => {
              if (document.activeElement === document.body) row.current?.querySelector<HTMLElement>('button')?.focus({ preventScroll: true });
            }, 0);
          }}
        >
          <span className="lh-chip-face">
            <span>{c.label}</span>
            {c.count !== undefined && <> <span className="num">{c.count}</span></>}
            {c.on && <span className="lh-chip-off" aria-hidden="true">{icons.close}</span>}
          </span>
        </button>
      ))}
    </div>
  );
}

/**
 * The Filter button inside the search field and the sheet it opens from the bottom, half the screen, so the list it changes stays
 * in sight. `on` is how many filters are on; `done` the words of the button that closes the sheet ("Show 13 items").
 */
export function ListFilter({ tour, on, done, said, onClear, children }: { /** The tour's name for a filter in the sheet, which this button answers for while it is closed. */ tour?: string; on: number; done: string; /** How many lines there are now, for a screen reader; undefined while that is not known. */ said?: string; onClear: () => void; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  // What a filter left is said once the page can be heard again: an open sheet hides it, and the change with it.
  const heard = useRef<string>();
  const [told, setTold] = useState('');
  useEffect(() => {
    if (open || said === undefined || said === heard.current) return;
    const first = heard.current === undefined;
    heard.current = said;
    if (first) return;
    const timer = window.setTimeout(() => setTold(said), 300);
    return () => window.clearTimeout(timer);
  }, [open, said]);
  return (
    <>
      <button type="button" className="btn-ghost lh-filter" aria-haspopup="dialog" aria-label={on > 0 ? `Filter, ${on} on` : 'Filter'} data-tour="list-filter" data-tour-also={tour ? `list-view ${tour}` : 'list-view'} onClick={() => setOpen(true)}>
        {icons.filter}
        <span className="lh-filter-word">Filter</span>
        {on > 0 && <span className="lh-filter-count num">{on}</span>}
      </button>
      <span role="status" className="visually-hidden">{told}</span>
      <Sheet
        open={open}
        onClose={() => setOpen(false)}
        title="Filter"
        half
        actions={
          <>
            {on > 0 && <button type="button" className="btn-ghost" onClick={onClear}>Clear all</button>}
            <button type="button" className="btn-primary" onClick={() => setOpen(false)}>{done}</button>
          </>
        }
      >
        <div className="lh-sheet">{children}</div>
      </Sheet>
    </>
  );
}
