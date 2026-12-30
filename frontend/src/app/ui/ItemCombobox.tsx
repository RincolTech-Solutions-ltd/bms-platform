import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { icons } from '../../components/icons';
import { useIsPhone } from '../../components/side-menu';
import type { LiveSearch } from './useLiveSearch';
import { backClosesAt, pushOverlayStep, takeOwnStepOff } from '../back';

// The one item picker (issue #534): a search box whose matches show as a short list under it only while something is typed,
// like a dropdown, and close once one is picked. Picking adds the item, empties the box and puts the cursor back in it for the
// next item. It follows the combobox pattern of the WAI-ARIA practices: the input is the combobox, the list a listbox, the
// highlighted option is announced through aria-activedescendant, Up and Down move it, Enter picks it, Escape closes the list
// and a second Escape empties the box. The search is debounced by useLiveSearch; the screen owns where the matches come from.

/** The most matches the list shows; typing more narrows it. */
export const PICKER_LIMIT = 10;

/** The most matches the full screen list shows (issue #996): it has the whole screen, so it shows more. */
export const SCREEN_LIMIT = 50;

/** The words for no match, unless the screen gives its own (the offline picker says what the phone holds). */
export const noMatch = (term: string) => `No item matches "${term}".`;

/** What the matches are called in the status line: items, or the screens of the feature search (issue #551). */
export interface Noun {
  one: string;
  many: string;
}

const ITEMS: Noun = { one: 'item', many: 'items' };

/**
 * What the status line says, and a screen reader announces. Nothing while a search is on its way, so a reader hears the
 * answer once per pause and not "Searching" before it; the list itself says Searching.
 */
export function pickerStatus(s: { text: string; term: string; settled: boolean; count: number | undefined; more: boolean; empty?: string; noun?: Noun }): string {
  if (s.text.trim() === '' || !s.settled || s.count === undefined) return '';
  if (s.count === 0) return s.empty ?? noMatch(s.term);
  const noun = s.noun ?? ITEMS;
  const n = s.count === 1 ? `1 ${noun.one}` : `${s.count} ${noun.many}`;
  return s.more ? `First ${n} shown. Type more to narrow.` : `${n} found`;
}

export interface ItemComboboxProps<T> {
  id: string;
  label: string;
  search: LiveSearch;
  /** The matches of `search.term`, undefined until the first answer. More than PICKER_LIMIT says there are more. */
  results: T[] | undefined;
  /** An answer for the current term is on its way. */
  fetching?: boolean;
  /** Drawn in the list when the search failed. */
  error?: ReactNode;
  optionKey: (item: T) => string;
  /** `compact` is true in the full screen picker, where a row is short and plain (issue #996). */
  renderOption: (item: T, compact: boolean) => ReactNode;
  onPick: (item: T) => void;
  hint?: string;
  /** What no match says, in place of noMatch(term). */
  emptyText?: (term: string) => string;
  /**
   * The full screen picker: what is offered under "nothing found", given what was typed and the way to close the picker (issue #1746).
   * It covers the page, so an offer drawn under the box in the page is never seen on a phone.
   */
  offerWhenEmpty?: (typed: string, close: () => void) => ReactNode;
  /** What the status line calls the matches; items unless the screen says otherwise. */
  noun?: Noun;
  /** On a phone, a tap on the box opens the full screen picker (issue #996). Every place an item is picked sets it. */
  fullScreen?: boolean;
  /**
   * Issue #999, the full screen picker only: `results` is the whole list already filtered by the text in the box (`search.text`,
   * not the debounced term), so the list shows before anything is typed, each key filters it at once, and no "Searching" or limit
   * applies. `results` undefined means the list is still loading. The rows are windowed, so thousands stay smooth.
   */
  local?: boolean;
  /** The screen has just opened (a place to refresh a list that is getting old). */
  onOpen?: () => void;
  /** The words on the phone's button: what is chosen, or what to choose (ChoicePicker, DataPicker). "Name or code" for an item. */
  openText?: string;
  /** True when `openText` is a choice already made, so it reads as a value and not as a prompt. */
  chosen?: boolean;
  /**
   * The box with a list under it (a wider screen) shows the whole list when it is opened, before anything is typed, and the whole of it
   * (no limit), as the full screen list does on a phone (ChoicePicker, issue #1007). `results` is then the whole list filtered.
   */
  listOnOpen?: boolean;
  /**
   * Issue #1008, a field that holds a value (DataPicker): `modal` opens the full screen picker on a laptop too, as a card in the
   * middle of the page over a backdrop, and the button can be disabled, invalid, required and described by the field's hint or error.
   */
  modal?: boolean;
  /** A row that is listed but cannot be chosen: it is marked aria-disabled, and a tap or Enter on it leaves the picker open. */
  optionDisabled?: (item: T) => boolean;
  disabled?: boolean;
  invalid?: boolean;
  describedBy?: string;
  required?: boolean;
  /** Drawn inside the right end of the phone's button-like box: the scan button of a form that scans (issue #1407). */
  beside?: ReactNode;
}

