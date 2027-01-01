// Throwaway: the reports over invented records, for the pictures of #1861. Never merged.
import { retail } from '../src/api/retail';
import { mockMe } from '../src/api/retail-mock';

const held = mockMe('admin').branches ?? [];
if (held.length < 3) held.push({ ...(held[1] as (typeof held)[number]), id: '33333333-3333-4333-8333-333333333333', code: 'BR3', name: 'Test Shop Three' });
const branches = held.map((b) => b as { id: string; name: string });
let seed = 7;
const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
const ITEMS = [['Test Cables', 'Test Cable 2.5 mm'], ['Test Cables', 'Test Cable 4 mm, one roll of 90 metres, red'], ['Test Lamps', 'Test Lamp 9 W'], ['Test Lamps', 'Test Flood Lamp 50 W'], ['Test Switches', 'Test Switch, one gang'], ['Test Switches', 'Test Socket, twin'], ['Test Pipes', 'Test Pipe 20 mm'], ['Test Pipes', 'Test Pipe Bend']];
const SELLERS = ['Test Seller One', 'Test Seller Two', 'Test Seller Three'];
const SUPPLIERS = ['Test Supplier One', 'Test Supplier Two'];
const PEOPLE = ['Test Owner', 'Test Manager'];
const day = (i: number) => new Date(Date.UTC(2026, 11, 23) - i * 86400000).toISOString().slice(0, 10);
interface Row { id: string; date: string; branch: number; who: number; item: number; qty: number; total: number; cost: number; credit: boolean }
const make = (every: number, size: number, tag: string): Row[] => Array.from({ length: 700 }, (_, d) => d).filter((d) => d % every === 0).flatMap((d) => branches.flatMap((_, b) => Array.from({ length: 1 + rnd(3) }, (_, k) => {
  const qty = 1 + rnd(5); const total = qty * (1 + rnd(12)) * size;
  return { id: `${tag}-${d}-${b}-${k}`, date: day(d), branch: b, who: rnd(3), item: rnd(ITEMS.length), qty, total, cost: Math.round(total * 0.78 / 100) * 100, credit: rnd(5) === 0 };
})));
const sales = make(1, 5000, 's'); const buys = make(4, 50000, 'b'); const used = make(6, 2000, 'u'); const money = make(2, 10000, 'm');
type Q = { level?: string; branchId?: string; from?: string; to?: string; sellerId?: string; supplierId?: string; categoryId?: string; itemId?: string; paymentMethod?: string };
const within = (r: Row, q: Q, by: string[]) => (!q.branchId || branches[r.branch]?.id === q.branchId) && (!q.from || r.date >= q.from) && (!q.to || r.date <= q.to)
  && (!q.sellerId || `u${r.who}` === q.sellerId) && (!q.supplierId || `u${r.who}` === q.supplierId) && (!q.categoryId || ITEMS[r.item]?.[0] === q.categoryId) && (!q.itemId || `p${r.item}` === q.itemId) && (q.paymentMethod !== 'credit' || r.credit) && by.length > 0;
const keyOf = (r: Row, level: string, people: string[]): [string, string] => level === 'branch' ? [branches[r.branch]?.id ?? '', branches[r.branch]?.name ?? ''] : level === 'year' ? [r.date.slice(0, 4), r.date.slice(0, 4)] : level === 'month' ? [r.date.slice(0, 7), r.date.slice(0, 7)] : level === 'day' ? [r.date, r.date]
  : level === 'seller' || level === 'supplier' ? [`u${r.who}`, people[r.who % people.length] ?? ''] : level === 'category' ? [ITEMS[r.item]?.[0] ?? '', ITEMS[r.item]?.[0] ?? ''] : level === 'method' ? [r.credit ? 'credit' : 'cash', r.credit ? 'credit' : 'cash'] : [`p${r.item}`, ITEMS[r.item]?.[1] ?? ''];
