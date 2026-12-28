import { RETAIL_CURRENCY, RetailError, type Pack, type Product, type SaleLine, type Unit } from '../../../api/retail';
import { plural } from '../../../app/glossary';
import { formatMinor } from '../../../components/money';
import standardUnits from '../../../words/standard-units.json';
import unitWordList from '../../../words/unit-words.json';
import { milliOf, parseCount, qtyString, showQty } from './maths';

// Units of measure (ADR-033, issue #194): the pure conversions the sale and restock forms show before
// they send. Stock is held in the item's base unit; a pack has a factor, the number of base units in
// one pack ("12.000"). Quantities and factors are integer thousandths and money is integer minor units,
// so nothing is floating point; the rules are the server's (Quantities.java): a quantity that does not
// convert exactly to thousandths is refused, money rounds half up once.

/** The largest quantity the server holds, in thousandths: numeric(14,3). */
const MAX_MILLI = 99_999_999_999_999n;

/** "12.000" as 12000n thousandths; null when it is not a decimal with at most three places. */
export function factorMilli(factor: string | undefined): bigint | null {
  const m = /^(\d+)(?:\.(\d{1,3}))?$/.exec((factor ?? '').trim());
  return m ? BigInt(`${m[1]}${(m[2] ?? '').padEnd(3, '0')}`) : null;
}

/** The packs a sale or restock may use: the active ones. Empty while the units capability is off (the server sends none). */
export function activePacks(product: Pick<Product, 'packs'>): Pack[] {
  return (product.packs ?? []).filter((k) => k.active && k.unit_id);
}

/** Issue #624: the packs a sale, a scan at the till, a quotation or an order may use: active and not for buying only. */
export function sellingPacks(product: Product): Pack[] {
  return activePacks(product).filter((k) => k.purpose !== 'buy');
}

/** Issue #624: the packs Buy stock, a purchase order or goods received may use: active and not for selling only. */
export function buyingPacks(product: Product): Pack[] {
  return activePacks(product).filter((k) => k.purpose !== 'sell');
}

/**
 * Issue #624 (ADR-099): the price of one pack for a walk-in sale, as the server takes it: the pack's own price, else the piece
 * price times the size, rounded half up once. A price list still wins over it.
 */
export function packWalkInPrice(pieceMinor: number, pack: Pack): number {
  return pack.sell_minor ?? packPriceMinor(pieceMinor, pack.factor);
}

/** Issue #624 review: why "Use 30 from now on" is not offered on a pack with its own price to someone who may not change prices. */
export const OWN_PRICE_KEEPS_SIZE = 'This pack has its own price. Ask someone who may change prices.';

/** Issue #624 review: whether this person may make a delivery's size the pack's usual one (ADR-082, ADR-099). */
export function mayKeepSize(pack: Pack | undefined, mayManageItems: boolean, mayChangePrices: boolean): boolean {
  return mayManageItems && (!hasOwnPrice(pack) || mayChangePrices);
}

/**
 * Issue #624 review: whether the pack has its own selling price. `has_own_price` comes to every caller, the amount only to one
 * who may see prices, so a caller who cannot see prices is never offered a change that will not happen.
 */
export function hasOwnPrice(pack: Pack | undefined): boolean {
  return pack?.has_own_price ?? pack?.sell_minor !== undefined;
}

/** The chosen pack of a line, or undefined for the base unit (no unit chosen, or one that is no longer a pack). */
export function chosenPack(product: Pick<Product, 'packs'>, unitId: string | undefined): Pack | undefined {
  return unitId ? activePacks(product).find((k) => k.unit_id === unitId) : undefined;
}

/**
 * D23 (#554): the size typed for a buying pack in this delivery ("30"), as the factor the maths take; null when it is not a
 * number of at least 1 with at most three decimals. The server keeps it on the line only.
 */
export function deliveredFactor(size: string): string | null {
  const text = size.trim();
  const f = factorMilli(text);
  return f !== null && f >= 1000n ? text : null;
}

/** Whether two sizes are the same number: "30" and "30.000". */
export function sameFactor(a: string | undefined, b: string | undefined): boolean {
  const x = factorMilli(a);
  return x !== null && x === factorMilli(b);
}