/**
 * The least height of a row of the windowed list, in px (CSS `.ip-local .cb-option`), and the height a row not yet drawn is taken
 * to be. Issue #1068: a row with a long name wraps and is taller; every drawn row is measured and the list is laid out from that.
 */
export const ROW_PX = 56;

/** The first index `i` with `offsets[i + 1] > y`: the row under the point `y` px down the list, or the number of rows past its end (offsets has one more entry than rows). */
export function rowAt(offsets: ArrayLike<number>, y: number): number {
  let lo = 0;
  let hi = offsets.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((offsets[mid + 1] ?? 0) > y) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}
/** Rows drawn above and below what is in view. */
const OVERSCAN = 6;

/**
 * The one item picker. With `fullScreen`, on a phone the box is a button and a tap opens the whole screen to the search
 * (AppSheet's way, issue #996); otherwise, and on a wider screen, it is the box with a list under it.
 */
export function ItemCombobox<T>(props: ItemComboboxProps<T>) {
  const phone = useIsPhone();
  // While the card below is open: what the box at the top held when it opened (review of #1050).
  const [held, setHeld] = useState<string | null>(null);
  if (props.fullScreen && (phone || props.modal)) return <ItemScreen {...props} />;
  if (!props.fullScreen) return <Box {...props} />;
  // Issue #1048: on a wider screen the box stays as it was, and the Add an item button under a screen's lines opens this same
  // picker as the card of a value picker (issue #1008), so the page under it does not scroll back up to the box. The card types
  // into the screen's one search, so while it is open the box at the top is drawn still, with what it held and no list: it never
  // follows the card's words or opens a list behind it, and it gets its words back when the card closes.
  return (
    <>
      {held === null ? <Box {...props} /> : <Box {...props} search={stillSearch(props.search, held)} results={undefined} fetching={false} error={undefined} />}
      <ItemScreen {...props} modal detached onHold={setHeld} />
    </>
  );
}

const nothing = () => undefined;

/** A search that shows `text` and does nothing: the box at the top while the card of issue #1048 is open. */
function stillSearch(search: LiveSearch, text: string): LiveSearch {
  return {
    ...search, text, term: '', pending: false, tooShort: false, page: 1, setText: nothing, clear: nothing, flush: nothing, setPage: nothing,
    inputProps: { ...search.inputProps, value: text, onChange: nothing, onKeyDown: nothing },
  };
}

/**
 * Issue #1048: which line of `after` is the one a pick added, by the keys of the lines before and after it (a key may repeat:
 * an item twice in two packs). -1 when no line was added (an item already on the list, which only says so).
 */
export function addedLine(before: readonly string[], after: readonly string[]): number {
  if (after.length <= before.length) return -1;
  const left = new Map<string, number>();
  for (const k of before) left.set(k, (left.get(k) ?? 0) + 1);
  for (let i = 0; i < after.length; i++) {
    const k = after[i] ?? '';
    const n = left.get(k) ?? 0;
    if (n === 0) return i;
    left.set(k, n - 1);
  }
  return -1;
}

/** What the Add an item button under a screen's lines hands the picker it opens (issue #1048, ADR-149). */
export interface OpenFrom {
  /** Where the cursor goes when the picker closes and nothing else took it (the Add an item button itself). */
  returnTo?: HTMLElement | null;
  /** Called once the picker has closed, after a pick has been added or not. */
  onClose?: () => void;
}

const OPEN_EVENT = 'item-picker-open';

/**
 * Opens the item picker `id` already on the page (issue #1048): the same picker, list and onAdd as its search box, never a second
 * one. False when no such picker is drawn, or when the screen has it switched off (`disabled`), which the button then never opens.
 */
export function openItemPicker(id: string, from: OpenFrom = {}): boolean {
  const anchor = [...document.querySelectorAll<HTMLElement>('[data-item-picker]')].find((el) => el.dataset.itemPicker === id);
  if (!anchor) return false;
  // The picker takes the event (preventDefault) only when it opens.
  // date-ok: where it was opened from, for the picker
  return !anchor.dispatchEvent(new CustomEvent<OpenFrom>(OPEN_EVENT, { detail: from, cancelable: true }));
}

/**
 * Issue #1048 (ADR-149, FR-RET-109): the Add an item button right under the last line of a screen that has an item search above
 * its lines (Sell, Buy stock, Count stock, Move stock and the rest), so a long list never needs scrolling back up to the search.
 * It opens the screen's own picker `picker` (openItemPicker: same list, same onAdd, same scan and offline copy), full screen on a
 * phone and as a card on a wider screen, and the page under it keeps its place. A pick that adds a line scrolls that line into view
 * with the cursor in its quantity box, `focus(index)` naming the box of the line at that index (the last); a screen that moves the
 * cursor itself leaves `focus` out. Nothing is drawn while there are no lines: the search box above is the start.
 */
