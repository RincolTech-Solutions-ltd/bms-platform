import type { ReactNode } from 'react';
import type { Product } from '../../../api/retail';
import { icons } from '../../../components/icons';
import { stockWarning } from './sale-state';
import { StockWarning } from './ui';
import { packsAndPiecesParts, standardPack } from './units-state';

// The parts every form with a list of items shares with Sell (issue #1508): the small heading with how many are on it, and the top of a
// line, which is the item's name, what is left where the form works on one branch's stock, and the cross that takes it off. The look is
// .sale-form and .line-cards in src/app/ui/daily.css.

/** "270 metres left (3 rolls)", or null when the stock is not known here or a warning says it already. */
export function stockLeft(product: Product): string | null {
  if (product.qty === undefined || stockWarning(product) !== null) return null;
  const { inPacks, total } = packsAndPiecesParts(product.qty, product.unit, standardPack(product));
  return total ? `${total} left (${inPacks})` : `${inPacks} left`;
}

/** `on`: where the lines are ("on the sale"), for a screen reader. `pops` counts the adds, so the badge moves on each. */
export function LinesTitle({ title = 'Items', count, on, pops = 0, tour }: { title?: string; count: number; on: string; pops?: number; tour?: string }) {
  return (
    <h2 className="sale-label" data-tour={tour}>
      {title}{' '}
      {count > 0 && (
        <span key={pops} className={pops > 0 ? 'badge count-badge count-pop' : 'badge count-badge'}>
          {count}
          <span className="visually-hidden"> {on}</span>
        </span>
      )}
    </h2>
  );
}

export function LineHead({ product, nameId, warnStock = false, leftTestId, onRemove, children }: {
  product: Product;
  nameId?: string;
  /** The form takes from (or adds to) the stock of one branch, and the item was read with it. */
  warnStock?: boolean;
  leftTestId?: string;
  onRemove: () => void;
  children?: ReactNode;
}) {
  const left = warnStock ? stockLeft(product) : null;
  return (
    <div className="line-head">
      <div>
        <strong id={nameId}>{product.description}</strong>
        {warnStock && <> <StockWarning product={product} /></>}
        {left && <> <span className="line-left" data-testid={leftTestId}>{left}</span></>}
        {children}
      </div>
      <button type="button" className="btn-ghost line-remove" onClick={onRemove} aria-label={`Remove ${product.description}`}>
        {icons.close}
      </button>
    </div>
  );
}