/** The price of one pack from the price of one base unit: base x factor, rounded half up once. */
export function packPriceMinor(baseMinor: number, factor: string | undefined): number {
  const f = factorMilli(factor);
  if (f === null) return baseMinor;
  return Number((BigInt(baseMinor) * f + 500n) / 1000n);
}

/**
 * Issue #1621 (ADR-246): what one pack with no price of its own in a list costs there, from the list's price of the piece: that price times
 * the size, by the server's rule (SalesPricing.decide). Null when the pack costs less at its own retail price, which is then the one taken.
 * A retail price of 0 means that nobody has set one yet, so it holds nothing down.
 */
export function packPriceFromPiece(pieceMinor: number, factor: string | undefined, packRetailMinor: number): number | null {
  const minor = packPriceMinor(pieceMinor, factor);
  return packRetailMinor > 0 && minor > packRetailMinor ? null : minor;
}

/** "100 x UGX 4,400": how a price that follows from the single unit is worked out. */
export const timesWords = (holds: string | undefined, eachMinor: number): string => `${Number(showQty(holds ?? '1')).toLocaleString('en-GB', { maximumFractionDigits: 3 })} x ${formatMinor(eachMinor, RETAIL_CURRENCY)}`;

/** The cost of one base unit from the cost of one pack: pack / factor, rounded half up. */
export function baseCostMinor(packMinor: number, factor: string | undefined): number {
  const f = factorMilli(factor);
  if (f === null || f === 0n) return packMinor;
  return Number((BigInt(packMinor) * 2000n + f) / (2n * f));
}

/** A quantity of packs in base units, as thousandths; null when it is not exact in thousandths or too large. */
export function baseQtyMilli(qtyMilli: number, factor: string | undefined): number | null {
  const f = factorMilli(factor);
  if (f === null) return null;
  const product = BigInt(qtyMilli) * f;
  if (product % 1000n !== 0n) return null;
  const base = product / 1000n;
  return base > MAX_MILLI ? null : Number(base);
}

/** The cost of the base quantity, rounded half up once: the line cost a pack line is judged against. */
export function lineCostMinor(baseMilli: number, costMinor: number): number {
  return Number((BigInt(baseMilli) * BigInt(costMinor) + 500n) / 1000n);
}

/** A sale line's quantity as it was entered: "2 cartons" for a pack line, the base quantity otherwise. */
export function enteredQty(line: SaleLine): string {
  return line.sale_unit ? qtyWords(line.sale_qty ?? '0', line.sale_unit) : showQty(line.qty ?? '0');
}

/** A sale line's price in the unit it was entered in: per pack for a pack line, per base unit otherwise. */
export function enteredPriceMinor(line: SaleLine): number {
  return line.sale_unit ? (line.sale_unit_price_minor ?? 0) : (line.unit_price_minor ?? 0);
}

/** Issue #650: an item's standard pack, the one its stock is shown in: a unit and how many base units one holds ("24.000"). */
export type PackSize = { unit?: string; factor?: string; levels?: { unit?: string; factor?: string }[] };

/**
 * Issue #650 (ADR-103): the pack an item's stock is shown and counted in, the one the server marks `standard` by its one rule
 * (a selling pack whose unit's usual pack is of the item's base unit and for selling or both, issue #660; else the biggest
 * selling pack, else the biggest; a tie to the unit id), as it sends `standard_pack` on a stock row. None while packs are off.
 */
export function standardPack(product: Product): Pack | undefined {
  return activePacks(product).find((k) => k.standard === true && (factorMilli(k.factor) ?? 0n) > 1000n);
}

/** Issue #650: whether two packs are the same unit and size, so a count typed in one is never read in another. */
export function samePack(a: PackSize | undefined, b: PackSize | undefined): boolean {
  // Issue #699: the levels a count was typed in must be the same sizes too.
  const sizes = (p: PackSize | undefined) => (ladderLevels(p) ?? []).map((l) => `${l.unit}:${l.size}`).join(',');
  return a?.unit === b?.unit && sameFactor(a?.factor, b?.factor) && sizes(a) === sizes(b);
}