export function AddItemBelow({ picker, lines, focus }: { picker: string; lines: readonly string[]; focus?: (index: number) => string }) {
  const button = useRef<HTMLButtonElement>(null);
  // The lines as last drawn, read when the picker closes: a pick and the close land in the same render.
  const drawn = useRef(lines);
  drawn.current = lines;
  if (lines.length === 0) return null;
  const onClick = () => {
    const before = drawn.current;
    const opened = openItemPicker(picker, {
      returnTo: button.current,
      onClose: () => {
        // The line the pick added, wherever the screen put it: never just the last one (review of #1050).
        const at = focus ? addedLine(before, drawn.current) : -1;
        const box = at >= 0 && focus ? document.getElementById(focus(at)) : null;
        if (!box) return;
        box.scrollIntoView?.({ block: 'center' });
        box.focus({ preventScroll: true });
        // The phone's keyboard opens after the focus and shrinks what can be seen: the box is brought back into view then.
        const vv = typeof window !== 'undefined' ? window.visualViewport : null;
        if (vv) {
          const again = () => { if (document.activeElement === box) box.scrollIntoView?.({ block: 'center' }); };
          vv.addEventListener('resize', again);
          setTimeout(() => vv.removeEventListener('resize', again), 2500);
        }
      },
    });
    if (opened) return;
    // A picker that is not drawn (a screen whose picker id drifted) or is switched off: the search at the top is offered instead of
    // nothing.
    const top = document.getElementById(`${picker}-open`) ?? document.getElementById(picker);
    top?.scrollIntoView?.({ block: 'start' });
    top?.focus({ preventScroll: true });
    if (import.meta.env.DEV) console.warn(`AddItemBelow: no item picker "${picker}" on this screen`);
  };
  return (
    <div className="add-item-below">
      <button ref={button} type="button" className="btn-ghost" data-testid={`${picker}-add-below`} onClick={onClick}>
        {icons.plus}
        <span>Add an item</span>
      </button>
    </div>
  );
}

