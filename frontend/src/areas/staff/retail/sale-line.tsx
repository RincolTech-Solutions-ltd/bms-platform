import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { ResolvedLine } from '../../../api/retail';
import { WORDS } from '../../../app/glossary';
import { Hint } from '../../../app/ui/Hint';
import { MoneyAmountInput } from '../../../app/ui/MoneyInput';
import { Segmented } from '../../../app/ui/Segmented';
import { Stepper } from '../../../app/ui/Stepper';
import { useLateWords, useTypedBox } from '../../../app/ui/late-words';
import { Amounts, BigAmount } from '../../../components/Amounts';
import { icons } from '../../../components/icons';
import { useOptionalStaff } from '../context';
import { ReasonField, useChangeReasons } from './change-reasons';
import { canSeeProfit } from './permissions';
import { PRICE_FLOOR_MESSAGE } from './price-floor-state';
import { MIN_REASON, PRICE_WORDS, followedNote, hasNoPrice, isOverride, normalPriceNote, reasonOk, sourceNote, type PriceState } from './price-state';
import { aboutPrice, defaultPrice, lineFigures, lineHint, type DraftLine } from './sale-state';
import { LineHead } from './entry-lines';
import { money } from './ui';
import { chosenPack, quantityIn, sellingPacks, unitWord, unitWords } from './units-state';

// One item of a sale or a quotation being made (issue #1502): its name, what is left, the unit it is sold in with each unit's price,
// then the quantity and the amount on one line. A tap on the amount opens the price: to change it, or to see where it comes from.

/**
 * The unit choice is drawn only while the tenant has the units capability (`unitsOn`) and the item has active pack sizes; otherwise
 * the item is counted in its own unit.
 */