/**
 * Issue #680: the full words of the short codes shops give their units, singular and plural. Issue #698 (ADR-109): built from
 * the one list, src/words/unit-words.json, which the server reads too; add a code there.
 */
const UNIT_WORDS: Record<string, [string, string]> = Object.fromEntries(
  unitWordList.units.flatMap((u) => u.codes.map((code) => [code, [u.word, u.plural]] as const)),
);

// JUSTIFICATION-A3: one helper the six add-a-unit forms share, so each needs a one-line change (issue #698).
/** Issue #698: every spelling the one list gives a unit, its word first ("piece", "pieces", "pc", "pcs", "pce"). */
export function spellingsOf(word: string): string[] {
  const u = unitWordList.units.find((x) => x.word === word);
  return u ? [u.word, u.plural, ...u.codes, ...u.also] : [word];
}

/** A unit name as the word of the one list when it is one of its spellings ("PCS" is "piece"), else lower case and trimmed. */
export function listedWord(name: string): string {
  const n = name.trim().toLowerCase();
  return unitWordList.units.find((u) => spellingsOf(u.word).includes(n))?.word ?? n;
}

/**
 * Issue #709 (ADR-110): one of the standard packages of the shared list (src/words/standard-units.json, which the server
 * reads too), under any spelling: Roll is one, though it is no package word, so the Units page shows it under Packages.
 */
export function isStandardPackage(name: string | undefined): boolean {
  const word = listedWord(name ?? '');
  return standardUnits.packages.some((p) => listedWord(p) === word || `${listedWord(p)}s` === word);
}

/** A unit the shop added, or one it already had under another spelling or case (`reused`, from 409 unit_exists). */
export type AddedUnit = Unit & { reused?: boolean };

/**
 * Issue #698 (ADR-109): the add of a unit, answering the unit the shop already has when the server says it exists ("pcs" when
 * Piece exists), so the form chooses it instead of showing an error. Any other failure is passed on.
 */
export function orExistingUnit(added: Promise<Unit>): Promise<AddedUnit> {
  return added.catch((error: unknown) => {
    const p = error instanceof RetailError ? (error.problem ?? {}) : {};
    // Only a refusal that names the unit can choose it; one added a moment ago elsewhere stays an error (review of #715).
    if (!(error instanceof RetailError) || error.code !== 'unit_exists' || !p['existing_id']) throw error;
    // A switched-off unit cannot be chosen for an item, so it is said, not chosen (review of #715).
    if (p['existing_active'] === false) {
      throw new RetailError(`You already have ${String(p['existing_name'] ?? '')}, switched off. Switch it on in Units.`, 409, 'unit_exists', p);
    }
    return { id: String(p['existing_id'] ?? ''), name: String(p['existing_name'] ?? ''), active: p['existing_active'] !== false, reused: true };
  });
}

/** The plain message after adding a unit: "Added the unit Tray." or "You already have Piece. It is chosen." */
export function unitAddedText(unit: AddedUnit): string {
  return unit.reused ? `You already have ${unit.name ?? ''}. It is chosen.` : `Added the unit ${unit.name ?? ''}.`;
}

/**
 * Issue #680: a quantity with its unit in full words, as a person says it: "1 piece", "8 pieces", "1 Carton", "3 Cartons". A
 * known short code reads as its word ("8 pc" is "8 pieces"); any other name takes a plural unless the count is exactly one.
 */
export function quantityIn(qty: string, unit: string): string {
  const shown = showQty(qty);
  const one = shown.replace(/^-/, '') === '1';
  const words = UNIT_WORDS[unit.trim().toLowerCase()];
  if (words) return `${shown} ${words[one ? 0 : 1]}`;
  return `${shown} ${one ? unit : pluralUnit(unit)}`;
}

/**
 * The plural of a unit the one list does not know (review of #1208): a name already plural ("kgs", "pairs", "kilos") or a
 * short code with no vowel ("g", "l", "kgx") or a code ending in a digit ("u-dc-1") stays as it is, as the shop typed it; any
 * other word takes its plural.
 */