/** The phone's item picker: a button that looks like the search box, and the full screen it opens. */
function ItemScreen<T>(props: ItemComboboxProps<T> & {
  /** A wider screen's picker opened only by openItemPicker: no button of its own, as the box beside it is the way in. */
  detached?: boolean;
  /** Detached only: told the words the box at the top held as the card opens, and null once it has closed. */
  onHold?: (text: string | null) => void;
}) {
  const { id, label, search, onPick, detached = false, onHold } = props;
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLElement | null>(null);
  const wasOpen = useRef(false);
  const from = useRef<OpenFrom | null>(null);
  // Detached: what the box at the top held when the card opened, given back to it when the card closes.
  const held = useRef('');
  // Where the screen is drawn: inside the Radix sheet or dialog the button stands in, else the page. A Radix modal turns off taps
  // and focus outside its own content and treats a tap there as outside, so a screen in the body would not take a tap (review of #997).
  const [host, setHost] = useState<HTMLElement | null>(null);
  const openScreen = (seed = '', by: OpenFrom | null = null) => {
    from.current = by;
    if (detached) {
      // The card starts empty; the box at the top keeps its own words, drawn still while the card is open.
      held.current = search.text;
      onHold?.(search.text);
      search.clear();
    }
    setHost((opener.current?.closest('[role="dialog"]') as HTMLElement | null) ?? document.body);
    if (seed !== '') search.setText(seed);
    props.onOpen?.();
    setOpen(true);
  };
  // Focus goes back to the button that opened the picker, unless the add moved it on (a new line's quantity, a dialog). Opened from
  // under the lines (issue #1048) it goes back there without scrolling, so the page stays where it was.
  useEffect(() => {
    if (wasOpen.current && !open) {
      const by = from.current;
      from.current = null;
      const now = document.activeElement;
      if (!now || now === document.body) {
        if (by?.returnTo?.isConnected) by.returnTo.focus({ preventScroll: true });
        else if (!detached) opener.current?.focus();
      }
      if (detached) {
        const kept = held.current;
        held.current = '';
        onHold?.(null);
        if (kept !== '') search.setText(kept);
      }
      by?.onClose?.();
    }
    wasOpen.current = open;
  }, [open, detached]);
  // openItemPicker's way in, on the anchor below (the button, or a hidden mark on a wider screen).
  // A picker the screen switched off (while saving, with no branch) is never opened from under the lines (review of #1050).
  const openLatest = useRef<typeof openScreen | null>(null);
  openLatest.current = props.disabled ? null : openScreen;
  useEffect(() => {
    const anchor = opener.current;
    if (!anchor || open) return;
    const on = (e: Event) => {
      const openNow = openLatest.current;
      if (!openNow) return;
      e.preventDefault();
      openNow('', (e as CustomEvent<OpenFrom>).detail ?? {});
    };
    anchor.addEventListener(OPEN_EVENT, on);
    return () => anchor.removeEventListener(OPEN_EVENT, on);
  }, [open, detached]);
  // While the screen is open the page behind does not scroll, and the phone's Back gesture closes the screen, not the page.
  useEffect(() => {
    if (!open) return;
    const was = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    // One step deeper than whatever it opens over (a sheet), so the one Back closes the picker only (back.tsx, issue #1075).
    const depth = pushOverlayStep({ itemScreen: id });
    const onPop = () => {
      // The step we took off ourselves lands later, and it must not close a picker reopened in between (a scanner typing on).
      if (backClosesAt(depth)) setOpen(false);
    };
    window.addEventListener('popstate', onPop);
    return () => {
      document.body.style.overflow = was;
      window.removeEventListener('popstate', onPop);
      // Closed by Back, a pick or Escape: take our own history step off again.
      // Counted in the one count of our own Back steps (back.tsx, issue #1075), shared with the sheets.
      takeOwnStepOff(() => (window.history.state as { itemScreen?: string } | null)?.itemScreen === id);
    };
  }, [open, id]);
  // The phone's keyboard: the screen is as tall as what the person can see. Chrome Android resizes only the visual viewport
  // (the page's own viewport meta is left alone), and iOS Safari never resizes the page, so the screen follows the visual
  // viewport itself, and the list ends above the keyboard.
  const panel = useRef<HTMLDivElement>(null);
  // A laptop's card (issue #1008) is as wide as the screen is: a phone turned past 720px while the picker is open becomes the card.
  const [wide, setWide] = useState(() => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(min-width: 720px)').matches);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(min-width: 720px)');
    const on = () => setWide(mq.matches);
    mq.addEventListener?.('change', on);
    return () => mq.removeEventListener?.('change', on);
  }, []);
  useEffect(() => {
    const vv = window.visualViewport;
    // A laptop's card (issue #1008) has the height the stylesheet gives it, not the visible page's.
    if (!open || !vv || (props.modal && wide)) return;
    const fit = () => {
      const el = panel.current;
      if (!el) return;
      el.style.height = `${vv.height}px`;
      el.style.transform = vv.offsetTop ? `translateY(${vv.offsetTop}px)` : '';
    };
    fit();
    vv.addEventListener('resize', fit);
    vv.addEventListener('scroll', fit);
    return () => {
      vv.removeEventListener('resize', fit);
      vv.removeEventListener('scroll', fit);
    };
  }, [open, host, props.modal, wide]);
  // Past 720px wide (a turned tablet) the screen gives way to the inline box, which carries on with the same words and matches.
  const close = () => {
    search.clear();
    setOpen(false);
  };
  const screenNode = open && host && createPortal(
        <>
        {props.modal && <div className="ip-backdrop" data-testid={`${id}-backdrop`} onClick={close} />}
        <div ref={panel} className={props.modal ? 'ip-screen ip-modal' : 'ip-screen'} role="dialog" aria-modal="true" aria-label={label}
          onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } }}>
          <Box {...props} id={`${id}-screen`} screen hint={props.hint ?? 'Type a name or code'} onPick={(item) => {
            // Opened from under the lines (issue #1048): the add and the close are committed inside the tap, then the cursor is moved
            // to the new line's quantity right here in the tap's own handler, not from an effect, so a phone opens its keyboard for
            // that box (iOS opens it only for a focus made during a tap). The close effect then has no onClose left to call.
            const by = from.current;
            if (by) {
              from.current = { ...by, onClose: undefined };
              flushSync(() => { onPick(item); close(); });
              by.onClose?.();
            } else { onPick(item); close(); }
          }} onBack={close} />
        </div>
        </>,
        host,
      );
  if (detached) return <span hidden data-item-picker={id} ref={(el) => { opener.current = el; }}>{screenNode}</span>;
  return (
    <div className="sb cb">
      <label id={`${id}-label`} htmlFor={`${id}-open`}>{label}{props.required ? <span className="field-star" aria-hidden="true"> *</span> : null}</label>
      <div className={props.beside ? 'ip-field ip-field-beside' : 'ip-field'}>
      <button ref={(el) => { opener.current = el; }} data-item-picker={id} id={`${id}-open`} type="button" className={props.chosen ? 'ip-open ip-chosen' : 'ip-open'} aria-haspopup="dialog" aria-labelledby={`${id}-label ${id}-open`}
        disabled={props.disabled} aria-invalid={props.invalid || undefined} aria-required={props.required || undefined} aria-describedby={props.describedBy} onClick={() => openScreen()}
        // Issue #1049: a value once chosen, so focusFirstMissing (Field.tsx) reads a required picker as filled, never as empty.
        value={props.chosen ? props.openText : ''}
        // After a pick the cursor stands on this button. A key typed here (a keyboard or a wedge scanner) opens the screen with
        // that key in the box, so the next item is typed or scanned straight away.
        onKeyDown={(e) => { if (e.key.length === 1 && e.key !== ' ' && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); openScreen(e.key); } }}>
        <span aria-hidden="true">{icons.search}</span>
        {props.openText ?? 'Name or code'}
      </button>
      {props.beside}
      </div>
      {screenNode}
    </div>
  );
}