const span = (key: string) => ({ from: key.length === 4 ? `${key}-01-01` : key.length === 7 ? `${key}-01` : key, to: key.length === 4 ? (key === '2026' ? '2026-12-23' : `${key}-12-31`) : key.length === 7 ? new Date(Date.UTC(Number(key.slice(0, 4)), Number(key.slice(5)), 0)).toISOString().slice(0, 10) : key });
const summary = (rows: Row[], people: string[]) => async (q: Q) => {
  const found = new Map<string, { key: string; label: string; n: number; total: number; cost: number; qty: number }>();
  for (const r of rows) if (within(r, q, people)) {
    const [key, label] = keyOf(r, q.level ?? 'year', people);
    const g = found.get(key) ?? { key, label, n: 0, total: 0, cost: 0, qty: 0 };
    g.n++; g.total += r.total; g.cost += r.cost; g.qty += r.qty;
    found.set(key, g);
  }
  const time = ['year', 'month', 'day'].includes(q.level ?? '');
  const items = [...found.values()].sort((a, b) => (time ? b.key.localeCompare(a.key) : b.total - a.total)).map((g) => ({ key: g.key, label: g.label, ...(time ? span(g.key) : {}), sales_count: g.n, purchases_count: g.n, records_count: g.n, used_count: g.n, damaged_count: 0, voided_count: g.n > 9 ? 2 : 0, total_minor: g.total, profit_minor: g.total - g.cost, cost_minor: g.cost, ...(q.level === 'item' ? { quantity: String(g.qty) } : {}) }));
  return { group_by: q.level, levels: [], currency: 'UGX', has_more: false, items, covers: { count: q.branchId ? 1 : branches.length, of: branches.length, every: !q.branchId, people: 'everyone', ...(q.branchId ? { branch: branches.find((b) => b.id === q.branchId)?.name } : {}) } };
};
const record = (r: Row) => ({ id: r.id, branch_id: branches[r.branch]?.id, business_date: r.date, paid_on: r.date, amount_minor: r.total, voided: false, historical: r.date < '2026-03-01', by_name: SELLERS[r.who], by: `u${r.who}`, at: `${r.date}T10:00:00Z` });
const inRange = (rows: Row[], q: { from?: string; to?: string; branchId?: string; branchIds?: string[] }) => rows.filter((r) => (!q.branchId || branches[r.branch]?.id === q.branchId) && (!q.branchIds || q.branchIds.includes(branches[r.branch]?.id ?? '')) && (!q.from || r.date >= q.from) && (!q.to || r.date <= q.to)).sort((a, b) => b.date.localeCompare(a.date));
Object.assign(retail, {
  salesSummary: summary(sales, SELLERS), purchasesSummary: summary(buys, SUPPLIERS), usageSummary: summary(used, SELLERS),
  listSales: async (q: Q & { productId?: string }) => ({ items: sales.filter((r) => within(r, { ...q, itemId: q.itemId ?? q.productId }, SELLERS)).slice(0, 200).map((r) => ({ id: r.id, sale_no: `S-${r.id}`, sale_date: r.date, created_at: `${r.date}T${String(6 + (r.total / 5000) % 9).padStart(2, '0')}:${String((r.qty * 11) % 60).padStart(2, '0')}:00Z`, branch_id: branches[r.branch]?.id, status: 'completed', payment_method: r.credit ? 'credit' : 'cash', seller_id: `u${r.who}`, seller_name: SELLERS[r.who], total_minor: r.total, paid_minor: r.credit ? 0 : r.total, balance_minor: r.credit ? r.total : 0, currency: 'UGX', lines: [{ id: `${r.id}-l`, line_no: 1, product_id: `p${r.item}`, description: ITEMS[r.item]?.[1], qty: String(r.qty), unit_price_minor: Math.round(r.total / r.qty), line_total_minor: r.total }] })) }),
  listExpenses: async (q: Q) => inRange(money, q).map((r) => ({ ...record(r), item_name: ['Test Fuel', 'Test Lunch', 'Test Rent'][r.item % 3], category_id: `c${r.item % 3}`, category_name: ['Test Transport', 'Test Food', 'Test Building'][r.item % 3] })),
  listBankings: async (q: Q) => inRange(money, q).map(record), listSavings: async (q: Q) => inRange(money, q).map(record), listWithdrawals: async (q: Q) => inRange(money, q).map(record),
  listAdvances: async (q: Q & { openOnly?: boolean }) => inRange(money, q).filter((r) => r.item === 1 && !q.openOnly).map((r) => ({ ...record(r), party_id: `o${r.who % 2}`, party_name: PEOPLE[r.who % 2], advance_no: `ADV-${r.id}`, principal_minor: r.total, balance_minor: 0, repaid_minor: r.total })),
  listRepayments: async (q: Q) => inRange(money, q).filter((r) => r.item === 2).map((r) => ({ ...record(r), party_id: `o${r.who % 2}`, party_name: PEOPLE[r.who % 2], advance_id: 'a1', advance_no: 'ADV-1', method: 'cash' })),
  cashDaily: async (q: { from: string; to: string; branchIds?: string[] }) => ({ ...q, currency: 'UGX', items: inRange(sales, q).filter((r) => r.id.endsWith('-0') && (!q.branchIds || q.branchIds.includes(branches[r.branch]?.id ?? ''))).map((r) => ({ branch_id: branches[r.branch]?.id, business_date: r.date, opening_minor: 100000, cash_takings_minor: r.total, cash_expected_minor: 100000 + r.total, closing_minor: 100000 + r.total, historical: false })) }),
});
void import('./every-page');
