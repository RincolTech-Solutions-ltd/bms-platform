import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from 'react';
import { businessToday } from '../../../api/retail';
import { DaysSheet } from '../../../app/ui/DaysSheet';
import { RANGE_CHOICES, changeOf, customProblem, stepWords, type RangeChoice } from './range-state';
import { money } from './ui';
import { Amounts } from '../../../components/Amounts';

// The range picker and the range chart of the Retail home (issue #428). The chart is inline SVG with no style attribute (the
// CSP refuses inline styles): a line of the range and, dashed, the same steps of the period before. Hover, tap or the arrow keys
// pick a step, and its value is read out under the chart.

// Choose days opens the one days chooser, DaysSheet (issue #988), the same sheet as the days button of lists and reports: this
// picker keeps its own chips and RangeChoice values, and only the days are chosen there.
export function RangePicker({ value, onChange, today }: { value: RangeChoice; onChange: (choice: RangeChoice) => void; /** The business's day: no range may end after it. */ today?: string }) {
  const [open, setOpen] = useState(false);
  const last = today ?? businessToday();
  return (
    <div className="rc-picker" data-tour="home-range">
      <div className="rc-chips" role="group" aria-label="Which days to show">
        {RANGE_CHOICES.map((c) => (
          <button
            key={c.period}
            type="button"
            className="rc-chip"
            aria-pressed={value.period === c.period}
            onClick={() => (c.period === 'custom' ? setOpen(true) : onChange({ period: c.period }))}
          >
            {c.label}
          </button>
        ))}
      </div>
      <DaysSheet
        open={open}
        onClose={() => setOpen(false)}
        from={value.from ?? ''}
        to={value.to ?? ''}
        today={last}
        problem={(from, to) => customProblem(from, to, last)}
        onShow={({ from, to }) => {
          setOpen(false);
          onChange({ period: 'custom', from, to });
        }}
      />
    </div>
  );
}

/**
 * Up or down on the period before, in words as well as colour: "Down 20 (95%)", "Up 3 (12%)" (#732). What it is set against is
 * said once at the top by {@link CompareLine}, and to a screen reader on each line, which it may reach on its own. Nothing when
 * there is no period before.
 */
export function ChangeLine({ now, before, words, format = money }: { now: number; before: number | undefined; words: string; format?: (n: number) => string }) {
  if (before === undefined) return null;
  const c = changeOf(now, before);
  const pct = c.percent === null ? '' : ` (${Math.abs(c.percent)}%)`;
  const text = c.direction === 'same' ? 'No change' : `${c.direction === 'up' ? 'Up' : 'Down'} ${format(Math.abs(c.amount))}${pct}`;
  return (
    <span className={`rc-change rc-${c.direction} num`}>
      {c.direction !== 'same' && <span aria-hidden="true">{c.direction === 'up' ? '▲ ' : '▼ '}</span>}
      <Amounts>{text}</Amounts>
      {words && <span className="visually-hidden">, compared with {words}</span>}
    </span>
  );
}

/** The one quiet line at the top of a summary that says what every change line under it is set against (#732). */
export function CompareLine({ words }: { words: string }) {
  return words ? <p className="hint" data-testid="compare-line">Compared with {words}</p> : null;
}

export interface ChartPoint {
  start: string;
  value: number;
  previous?: number;
}

const W = 320;
const H = 150;
const TOP = 8;
const BOTTOM = 8;
const SIDE = 6;

function line(values: number[], max: number): string {
  const step = values.length > 1 ? (W - 2 * SIDE) / (values.length - 1) : 0;
  return values
    .map((v, i) => `${(values.length > 1 ? SIDE + i * step : W / 2).toFixed(1)},${(TOP + (1 - v / max) * (H - TOP - BOTTOM)).toFixed(1)}`)
    .join(' ');
}

/**
 * The sales of a range a step at a time, with the period before dashed behind it. With `bars` (the profit drill of Business
 * evaluation, issue #1255) the same chart draws one bar per step instead, from a zero line, so a loss goes below it; tapping a
 * bar, or Enter on the picked one, calls `onOpen` with its place, and `format` writes the amounts (a loss in words).
 */
