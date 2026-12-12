import { createRoot } from 'react-dom/client';
import { ProfitBandsForm } from '../src/areas/staff/retail/profit-bands';
import '../src/app/theme.css';
import '../src/app/ui/index.css';

// The minimum profit bands editor on Retail settings (issue #1022) in a real browser: each row holds two
// MoneyInputs (cost from, minimum profit) and a Remove band button side by side in a cluster. Two bands already
// filled, so the overlap and gap messages stay quiet and every row's own controls can be measured. Nothing is
// fetched. Every amount is invented. Issue #1064: each band's derived "cost to" sits in the row too, and a named set
// (Cables) below the general bands carries its own rows and the categories it is attached to.

createRoot(document.getElementById('root') as HTMLElement).render(
  <main className="rt">
    <ProfitBandsForm
      bands={{
        bands: [{ from_cost_minor: 0, min_profit_minor: 500 }, { from_cost_minor: 5001, min_profit_minor: 2000 }],
        sets: [{
          id: '00000000-0000-4000-8000-00000000b501',
          name: 'Cables',
          bands: [{ from_cost_minor: 0, min_profit_minor: 300 }, { from_cost_minor: 5001, min_profit_minor: 500 }],
          category_ids: ['00000000-0000-4000-8000-0000000c0001'],
          price_list_ids: [],
        }],
        version: 1,
      }}
      categories={[
        { id: '00000000-0000-4000-8000-0000000c0001', name: 'Test Cables' },
        { id: '00000000-0000-4000-8000-0000000c0002', name: 'Test Lighting' },
      ]}
      priceLists={null}
      onSave={() => undefined}
    />
  </main>,
);