export function SaleLineCard({ line, index, unitsOn, unitPrice, price, offlinePrice, unpriced = false, resetWords = 'Use the list price', fresh, slide = false, warnStock = false, notes, floorBelow = false, floorWords, priceAsked = false, onFlashed, onQty, onPrice, onUnit, onReason, onReset, onRemove }: {
  /** Issue #1216 review: the server prices this line from a list when it is saved and no check was possible: no figure is shown. */
  unpriced?: boolean;
  /** The words of the button that takes a typed price off: a line of an order at the quantity ordered goes back to the price agreed (issue #1654). */
  resetWords?: string;
  /** Issue #815, Sell: what is left of the item, or Out of stock or Only N left, from the stock read when it was picked. */
  warnStock?: boolean;
  /** Set on the line just added or topped up, a new number each time: it flashes once (Hillary, 23 Oct 2026). */
  fresh?: number;
  /** Set while the line just went on the sale as a new line: it slides in (#508). */
  slide?: boolean;
  /** Called when the flash has run, so it never stays on or moves to another line. */
  onFlashed?: () => void;
  line: DraftLine;
  index: number;
  unitsOn: boolean;
  /** Issue #1502: the price of a unit not chosen, as this sale would take it, or why there is none (useUnitPrices). */
  unitPrice?: (unitId: string) => number | PriceState;
  /**
   * Present while price lists are on: how the line was priced, and what the seller may do about it. `state` is set while the price the
   * sale takes is not known: its words stand in the place of every figure, never the item's normal price (issue #1502).
   * `agreed`: the price is the one agreed on an order. `unseen`: a list prices the line and this person sees no price of it (issue #1654).
   */
  price?: { resolved?: ResolvedLine; listName?: string; canOverride: boolean; state?: 'checking' | 'refused' | 'failed'; agreed?: boolean; unseen?: boolean };
  /**
   * Present while selling offline (ADR-067 decision 11): the price is the one saved on this phone, and only a holder of
   * retail.price.override may type another, with a reason, as online.
   */
  offlinePrice?: { canType: boolean };
  /** Issue #353: the entry warnings of this line, shown under its quantity and price. */
  notes?: ReactNode;
  /** Issue #1022: the live check says this line is below the minimum profit floor; never carries the cost. */
  floorBelow?: boolean;
  /** Issue #1502: the entry check asks about the price, so it is open to be looked at. */
  priceAsked?: boolean;
  /** Issue #1064: the words under that price, by the rule the server applied; the old words when absent. */
  floorWords?: string | null;
  onQty: (v: string) => void;
  onPrice: (v: string) => void;
  onUnit: (unitId: string) => void;
  onReason?: (v: string) => void;
  onReset?: () => void;
  onRemove: () => void;
}) {
  const i = index;
  const asked = useChangeReasons();
  const f = lineFigures(line);
  const noPrice = price ? hasNoPrice(price.resolved) : false;
  const unknown: PriceState | undefined = noPrice ? 'none' : price?.state;
  const me = useOptionalStaff()?.me;
  const early = lineHint(line, me !== undefined && canSeeProfit(me), price?.resolved);
  // A price not known yet is not judged against the cost.
  const hint = unknown && aboutPrice(early) ? null : early;
  const packs = unitsOn ? sellingPacks(line.product) : [];
  const pack = unitsOn ? chosenPack(line.product, line.unitId) : undefined;
  const override = price ? isOverride(line, price.resolved) : false;
  const changedOffline = offlinePrice !== undefined && f !== null && f.priceMinor !== defaultPrice(line.product, line.unitId);
  const readOnly = price ? !price.canOverride : offlinePrice ? !offlinePrice.canType : false;
  const needsReason = (override || (price?.unseen === true && line.typed === true) || (changedOffline && offlinePrice?.canType === true)) && onReason !== undefined;
  // The price opens on a tap, and stays open while something in it stops the sale.
  const [chosen, setChosen] = useState(false);
  // What is wrong with the box being typed in is said once it is left (issue #1783): until then the figure is left blank.
  const typed = useTypedBox();
  const [inQty, inPrice] = [new RegExp(`^qty-${i}$`), new RegExp(`^price-${i}$`)];
  const noQty = lineFigures({ ...line, price: '1' }) === null;
  const priceWrong = lineFigures({ ...line, qty: '1' }) === null;
  const priceBad = useLateWords(typed, priceWrong ? 'price' : null, inPrice) !== null;
  // The one thing that is wrong, and both only when both are (issue #1795).
  // Type what is missing, check what was typed and cannot be used.
  const verb = (noQty && line.qty.trim() !== '') || (priceWrong && line.price.trim() !== '') ? 'Check' : 'Type';
  const check = useLateWords(typed, f !== null ? null : `${verb} the ${noQty && priceWrong ? 'quantity and price' : noQty ? 'quantity' : 'selling price'}`, noQty ? (priceWrong ? new RegExp(`^(qty|price)-${i}$`) : inQty) : inPrice);
  const wrong = useLateWords(typed, hint, aboutPrice(hint) ? inPrice : inQty);
  const floor = useLateWords(typed, floorBelow ? floorWords ?? PRICE_FLOOR_MESSAGE : null, inPrice);
  const forced = !unpriced && (floor !== null || priceAsked || priceBad || aboutPrice(wrong)
    || (needsReason && asked && !reasonOk(line.reason)) || (changedOffline && offlinePrice?.canType === false));
  const open = chosen || forced;
  const more = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (chosen) more.current?.scrollIntoView?.({ block: 'nearest' });
  }, [chosen]);
  const unit = pack?.unit ?? line.product.unit ?? '';
  // The unit on the sale shows the price on the sale, a changed one included, so the choice and the amount never differ.
  const noteOf = (unitId: string): string => {
    if (unpriced || (price?.unseen && unitId !== (pack?.unit_id ?? ''))) return '';
    const minor = unitId === (pack?.unit_id ?? '') ? unknown ?? f?.priceMinor : unitPrice ? unitPrice(unitId) : defaultPrice(line.product, unitId || undefined);
    // The line whose own price or quantity is not readable says so under it (Type the selling price).
    return typeof minor === 'number' ? money(minor) : PRICE_WORDS[minor ?? 'checking'];
  };
  const normal = price && normalPriceNote(price.resolved, price.listName, unitWord(unit), override);
  const followed = price && !unpriced && !unknown ? followedNote(price.resolved, price.listName, override) : null;
  return (
    <div className={`rt-card line-card${slide ? ' line-new' : ''}`} {...typed.on}>
      {fresh !== undefined && <span key={fresh} className="line-added" aria-hidden="true" onAnimationEnd={onFlashed} />}
      <LineHead product={line.product} warnStock={warnStock} leftTestId={`line-left-${i}`} onRemove={onRemove} />
      {packs.length > 0 && (
        <div id={`unit-${i}`} tabIndex={-1}>
          <Segmented
            label={`Sell by, ${line.product.description ?? ''}`}
            tour="sale-unit"
            equal
            value={pack?.unit_id ?? ''}
            onChange={onUnit}
            options={[
              { value: '', label: `By the ${unitWord(line.product.unit)}`, note: unpriced ? undefined : noteOf('') },
              ...packs.map((k) => ({ value: k.unit_id ?? '', label: `By the ${unitWord(k.unit)} (${quantityIn(k.factor ?? '', line.product.unit ?? '')})`, note: unpriced ? undefined : noteOf(k.unit_id ?? '') })),
            ]}
          />
        </div>
      )}
      <div className="line-figures">
        <Stepper plain id={`qty-${i}`} label={`Quantity (${unitWords(unit)})`} name={line.product.description} value={line.qty} onChange={onQty} min={1} inputMode="decimal" invalid={(check !== null && noQty) || (wrong !== null && !aboutPrice(wrong))} needed={noQty || (hint !== null && !aboutPrice(hint))} />
        {unpriced ? <span data-testid={`line-total-${i}`}>Priced from the customer's list when saved</span> : (
          <button type="button" className="line-price" aria-expanded={open} aria-controls={`price-more-${i}`} data-tour={price ? 'sale-price-source' : undefined} onClick={() => setChosen(!open)}>
            <span className="line-amount" data-testid={`line-total-${i}`}>
              {f && unknown ? PRICE_WORDS[unknown] : f ? <><span className="visually-hidden">Line total </span><BigAmount>{money(f.totalMinor)}</BigAmount></> : check ? <span className="rt-flag">{check}</span> : '\u00a0'}
            </span>{' '}
            <span className="line-edit">
              <Amounts>{f === null || unknown ? '' : `${f.qtyMilli === 1000 ? (unit ? quantityIn('1', unit) : '1 item') : `${money(f.priceMinor)} each`}, `}</Amounts>
              {readOnly ? 'see price' : 'edit price'}
            </span>
          </button>
        )}
      </div>
      {normal && <p className="line-note" data-testid={`normal-price-${i}`}>{icons.info}<span>{normal}</span></p>}
      {followed && <p className="line-note" data-testid={`price-from-${i}`}><span><Amounts>{followed}</Amounts></span></p>}
      {noPrice && <p role="alert" className="rt-flag">This item has no price in the list.</p>}
      {override && !open && <p className="line-note"><span><Amounts>{`Changed from ${money(price?.resolved?.unit_price_minor ?? 0)}.`}</Amounts></span></p>}
      {!unpriced && (
        <div ref={more} id={`price-more-${i}`} className="line-more" hidden={!open} onFocus={() => setChosen(true)}>
          <label htmlFor={`price-${i}`}>{pack ? `${WORDS.sellingPrice} per ${unitWord(pack.unit)}` : WORDS.sellingPrice}</label>
          <MoneyAmountInput id={`price-${i}`} value={unknown && !line.typed ? '' : line.price} onChange={onPrice} aria-invalid={priceBad || floor !== null || aboutPrice(wrong)} data-needed={priceWrong || floorBelow || aboutPrice(hint) || undefined} readOnly={readOnly || noPrice} />
          {floor && <p role="alert" className="rt-flag" data-testid={`price-floor-${i}`}>{floor}</p>}
          {price?.resolved && (
            <p className="hint" data-testid={`price-source-${i}`}>
              {sourceNote(price.resolved, price.listName)}
              <Amounts>{override && `. Changed from ${money(price.resolved.unit_price_minor ?? 0)}.`}</Amounts>
            </p>
          )}
          {price && !price.canOverride && <Hint full>{price.agreed ? 'This is the price agreed on the order, and you may not change it.' : 'The price comes from the price list, and you may not change it.'}</Hint>}
          {offlinePrice && !offlinePrice.canType && <Hint full>The sale is kept on this phone, so the price saved here is used. You do not have permission to change it.</Hint>}
          {changedOffline && !offlinePrice?.canType && onReset && <p><button type="button" className="btn-sm" onClick={onReset}>Use the price saved on this phone</button></p>}
          {needsReason && onReason && (
            <ReasonField id={`reason-${i}`} label={`Why is the price changed? (at least ${MIN_REASON} characters)`} value={line.reason ?? ''} onChange={onReason} asked={asked} invalid={!reasonOk(line.reason)} />
          )}
          {line.typed && onReset && <p><button type="button" className="btn-sm" onClick={onReset}>{resetWords}</button></p>}
        </div>
      )}
      {notes}
      {/* The floor's words under the price say it already. */}
      {wrong && !(floor && aboutPrice(wrong)) && <p role="alert" className="rt-flag">{wrong}</p>}
    </div>
  );
}
