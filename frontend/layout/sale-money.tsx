import { createRoot } from 'react-dom/client';
import type { Product } from '../src/api/retail';
import { SaleBar, SaleLineCard } from '../src/areas/staff/retail/sale';
import type { DraftLine } from '../src/areas/staff/retail/sale-state';
import { BusyButton } from '../src/app/ui/BusyButton';
import '../src/app/theme.css';
import '../src/app/ui/index.css';

// The page sale-money.layout.test.ts lays out in a real browser (issue #1021 point 5): one sale line with a nine-figure
// grouped selling price (#520, ADR-141), and the sale bar's own grouped total, on a phone. Nothing is fetched; the item
// and the figure are invented.

const product: Product = { id: 'p1', code: 'P001', description: 'Test Generator 15kVA', unit: 'piece', sell_minor: 123456700, active: true, qty: '4.000' };
const line: DraftLine = { product, qty: '1', price: '123456700' };

createRoot(document.getElementById('root') as HTMLElement).render(
  <div className="app-shell">
    <div className="app-content">
      <main>
        <section aria-label="Sale">
          <SaleLineCard line={line} index={0} unitsOn={false} onQty={() => undefined} onPrice={() => undefined} onUnit={() => undefined} onRemove={() => undefined} />
        </section>
      </main>
    </div>
    <SaleBar>
      <BusyButton type="submit" className="rt-primary sale-bar-action" busy={false} notReady={false}>
        <span>Record sale</span> <span className="sale-bar-amount">UGX 123,456,700</span>
      </BusyButton>
    </SaleBar>
  </div>,
);