function pluralUnit(unit: string): string {
  const u = unit.trim();
  if (/[^s]s$/i.test(u) || !/[aeiouy]/i.test(u) || /\d$/.test(u)) return unit;
  return plural(unit);
}

/** The unit alone in full words, for a label with no number ("Quantity (pieces)", "Stock is counted in pieces"); issue #680. */
export function unitWords(unit: string | undefined): string {
  const words = UNIT_WORDS[(unit ?? '').trim().toLowerCase()];
  if (words) return words[1];
  return unit?.trim() ? pluralUnit(unit) : '';
}

/** One of the unit in full words, for a choice or "per" ("piece", "Selling price per carton"); a short code reads as its word. */
export function unitWord(unit: string | undefined): string {
  const words = UNIT_WORDS[(unit ?? '').trim().toLowerCase()];
  return words ? words[0] : (unit ?? '');
}

/**
 * A count and its unit as a sentence says it, lower case: "1 piece", "3 pieces", "2 cartons" (issue #1201: never "2 piece"). With
 * no unit, the count alone. Every screen that shows a quantity with its unit goes through this, as My stock does.
 */
export function qtyWords(qty: string, unit: string | undefined | null): string {
  return unit?.trim() ? quantityIn(qty, unit).toLowerCase() : showQty(qty);
}

/** A count in the words of a sentence: lower case, "2 cartons", "5 pieces" (one casing everywhere, review of #710). */
function counted(milli: bigint, unit: string): string {
  return quantityIn(qtyString(Number(milli)), unit).toLowerCase();
}

/**
 * Issue #650 (units spec section 3, "Stock is shown both ways"): a stock quantity in the item's standard pack and its base unit,
 * and the total in the base unit when that says more: "5 Cartons and 7 Pieces" with "127 Pieces". Less than one pack reads in the
 * base unit only ("7 Pieces"); below zero says how far short ("1 Carton and 3 Pieces short" with "27 Pieces short"). An item with no
 * pack reads in its unit with a correct plural ("127 Pieces", "1 Piece", "8 pieces" for "pc"; issue #680).
 */
export function packsAndPiecesParts(qty: string, unit: string | undefined, pack: PackSize | undefined): { inPacks: string; total?: string } {
  const f = factorMilli(pack?.factor);
  if (!unit || !pack?.unit || f === null || f <= 1000n) return { inPacks: unit ? quantityIn(qty, unit).toLowerCase() : showQty(qty) };
  // Issue #699 (ADR-107): every whole level of the item's ladder, biggest first ("2 Cartons, 3 Boxes and 5 Pieces"); with no
  // levels sent, the standard pack alone as before.
  const levels = wholeLevelsOf(pack);
  if (levels.length === 0) levels.push({ unit: pack.unit, size: f });
  const milli = BigInt(milliOf(qty));
  const size = milli < 0n ? -milli : milli;
  let rest = size;
  const said: string[] = [];
  for (const l of levels) {
    const n = rest / l.size;
    rest -= n * l.size;
    if (n > 0n) said.push(counted(n * 1000n, l.unit));
  }
  const packed = said.length > 0;
  if (rest > 0n || !packed) said.push(counted(rest, unit));
  const parts = said.length > 1 ? `${said.slice(0, -1).join(', ')} and ${said[said.length - 1]}` : (said[0] ?? '');
  const inPacks = milli < 0n ? `${parts} short` : parts;
  return packed ? { inPacks, total: `${counted(size, unit)}${milli < 0n ? ' short' : ''}` } : { inPacks };
}

/** Issue #699: the whole levels of a pack's ladder holding more than one, biggest first, one per size. */
function wholeLevelsOf(pack: PackSize | undefined): { unit: string; size: bigint }[] {
  const levels: { unit: string; size: bigint }[] = [];
  for (const l of pack?.levels ?? []) {
    const size = factorMilli(l.factor);
    if (l.unit && size !== null && size > 1000n && size % 1000n === 0n && !levels.some((x) => x.size === size)) levels.push({ unit: l.unit, size });
  }
  return levels.sort((a, b) => (a.size > b.size ? -1 : 1));
}

