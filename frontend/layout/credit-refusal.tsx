import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import type { Me } from '../src/api/client';
import { mockMe } from '../src/api/retail-mock';
import { StaffContext } from '../src/areas/staff/context';
import { CreditLimitRefusal } from '../src/areas/staff/retail/sale';
import '../src/app/theme.css';
import '../src/app/ui/index.css';

// The page credit-refusal.layout.test.ts lays out in a real browser (issue #1215): Sell's refusal of a credit sale above the
// customer's limit, for someone who may allow it, as the form shows it under the total. ?font= scales the root font size as a
// phone's large text setting does. Nothing is fetched; the name and the amount are invented.

const query = new URLSearchParams(window.location.search);
document.documentElement.style.fontSize = `${16 * Number(query.get('font') ?? '1')}px`;
const me = { ...mockMe('admin'), require_change_reasons: true, tours: { 'tours-off': { status: 'dismissed', version: 1 } } } as unknown as Me;

function Page() {
  const [reason, setReason] = useState('');
  return (
    <CreditLimitRefusal overBy={20000} customer="Test Sunrise Kiosk" confirm={false} reasonNeeded canOverride reason={reason} onReason={setReason}
      reasonsAsked busy={false} onSellAnyway={() => undefined} />
  );
}

createRoot(document.getElementById('root') as HTMLElement).render(
  <StaffContext.Provider value={{ me, branch: me.branches?.[0]?.id ?? '' }}>
    <div className="app-shell"><div className="app-content"><main>
      <form className="sale-form"><Page /></form>
    </main></div></div>
  </StaffContext.Provider>,
);
