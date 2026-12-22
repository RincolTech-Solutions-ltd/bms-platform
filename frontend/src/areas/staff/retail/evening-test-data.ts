import type { EveningReport, EveningShopDay } from '../../../api/evening';

// A fabricated evening report for the tests (issue #1144): two shops, round amounts, invented names; the same day as the
// server's EveningSamples, so the page and the picture can be read side by side. No real business or figure.

const shop = (id: string, name: string, sales: number, cash: number, momo: number, credit: number, profit: number, yesterday: number, lastWeek: number): EveningShopDay => ({
  branch_id: id,
  name,
  sales_minor: sales,
  sale_count: Math.floor(sales / 25000),
  cash_minor: cash,
  mobile_money_minor: momo,
  credit_minor: credit,
  other_minor: sales - cash - momo - credit,
  profit_minor: profit,
  expenses_minor: 45000,
  expenses: [{ category: 'Transport', amount_minor: 30000 }, { category: 'Lunch', amount_minor: 15000 }],
  savings_minor: 100000,
  cash_expected_minor: cash - 45000,
  expected_to_bank_minor: cash - 145000,
  banked_minor: cash - 145000,
  yesterday: { date: '2026-12-14', sales_minor: yesterday, profit_minor: profit - 20000 },
  last_week: { date: '2026-12-08', sales_minor: lastWeek, profit_minor: profit + 50000 },
});

const town = shop('b0000000-0000-4000-8000-000000000001', 'Town Shop', 1250000, 700000, 400000, 150000, 310000, 1115000, 1300000);
const market = shop('b0000000-0000-4000-8000-000000000002', 'Market Shop', 480000, 300000, 180000, 0, 96000, 520000, 800000);

export const EVENING_SAMPLE: EveningReport = {
  business_date: '2026-12-15',
  business_name: 'Demo Hardware',
  currency: 'UGX',
  timezone: 'Africa/Kampala',
  total: {
    name: 'All shops',
    sales_minor: 1730000,
    sale_count: 69,
    cash_minor: 1000000,
    mobile_money_minor: 580000,
    credit_minor: 150000,
    other_minor: 0,
    profit_minor: 406000,
    expenses_minor: 90000,
    expenses: [{ category: 'Transport', amount_minor: 60000 }, { category: 'Lunch', amount_minor: 30000 }],
    savings_minor: 200000,
    cash_expected_minor: 910000,
    expected_to_bank_minor: 710000,
    banked_minor: 710000,
    yesterday: { date: '2026-12-14', sales_minor: 1635000, profit_minor: 366000 },
    last_week: { date: '2026-12-08', sales_minor: 2100000, profit_minor: 506000 },
  },
  shops: [town, market],
  top_items: [
    { name: 'Cement 50kg', unit: 'bag', quantity: '12', sales_minor: 420000 },
    { name: 'Iron sheet 28 gauge', unit: 'piece', quantity: '8', sales_minor: 320000 },
  ],
  running_out: [{ shop: 'Town Shop', name: 'Cable 2.5mm', unit: 'm', left: '40', days_left: 2 }],
  owing: [
    { name: 'Test Buyer 01', owed_minor: 600000, overdue_minor: 250000, oldest_days: 34 },
    { name: 'Test Buyer 02', owed_minor: 300000, overdue_minor: 0 },
  ],
  sellers: [
    { name: 'Test Seller A', sales_minor: 900000, sale_count: 31 },
    { name: 'Test Seller B', sales_minor: 830000, sale_count: 38 },
  ],
  cancels: [
    { kind: 'cancelled', sale_no: 'S000412', shop: 'Town Shop', at: '2026-12-15T11:05:00Z', by: 'Test Seller A', seller: 'Test Seller B', reason: 'Wrong item', value_minor: 25000 },
  ],
  ai_lines: ['By 21:30 sales at Market Shop were UGX 480,000, 40% less than by then last Tuesday (UGX 800,000).', 'At the usual pace, Cable 2.5mm at Town Shop will last about 2 days.'],
  sent_at: '2026-12-15T18:30:00Z',
};