/** Issue #699: the levels a count takes a box each for, when the item has two or more; else null (cartons and pieces). */
export function ladderLevels(pack: PackSize | undefined): { unit: string; size: bigint }[] | null {
  const levels = wholeLevelsOf(pack);
  return levels.length > 1 ? levels : null;
}

/** Issue #650: the same in one line, the one every screen says: "5 Cartons and 7 Pieces (127 Pieces)". */
export function packsAndPieces(qty: string, unit: string | undefined, pack: PackSize | undefined): string {
  const { inPacks, total } = packsAndPiecesParts(qty, unit, pack);
  return total ? `${inPacks} (${total})` : inPacks;
}

/**
 * Issue #1306: why a line asks for more than the branch holds. Nothing left (zero, or below zero) reads "Out of stock at this
 * branch.", never "Only 0 Piece"; otherwise the count in the words of a sentence with the right singular or plural ("Only 1
 * piece", "Only 12 pieces", "Only 1 item" with no unit), or in packs and pieces when a pack is given.
 */
export function stockLimitHint(qty: string, unit: string | undefined | null, pack?: PackSize): string {
  if (qty.trim().startsWith('-') || milliOf(qty) <= 0) return 'Out of stock at this branch.';
  if (pack) return `Only ${packsAndPieces(qty, unit ?? undefined, pack)} in stock at this branch.`;
  const count = unit?.trim() ? qtyWords(qty, unit) : `${showQty(qty)} ${showQty(qty) === '1' ? 'item' : 'items'}`;
  return `Only ${count} in stock at this branch.`;
}

/** Issue #650: why a count or a move typed in packs and pieces cannot be read, or null when it can. */
export function packsAndPiecesProblem(packs: string, pieces: string, unit: string, pack: string | string[]): string | null {
  // Issue #699: a count at every level is one whole number per level, joined by "|"; the words name the level that is wrong
  // (review of #710), lower case as in every sentence.
  const levels = Array.isArray(pack) ? pack : [pack];
  const bad = packs.split('|').findIndex((p) => p.trim() !== '' && !/^\d+$/.test(p.trim()));
  const words = (name: string) => unitWords(name).toLowerCase();
  if (bad >= 0) return `Type whole ${words(levels[bad] ?? levels[0] ?? '')}, and the rest in ${words(unit)}.`;
  if (pieces.trim() !== '' && parseCount(pieces) === null) return `Type ${words(unit)} as a number, with at most three decimals.`;
  return null;
}

/**
 * Issue #650: a count or a move typed as packs and pieces, in base unit thousandths: whole packs times the pack's size plus the
 * pieces. Pieces alone is the plain quantity. Null when nothing is typed, a part cannot be read, or the total is too large.
 */
export function packsAndPiecesMilli(packs: string, pieces: string, pack: PackSize | undefined): number | null {
  const levels = ladderLevels(pack);
  if (levels) {
    // Issue #699: one count per level, biggest first, joined by "|"; nothing typed at any level is the pieces alone.
    const parts = packs.split('|').map((x) => x.trim());
    if (parts.every((x) => x === '')) return pieces.trim() === '' ? null : parseCount(pieces);
    if (parts.some((x) => x !== '' && !/^\d+$/.test(x))) return null;
    const rest = pieces.trim() === '' ? 0 : parseCount(pieces);
    if (rest === null) return null;
    const sum = levels.reduce((t, l, i) => t + BigInt(parts[i] || '0') * l.size, BigInt(rest));
    return sum > MAX_MILLI || sum > BigInt(Number.MAX_SAFE_INTEGER) ? null : Number(sum);
  }
  const p = packs.trim();
  const f = factorMilli(pack?.factor);
  if (p === '' || f === null) return pieces.trim() === '' ? null : parseCount(pieces);
  if (!/^\d+$/.test(p)) return null;
  const rest = pieces.trim() === '' ? 0 : parseCount(pieces);
  if (rest === null) return null;
  const total = BigInt(p) * f + BigInt(rest);
  return total > MAX_MILLI || total > BigInt(Number.MAX_SAFE_INTEGER) ? null : Number(total);
}