export function RangeChart({ points, group, label, beforeWords, legend, bars = false, onOpen, format = money }: {
  points: ChartPoint[];
  group: string;
  label: string;
  beforeWords?: string;
  legend?: ReactNode;
  bars?: boolean;
  onOpen?: (index: number) => void;
  format?: (n: number) => string;
}) {
  const [active, setActive] = useState<number | null>(null);
  const n = points.length;
  const first = points[0];
  // The chart's box is read once, on pointerdown (or the first move of a hover), not on every move: reading it forces a layout.
  // A resize or a scroll drops it, as either moves the chart under the pointer.
  const rect = useRef<DOMRect | null>(null);
  useEffect(() => {
    const drop = () => { rect.current = null; };
    window.addEventListener('resize', drop);
    window.addEventListener('scroll', drop, { passive: true, capture: true });
    return () => {
      window.removeEventListener('resize', drop);
      window.removeEventListener('scroll', drop, { capture: true });
    };
  }, []);
  // What a screen reader hears follows the pick a moment after it settles, not every step of a drag.
  const [spoken, setSpoken] = useState<number | null>(null);
  useEffect(() => {
    const t = setTimeout(() => setSpoken(active), 600);
    return () => clearTimeout(t);
  }, [active]);
  if (!first) return null;
  const withBefore = !bars && points.some((p) => p.previous !== undefined);
  const max = Math.max(bars ? 0 : 1, ...points.map((p) => Math.max(p.value, p.previous ?? 0)));
  // Bars start at zero, so a loss is drawn below the line; a line keeps zero at the bottom, as before.
  const min = bars ? Math.min(0, ...points.map((p) => p.value)) : 0;
  const span = max - min || 1;
  const at = active === null ? n - 1 : Math.min(active, n - 1);
  const slot = (W - 2 * SIDE) / n;
  const step = n > 1 ? (W - 2 * SIDE) / (n - 1) : 0;
  const x = bars ? SIDE + (at + 0.5) * slot : n > 1 ? SIDE + at * step : W / 2;
  const y = (v: number) => TOP + ((max - v) / span) * (H - TOP - BOTTOM);
  const place = (clientX: number, box: DOMRect) =>
    bars
      ? Math.max(0, Math.min(n - 1, Math.floor(((clientX - box.left) / box.width) * n)))
      : Math.max(0, Math.min(n - 1, Math.round(((clientX - box.left) / box.width) * (n - 1))));
  const pick = (e: PointerEvent<SVGSVGElement>) => {
    if (e.type === 'pointerdown' || rect.current === null) rect.current = e.currentTarget.getBoundingClientRect();
    const box = rect.current;
    if (box.width <= 0) return;
    setActive(place(e.clientX, box));
  };
  const open = (e: MouseEvent<SVGSVGElement>) => {
    if (!onOpen) return;
    const box = e.currentTarget.getBoundingClientRect();
    // A tap opens the bar under it; with no box to measure (a test, a click from the keyboard) the picked one.
    onOpen(box.width > 0 && e.clientX > 0 ? place(e.clientX, box) : at);
  };
  const keys = (e: KeyboardEvent<SVGSVGElement>) => {
    if (onOpen && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      onOpen(at);
      return;
    }
    const moves: Record<string, number> = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: n - 1 };
    const to = moves[e.key];
    if (to !== undefined) {
      e.preventDefault();
      setActive(Math.max(0, Math.min(n - 1, to)));
    }
  };
  const p = points[at] ?? first;
  const last = points[n - 1] ?? first;
  const zero = y(0);
  const said = spoken === null ? undefined : (points[Math.min(spoken, n - 1)] ?? first);
  return (
    <figure className="rc-chart">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="slider"
        aria-label={`${label}. Use the arrow keys to read each step${onOpen ? ', Enter to open it' : ''}.`}
        aria-orientation="horizontal"
        aria-valuemin={0}
        aria-valuemax={n - 1}
        aria-valuenow={at}
        aria-valuetext={`${stepWords(p.start, group)}, ${format(p.value)}`}
        tabIndex={0}
        className={onOpen ? 'rc-opens' : undefined}
        onPointerMove={pick}
        onPointerDown={pick}
        onClick={bars ? open : undefined}
        onKeyDown={keys}
      >
        {bars ? (
          <>
            {points.map((q, i) => {
              const top = Math.min(y(q.value), zero);
              return (
                <rect
                  key={q.start}
                  data-bar={i}
                  className={`rc-bar${q.value < 0 ? ' rc-bar-loss' : ''}${i === at ? ' rc-bar-on' : ''}`}
                  x={SIDE + i * slot + slot * 0.15}
                  y={top}
                  width={Math.max(1, slot * 0.7)}
                  height={Math.max(1, Math.abs(y(q.value) - zero))}
                  rx={2}
                />
              );
            })}
            <line className="rc-base" x1={SIDE} y1={zero} x2={W - SIDE} y2={zero} />
          </>
        ) : (
          <>
            <line className="rc-base" x1={SIDE} y1={H - BOTTOM} x2={W - SIDE} y2={H - BOTTOM} />
            {withBefore && <polyline className="rc-prev" points={line(points.map((q) => q.previous ?? 0), max)} />}
            <polyline className="rc-line" points={line(points.map((q) => q.value), max)} />
            <line className="rc-cursor" x1={x} y1={TOP} x2={x} y2={H - BOTTOM} />
            {withBefore && p.previous !== undefined && <circle className="rc-dot-prev" cx={x} cy={y(p.previous)} r={3.5} />}
            <circle className="rc-dot" cx={x} cy={y(p.value)} r={4.5} />
          </>
        )}
      </svg>
      <div className="rc-axis" aria-hidden="true">
        <span>{stepWords(first.start, group)}</span>
        {n > 1 && <span>{stepWords(last.start, group)}</span>}
      </div>
      <span className="visually-hidden" aria-live="polite" data-testid="rc-spoken">
        {said ? `${stepWords(said.start, group)}, ${format(said.value)}` : ''}
      </span>
      <figcaption className="rc-readout">
        <strong>{stepWords(p.start, group)}</strong> <span className="num">{format(p.value)}</span>
        {p.previous !== undefined && beforeWords && <span className="hint"> ({beforeWords}: <Amounts>{money(p.previous)}</Amounts>)</span>}
      </figcaption>
      {legend}
    </figure>
  );
}

/** The key under the chart: the range as a line, the period before dashed. */
export function ChartLegend({ before }: { before?: string }) {
  return (
    <p className="rc-legend hint">
      <span className="rc-key rc-key-now" aria-hidden="true" /> These days
      {before && <> <span className="rc-key rc-key-prev" aria-hidden="true" /> {before}</>}
    </p>
  );
}
