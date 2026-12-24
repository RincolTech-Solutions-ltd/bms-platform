import { createRoot } from 'react-dom/client';
import type { Product } from '../src/api/retail';
import { SaleBar } from '../src/areas/staff/retail/sale';
import { SaleLineCard } from '../src/areas/staff/retail/sale-line';
import type { DraftLine } from '../src/areas/staff/retail/sale-state';
import { BusyButton } from '../src/app/ui/BusyButton';
import '../src/app/theme.css';
import '../src/app/ui/index.css';

// The page sale-money.layout.test.ts lays out in a real browser (issue #1021 point 5): one sale line with a nine-figure
// grouped selling price (#520, ADR-141), and the sale bar's own grouped total, on a phone. Nothing is fetched; the item
// and the figure are invented.

const product: Product = { id: 'p1', code: 'P001', description: 'Test Generator 15kVA', unit: 'piece', sell_minor: 123456700, active: true, qty: '4.000' };
const line: DraftLine = { product, qty: '1', price: '123456700' };

// The nesting below matches shell.tsx and SaleForm exactly (app-shell > app-content > main > form, the sale bar inside the
// form with the line cards, never a sibling of app-content): a sale bar one level higher than production, as a direct
// flex-item sibling of app-content under app-shell rather than nested inside it, changed how its negative margin
// (`.action-bar`, "escaping" app-shell's own padding) resolved and overflowed the phone by exactly 16px either side
// (round 7's own first head of this file, caught by this test itself failing in CI).
createRoot(document.getElementById('root') as HTMLElement).render(
  <div className="app-shell">
    <div className="app-content">
      <main>
        <form className="sale-form">
          <section aria-label="Sale">
            <SaleLineCard line={line} index={0} unitsOn={false} onQty={() => undefined} onPrice={() => undefined} onUnit={() => undefined} onRemove={() => undefined} />
          </section>
          <SaleBar>
            <BusyButton type="submit" className="rt-primary sale-bar-action" busy={false} notReady={false}>
              <span>Record sale</span> <span className="sale-bar-amount">UGX 123,456,700</span>
            </BusyButton>
          </SaleBar>
        </form>
      </main>
    </div>
  </div>,
);
