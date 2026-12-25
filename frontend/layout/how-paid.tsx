import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { PAYMENT_METHODS, type PaymentMethod } from '../src/api/lending';
import { HowPaid, MONEY_WAYS, type PaidWay } from '../src/app/ui/HowPaid';
import { PAY_CHOICES, type PayChoice } from '../src/areas/staff/retail/orders-state';
import '../src/app/theme.css';
import '../src/app/ui/index.css';

// The page how-paid.layout.test.ts lays out in a real browser (issue #1507): the payment choice of a shop's sale, of lending and of a
// delivery, which has the most ways.

type Way = 'cash' | 'mobile_money' | 'bank' | 'credit';
const SALE: PaidWay<Way>[] = [...MONEY_WAYS, { value: 'credit', label: 'Credit (pay later)', short: 'Credit' }];

function Page() {
  const [sale, setSale] = useState<Way>('cash');
  const [loan, setLoan] = useState<PaymentMethod>('cash');
  const [order, setOrder] = useState<PayChoice>('part');
  return (
    <main className="stack" style={{ maxWidth: 720, margin: '0 auto', padding: 16 }}>
      <HowPaid id="shop" ways={SALE} value={sale} onChange={setSale} />
      <HowPaid id="lending" ways={PAYMENT_METHODS} value={loan} onChange={setLoan} />
      <HowPaid id="delivery" ways={PAY_CHOICES} value={order} onChange={setOrder} />
    </main>
  );
}

createRoot(document.getElementById('root') as HTMLElement).render(<Page />);
