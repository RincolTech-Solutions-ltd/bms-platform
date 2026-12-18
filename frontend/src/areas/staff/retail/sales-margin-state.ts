// The margin of a row of All sales in the Profit view (issue #1252, ADR-190): profit as a whole-number share of the sales of
// the same row, both as the server summed them (total_minor is the row's sales, profit_minor its profit). One helper, so the
// words, the meter, the best and lowest tags and the margin sort never work it out two ways.

/** How the rows of a level are put in order in the Profit view. */
export type MarginSort = 'profit' | 'margin';

export const MARGIN_SORTS: readonly MarginSort[] = ['profit', 'margin'];

/** The figures a margin is made of: the row's sales and its profit (absent when the server sent none). */
export interface MarginFigures { salesMinor: number | undefined; profitMinor: number | undefined }

/**
 * Profit divided by sales as a whole percent (28 for 28.4%), or null when it cannot be said: no sales (a Paid by row that
 * only took in credit payments) or no profit sent. Never a division by zero.
 */
export function marginPercent({ salesMinor, profitMinor }: MarginFigures): number | null {
  if (profitMinor === undefined || !salesMinor) return null;
  return Math.round((profitMinor * 100) / salesMinor);
}

/** The words beside the sale count: "28% of sales", or a plain hyphen when there were no sales. */
export function marginWords(figures: MarginFigures): string {
  const percent = marginPercent(figures);
  return percent === null ? '-' : `${percent}% of sales`;
}

/** The exact margin, for comparing rows: two rows that both round to 28% are still told apart. */
const ratio = ({ salesMinor, profitMinor }: MarginFigures): number | null =>
  profitMinor === undefined || !salesMinor ? null : profitMinor / salesMinor;

/**
 * The row with the best margin and the one with the lowest, by key, among the rows that have one. Nothing when fewer than two
 * rows have a margin or every margin is the same: a tag is only worth reading when the rows differ. On a tie the first row in
 * the list order takes the tag.
 */
export function marginTags<T>(rows: readonly T[], key: (row: T) => string, figures: (row: T) => MarginFigures): Map<string, 'best' | 'lowest'> {
  let best: { key: string; r: number } | null = null;
  let lowest: { key: string; r: number } | null = null;
  for (const row of rows) {
    const r = ratio(figures(row));
    if (r === null) continue;
    if (best === null || r > best.r) best = { key: key(row), r };
    if (lowest === null || r < lowest.r) lowest = { key: key(row), r };
  }
  const tags = new Map<string, 'best' | 'lowest'>();
  if (best && lowest && best.r !== lowest.r) {
    tags.set(best.key, 'best');
    tags.set(lowest.key, 'lowest');
  }
  return tags;
}

/** The words of a tag. */
export const TAG_WORDS: Record<'best' | 'lowest', string> = { best: 'best margin', lowest: 'lowest' };

/**
 * The rows in the order chosen: by profit, largest first, or by margin, best first, a row without one last; equal rows keep
 * the order the server sent them in.
 */
export function sortByMargin<T>(rows: readonly T[], sort: MarginSort, figures: (row: T) => MarginFigures): T[] {
  const value = (row: T): number | null => (sort === 'margin' ? ratio(figures(row)) : (figures(row).profitMinor ?? null));
  return rows
    .map((row, index) => ({ row, index, v: value(row) }))
    .sort((a, b) => {
      if (a.v === null || b.v === null) return a.v === null && b.v === null ? a.index - b.index : a.v === null ? 1 : -1;
      return b.v - a.v || a.index - b.index;
    })
    .map((x) => x.row);
}
