// The glossary (issue #547, D24): the words a person sees for the things of the shop, in one place. Every label is a word a
// shop attendant in Kampala uses (docs/specs/units-packs-and-costing.md section 5). Screens, menus, tours and help take their
// words from here instead of typing their own. Routes, permission names and API fields keep their old names: only words a
// person sees change. glossary.test.ts fails when a banned or retired word shows in the copy.

export const WORDS = {
  /** Every shop the business has, as a page or a total covers them (issue #1401); a lender says branches. */
  allShops: 'All shops',
  allBranches: 'All branches',
  /** Getting new goods in from a supplier and paying for them; was "Restock". */
  buyStock: 'Buy stock',
  /** One record of buying stock, with its number (P-900001); was "a restock". */
  purchase: 'purchase',
  purchases: 'purchases',
  pastPurchases: 'Past purchases',
  /** Counting what is on the shelf and fixing the list to match; was "Stock-take". */
  countStock: 'Count stock',
  /** One count of a branch; was "a stock-take". */
  stockCount: 'stock count',
  stockCounts: 'stock counts',
  /** Counted less expected, or billed less received; was "Variance". */
  difference: 'Difference',
  /** Stock that went missing or was spoilt; was "Shrinkage". */
  lostOrDamaged: 'Lost or damaged stock',
  /** People who buy now and pay later; was "Credit buyers". */
  customersWhoOwe: 'Customers who owe',
  customerWhoOwes: 'customer who owes',
  /**
   * The unit an item is kept, counted and sold in; was "Unit", then "Counted in" and "Smallest unit you sell". Issue #709
   * (D93, ADR-110): one name everywhere, with its HelpTip.
   */
  singleUnit: 'Single unit',
  /** Issue #709: what holds several single units, such as a box; a pack of an item. */
  package: 'Package',
  /** The packs an item also comes in, each a number of the smallest unit; was "Pack sizes". */
  packs: 'Cartons and boxes',
  moveStock: 'Move stock',
  suppliers: 'Suppliers',
  buyingPrice: 'Buying price',
  sellingPrice: 'Selling price',
  itemCode: 'Item code',
  /** How a purchase was paid, on Buy stock (issue #557, D15). */
  paidHow: 'Paid how',
  /** Bought now and owed to the supplier; was "Credit (pay the supplier later)". */
  onCredit: 'On credit',
  /** The balance of every supplier the shop owes, under the Money tab; was "What you owe suppliers". */
  whatIOweSuppliers: 'What I owe suppliers',
  payASupplier: 'Pay a supplier',
  supplierStatement: 'Supplier statement',
  /**
   * Issue #1397: the two totals of the stock on the shelf, in the owner's own words. "You paid" is the quantity in stock at its
   * average buying price; "You can sell it for" is the same quantity at the selling price. They were "at cost" and "at price".
   * Only on Stock and Business evaluation, which count nothing below zero, so the two always agree; the other reports say "At
   * buying price" and "At selling price".
   */
  youPaid: 'You paid',
  youCanSellItFor: 'You can sell it for',
  sellsFor: 'Sells for',
} as const;

/** "piece" to "pieces", "box" to "boxes": the plural of a unit's name, for the questions below. */
export function plural(unit: string): string {
  if (/(s|x|z|ch|sh)$/i.test(unit)) return `${unit}es`;
  if (/[^aeiou]y$/i.test(unit)) return `${unit.slice(0, -1)}ies`;
  return `${unit}s`;
}

/** D23 (#554): what a line bought in a pack asks on Buy stock and Goods received: "How many pieces in each carton?". */
export function howManyInEach(unit: string, pack: string): string {
  return `How many ${plural(unit)} in each ${pack}?`;
}

/** D23 (#554): the tick that makes this delivery's size the pack's usual one: "Use 30 from now on". */
export function useFromNowOn(size: string): string {
  return `Use ${size} from now on`;
}

/** Words that never show to a person, in any case: the test fails on each. */
export const BANNED_WORDS = ['SKU', 'variance', 'shrinkage', 'UOM', 'restock'] as const;

/** Old labels the glossary replaced, with the word that took their place. They never show to a person either. */
export const RETIRED_WORDS: Record<string, string> = {
  'stock-take': WORDS.countStock,
  stocktake: WORDS.countStock,
  'credit buyer': WORDS.customersWhoOwe,
  'pack size': WORDS.packs,
  // Issue #680: the two prices of an item are always the buying price and the selling price.
  'average cost': `Average ${WORDS.buyingPrice.toLowerCase()}`,
  'cost price': WORDS.buyingPrice,
  'unit cost': WORDS.buyingPrice,
  // Issue #1397: what the whole stock is worth is said as what was paid and what it sells for.
  'stock at cost': WORDS.youPaid,
  'stock at price': WORDS.youCanSellItFor,
  // Issue #709 (D93, ADR-110): the item's own unit is the single unit, and a unit's usual pack is said in plain words.
  'smallest unit': WORDS.singleUnit,
  'smallest you sell': WORDS.singleUnit,
  'counted in': WORDS.singleUnit,
  'usual pack': 'Usually holds',
};

/** The banned and retired words a piece of copy contains, lower case; empty when it is clean. */
export function offendingWords(text: string): string[] {
  const lower = text.toLowerCase();
  return [
    ...BANNED_WORDS.map((w) => w.toLowerCase()).filter((w) => (w.length <= 3 ? new RegExp(`\\b${w}s?\\b`).test(lower) : lower.includes(w))),
    ...Object.keys(RETIRED_WORDS).filter((w) => lower.includes(w)),
  ];
}