function Box<T>({ id, label, search, results, fetching = false, error, optionKey, renderOption, onPick, optionDisabled, hint, emptyText, offerWhenEmpty, noun, local = false, listOnOpen = false, screen = false, onBack }: ItemComboboxProps<T> & {
  /** Inside the full screen picker: the list fills the screen and a Back button stands before the box. */
  screen?: boolean;
  onBack?: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const listId = `${id}-list`;
  const optionId = useId();
  const [open, setOpen] = useState(!listOnOpen);
  const limit = screen ? SCREEN_LIMIT : listOnOpen ? Number.MAX_SAFE_INTEGER : PICKER_LIMIT;
  // Issue #999: a list held on the phone is its own answer. It is settled whenever it has loaded, it is not cut to a limit, and
  // the screen shows it before anything is typed.
  const whole = screen && local;
  // Matches show only once the answer is for what is in the box: while more is typed, or the answer is on its way, the list
  // says Searching and holds no option, so neither a tap nor Enter can pick a match of an earlier search.
  const settled = whole ? results !== undefined : !search.pending && !fetching && results !== undefined;
  const shown = settled ? (whole ? results ?? [] : (results ?? []).slice(0, limit)) : [];
  const answer = settled ? (whole ? `${search.text}\n${results?.length}` : `${search.term}\n${(results ?? []).map(optionKey).join('|')}`) : null;
  // The highlight belongs to one answer, so a new answer starts with nothing highlighted in the same render.
  const [highlight, setHighlight] = useState<{ answer: string | null; index: number }>({ answer: null, index: -1 });
  const active = highlight.answer === answer && answer !== null ? highlight.index : -1;
  const setActive = (index: number) => setHighlight({ answer, index });
  const typed = search.text.trim() !== '';
  const expanded = whole || (screen ? typed : open && (typed || listOnOpen));
  const empty = emptyText?.(whole ? search.text.trim() : search.term);
  const status = whole
    ? settled ? (shown.length === 0 ? empty ?? noMatch(search.text.trim()) : `${shown.length} ${shown.length === 1 ? (noun ?? ITEMS).one : (noun ?? ITEMS).many}${typed ? ' found' : ''}`) : ''
    : pickerStatus({ text: search.text, term: search.term, settled, count: settled ? shown.length : undefined, more: (results?.length ?? 0) > limit, empty, noun });

  // The windowed list: only the rows in view (and a few either side) are drawn, between two spacers as tall as the rest.
  const pop = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ top: 0, height: 0 });
  const measure = () => {
    const el = pop.current;
    if (el) setView((v) => (v.top === el.scrollTop && v.height === el.clientHeight ? v : { top: el.scrollTop, height: el.clientHeight }));
  };
  useLayoutEffect(() => {
    if (!whole) return;
    const el = pop.current;
    if (!el) return;
    measure();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    return () => ro?.disconnect();
  }, [whole, settled]);
  // Typing starts the list again at its top.
  useLayoutEffect(() => {
    // No read of the list's size here: that would force a layout inside the key; the scroll event and the observer measure.
    if (whole && pop.current) {
      pop.current.scrollTop = 0;
      setView((v) => (v.top === 0 ? v : { top: 0, height: v.height }));
    }
  }, [whole, search.text]);
  // Issue #1068: rows grow to fit a wrapped name, so each drawn row's height is kept by its key (a row not yet drawn counts as
  // ROW_PX) and the top of every row is the sum of the heights above it. The observer reads the sizes after layout, so a key never
  // forces a layout of its own; a changed height draws the list again.
  const heights = useRef(new Map<string, number>());
  const [measured, setMeasured] = useState(0);
  const offsets = useMemo(() => {
    if (!whole) return null;
    const o = new Float64Array(shown.length + 1);
    for (let i = 0; i < shown.length; i++) o[i + 1] = (o[i] ?? 0) + (heights.current.get(optionKey(shown[i] as T)) ?? ROW_PX);
    return o;
    // optionKey is a new function on each render of the screen and gives the same keys; measured stands for the heights.
  }, [whole, shown, measured]);
  const viewHeight = view.height > 0 ? view.height : 800;
  const first = offsets ? Math.max(0, rowAt(offsets, view.top) - OVERSCAN) : 0;
  const last = offsets ? Math.min(shown.length, rowAt(offsets, view.top + viewHeight) + 1 + OVERSCAN) : shown.length;
  const drawn = whole ? shown.slice(first, last) : shown;
  const list = useRef<HTMLUListElement>(null);
  const sizer = useRef<ResizeObserver | null>(null);
  // Issue #1072: what the observer needs of the last render, and the row kept at the top of the view across a measurement.
  const laidOut = useRef(offsets);
  laidOut.current = offsets;
  const rowWidth = useRef<number | null>(null);
  // Issue #1166: `at` is where the top row was drawn, below the view's top, before the heights this pin is for; `li` is that row.
  // The put back moves the row back to `at` as drawn, so a height counted wrong elsewhere in the list cannot move it.
  const pin = useRef<{ row: number; into: number; li?: HTMLElement; at?: number } | null>(null);
  // Issue #1166: what the last put back could not write, when the browser keeps whole pixels of scroll, and the scroll it left.
  const owed = useRef<{ at: number; by: number } | null>(null);
  /** Where row `row` is drawn now and where it was before rows above it grew by `grown` px, or nothing when it is not drawn. */
  const drawnAt = (row: number, grown: number): { li?: HTMLElement; at?: number } => {
    const el = pop.current;
    const li = list.current?.querySelector<HTMLElement>(`[aria-posinset="${row + 1}"]`);
    if (!el || !li) return {};
    const owe = owed.current && owed.current.at === el.scrollTop ? owed.current.by : 0;
    return { li, at: li.getBoundingClientRect().top - el.getBoundingClientRect().top - grown - owe };
  };
  useLayoutEffect(() => {
    if (!whole || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      let changed = false;
      let cleared = false;
      const grew: [number, number][] = [];
      for (const e of entries) {
        const target = e.target as HTMLElement;
        // Issue #1072: a new row width (a phone turned round) wraps every name afresh, so the heights kept at the old width go.
        const w = e.borderBoxSize?.[0]?.inlineSize ?? target.getBoundingClientRect().width;
        if (w > 0 && rowWidth.current !== null && Math.abs(rowWidth.current - w) >= 0.5) {
          heights.current.clear();
          changed = true;
          cleared = true;
        }
        if (w > 0) rowWidth.current = w;
        const key = target.dataset.row;
        const h = e.borderBoxSize?.[0]?.blockSize ?? target.getBoundingClientRect().height;
        if (key === undefined || !(h > 0)) continue;
        if (Math.abs((heights.current.get(key) ?? ROW_PX) - h) < 0.5) {
          // Issue #1091: a row as tall as counted is kept as ROW_PX, so the same-commit read below never reads it again.
          if (!heights.current.has(key)) heights.current.set(key, ROW_PX);
          continue;
        }
        grew.push([Number(target.getAttribute('aria-posinset')) - 1, h - (heights.current.get(key) ?? ROW_PX)]);
        heights.current.set(key, h);
        changed = true;
      }
      if (!changed) return;
      // Issue #1072: rows above the view that measure taller (or shorter) than counted would move what is in view. iOS Safari has
      // no scroll anchoring, and Chrome's is off for this list (overflow-anchor: none in search.css), so the list keeps the row at
      // the top of the view itself: the row and how far into it the view starts, put back once the new heights are laid out.
      // Issue #1166: and where the row was drawn before the rows above it changed, read from the page, not summed from the heights.
      const el = pop.current;
      const before = laidOut.current;
      if (el && before && el.scrollTop > 0) {
        const row = rowAt(before, el.scrollTop);
        const grown = grew.reduce((sum, [i, by]) => (i < row ? sum + by : sum), 0);
        pin.current = { row, into: el.scrollTop - (before[row] ?? 0), ...(cleared ? {} : drawnAt(row, grown)) };
      }
      // Laid out before the browser paints, so neither the jump nor the put back is ever seen.
      flushSync(() => setMeasured((n) => n + 1));
    });
    sizer.current = ro;
    return () => {
      ro.disconnect();
      sizer.current = null;
    };
  }, [whole]);
  // Issue #1072: after a measurement, the row that was at the top of the view goes back there; and a highlight moved by the arrow
  // keys whose row grew past the bottom of the view is scrolled up into it (its top stays in view). A row the person scrolled away
  // from is not pulled back.
  const keyed = useRef(false);
  // Issue #1166: where the pointer last was over the list. A browser sends a mousemove with the pointer standing still when the
  // rows move under it (WebKit's hover after a scroll); only a pointer that really moved highlights a row, so a resting mouse
  // never takes the highlight from the arrow keys or scrolls the list. The first event over the list only sets where it is.
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const pointerMoved = (x: number, y: number): boolean => {
    const was = pointer.current;
    pointer.current = { x, y };
    return was !== null && (was.x !== x || was.y !== y);
  };
  useLayoutEffect(() => {
    const el = pop.current;
    const p = pin.current;
    pin.current = null;
    if (!el || !offsets) return;
    if (p && p.row < shown.length) {
      // Issue #1166: when the row is drawn, it goes back to where it was drawn, moved by what the page shows now; the sum of the
      // heights is only the way back for a row no longer drawn. What a whole-pixel scroll could not write is owed to the next one.
      // Rows newly drawn above it in this commit are left out: the read below puts the row back for them.
      let unread = 0;
      for (const li of list.current?.children ?? []) {
        const key = (li as HTMLElement).dataset.row;
        if (!p.li || key === undefined || heights.current.has(key) || Number(li.getAttribute('aria-posinset')) - 1 >= p.row) continue;
        const h = li.getBoundingClientRect().height;
        if (h > 0 && Math.abs(h - ROW_PX) >= 0.5) unread += h - ROW_PX;
      }
      const want = p.li?.isConnected && p.at !== undefined
        ? el.scrollTop + (p.li.getBoundingClientRect().top - el.getBoundingClientRect().top - unread - p.at)
        : (offsets[p.row] ?? 0) + Math.min(p.into, (offsets[p.row + 1] ?? 0) - (offsets[p.row] ?? 0));
      if (Math.abs(el.scrollTop - want) >= 0.5) el.scrollTop = want;
      owed.current = { at: el.scrollTop, by: want - el.scrollTop };
    }
    if (keyed.current && active >= 0 && active < shown.length) {
      const top = offsets[active] ?? 0;
      const bottom = offsets[active + 1] ?? top;
      const end = el.scrollTop + el.clientHeight;
      if (top >= el.scrollTop && top < end && bottom > end + 0.5) el.scrollTop = Math.min(top, bottom - el.clientHeight);
    }
    // Only a measurement runs this; a new highlight is moved by the effect below.
  }, [measured]);
  // Review of #1087 (WebKit): rows newly drawn above the view while scrolling up are measured in the same commit, not left to the
  // observer, whose report WebKit can deliver a frame or more later, after the rows have been painted taller than counted (a jump of
  // a row or two on an iPhone). Only when the list is scrolled down, so a key, which starts the list again at its top, never forces
  // a layout here; the read is one layout the browser was about to do anyway.
  // Issue #1091: kept on every engine although only the WebKit run (item-scroll.webkit.layout.test.ts) fails without it; Chromium's
  // observer reports before paint, so there the observer alone holds the top row. A row read here at ROW_PX is kept as ROW_PX, so
  // a row as tall as counted is read once and never again.
  // Issue #1166: every new row is read here, the ones in and below the view too, not only those above the top row. A row left to a
  // late report was drawn and seen at its own height while it still counted as ROW_PX; scrolled above the top row before the
  // report came, its height was then put back as if it had just grown, so the top row settled too high by what it grew (the 3px
  // to 20px of WebKit on the hosted runner). Read here, no drawn row is ever counted at a height it is not drawn at.
  useLayoutEffect(() => {
    const el = pop.current;
    if (!whole || !el || !offsets || el.scrollTop <= 0) return;
    const row = rowAt(offsets, el.scrollTop);
    const fresh: [string, number, number][] = [];
    for (const li of list.current?.children ?? []) {
      const i = Number(li.getAttribute('aria-posinset')) - 1;
      const key = (li as HTMLElement).dataset.row;
      if (key === undefined || heights.current.has(key)) continue;
      fresh.push([key, i, li.getBoundingClientRect().height]);
    }
    const grown = fresh.filter(([, , h]) => h > 0 && Math.abs(h - ROW_PX) >= 0.5);
    for (const [key, , h] of fresh) if (h > 0 && Math.abs(h - ROW_PX) < 0.5) heights.current.set(key, ROW_PX);
    if (grown.length === 0) return;
    // Only rows above the top row move it; where it is drawn now, less what they grew, is where it was drawn before them.
    const above = grown.reduce((sum, [, i, h]) => (i < row ? sum + h - ROW_PX : sum), 0);
    if (grown.some(([, i]) => i < row)) pin.current = { row, into: el.scrollTop - (offsets[row] ?? 0), ...drawnAt(row, above) };
    for (const [key, , h] of grown) heights.current.set(key, h);
    // An update from a layout effect is laid out before the browser paints, and the effect above puts the top row back.
    setMeasured((n) => n + 1);
  });
  // The rows drawn now are the ones watched: rows scrolled away are let go, so a long scroll holds no element it no longer shows.
  useLayoutEffect(() => {
    const ro = sizer.current;
    if (!ro) return;
    ro.disconnect();
    for (const li of list.current?.children ?? []) ro.observe(li);
  });

  // A screen opened with a typed key has that key in the box: the cursor goes after it.
  useEffect(() => {
    const el = input.current;
    if (screen && el) el.setSelectionRange(el.value.length, el.value.length);
  }, [screen]);
  useEffect(() => {
    if (active < 0) return;
    const el = pop.current;
    if (whole && el) {
      // Issue #1166: only a highlight the arrow keys moved brings its row into view. One the pointer moved (a mouse resting over
      // the list while it scrolls, WebKit's hover after a scroll) is under the pointer already; moving the list for it scrolled
      // the half-hidden top row into full view, by its counted offset, between a scroll and its put back (18px to 63px).
      if (!keyed.current) return;
      // The row may not be drawn, so the list is moved by arithmetic.
      const top = offsets?.[active] ?? active * ROW_PX;
      const bottom = offsets?.[active + 1] ?? top + ROW_PX;
      if (top < el.scrollTop) el.scrollTop = top;
      else if (bottom > el.scrollTop + el.clientHeight) el.scrollTop = bottom - el.clientHeight;
      return;
    }
    document.getElementById(`${optionId}-${active}`)?.scrollIntoView?.({ block: 'nearest' });
    // Only a new highlight moves the list; a row measured later does not pull it back.
  }, [active, optionId, whole]);

  const pick = (item: T) => {
    if (optionDisabled?.(item)) return;
    onPick(item);
    setActive(-1);
    // The full screen picker has closed and emptied the search itself (and the card of issue #1048 has given the box at the top
    // its words back), so only the box in the page is emptied for the next item.
    if (screen) return;
    search.clear();
    input.current?.focus();
    // After the focus, which opens the list: a pick closes it, and a tap on the box opens it again.
    if (listOnOpen) setOpen(false);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setOpen(true);
      if (shown.length === 0) return;
      keyed.current = true;
      setActive(e.key === 'ArrowDown' ? Math.min(active + 1, shown.length - 1) : Math.max(active - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const item = expanded && active >= 0 ? shown[active] : undefined;
      if (item !== undefined) pick(item);
      else search.flush();
    } else if (e.key === 'Escape') {
      // An Escape that closes the list or empties the box belongs to the picker, so a panel around it does not close as well;
      // with the list closed and the box empty it goes on to the panel.
      if ((whole || !expanded) && search.text === '') return;
      e.preventDefault();
      e.stopPropagation();
      if (expanded && !whole) setOpen(false);
      else search.clear();
      setActive(-1);
    }
  };

  return (
    <div
      className={screen ? 'sb cb ip-box' : 'sb cb'}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <label id={`${id}-label`} htmlFor={id} className={screen ? 'visually-hidden' : undefined}>{label}</label>
      <div className="cb-anchor">
        <div className="sb-field">
          {screen && <button type="button" className="ip-back" aria-label="Back" onClick={onBack}>{icons.back}</button>}
          <input
            autoFocus={screen}
            id={id}
            ref={input}
            {...search.inputProps}
            role="combobox"
            aria-expanded={expanded}
            // Names the list only while it is drawn, so it never points at nothing.
            aria-controls={expanded ? listId : undefined}
            aria-autocomplete="list"
            aria-activedescendant={expanded && active >= 0 ? `${optionId}-${active}` : undefined}
            aria-describedby={`${id}-status`}
            onChange={(e) => {
              // #1087 review: new words are a new list, so a highlight the arrow keys moved no longer pulls the view after a measurement.
              keyed.current = false;
              search.setText(e.target.value);
              setOpen(true);
            }}
            onFocus={() => setOpen(true)}
            onClick={listOnOpen ? () => setOpen(true) : undefined}
            onKeyDown={onKeyDown}
          />
          {search.text !== '' && (
            <button type="button" className="sb-clear" aria-label="Clear search" onClick={() => { search.clear(); input.current?.focus(); }}>
              Clear
            </button>
          )}
        </div>
        {expanded && (
          <div className={whole ? 'cb-pop ip-local' : 'cb-pop'} ref={pop} onScroll={whole ? measure : undefined}>
            <ul id={listId} ref={list} role="listbox" aria-labelledby={`${id}-label`} className="cb-list"
              style={offsets ? { paddingTop: offsets[first], paddingBottom: (offsets[shown.length] ?? 0) - (offsets[last] ?? 0) } : undefined}>
              {drawn.map((item, k) => {
                const i = first + k;
                return (
                <li
                  key={optionKey(item)}
                  data-row={whole ? optionKey(item) : undefined}
                  id={`${optionId}-${i}`}
                  role="option"
                  aria-selected={i === active}
                  aria-disabled={optionDisabled?.(item) || undefined}
                  aria-setsize={whole ? shown.length : undefined}
                  aria-posinset={whole ? i + 1 : undefined}
                  className="cb-option"
                  // The press keeps the cursor in the box, so the list does not close before the tap lands.
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseMove={(e) => {
                    if (!pointerMoved(e.clientX, e.clientY)) return;
                    keyed.current = false;
                    if (i !== active) setActive(i);
                  }}
                  onClick={() => pick(item)}
                >
                  {renderOption(item, screen)}
                </li>
                );
              })}
            </ul>
            {error}
            {settled && shown.length === 0 && <p className="cb-empty">{empty ?? noMatch(whole ? search.text.trim() : search.term)}</p>}
            {screen && settled && typed && shown.length === 0 && offerWhenEmpty && onBack && <div className="cb-offer">{offerWhenEmpty(search.text.trim(), onBack)}</div>}
            {!settled && !error && <p className="cb-empty">{whole ? `Loading ${(noun ?? ITEMS).many}` : 'Searching'}</p>}
          </div>
        )}
      </div>
      {!expanded && !typed && hint && <p className={screen ? 'hint ip-hint' : 'hint'}>{hint}</p>}
      <p id={`${id}-status`} className="sb-status" role="status" aria-live="polite">
        {status}
      </p>
    </div>
  );
}
