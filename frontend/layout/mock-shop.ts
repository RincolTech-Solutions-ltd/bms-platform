import { businessToday, type RetailApi } from '../src/api/retail';

// The made up shop amounts-whole.layout.test.ts walks, in one place, so the page's own unit test opens the same one.

/** Makes the shop's first customer owe for one sale, and gives their id. The server has customer accounts on, as the person has. */
export async function owingCustomer(api: RetailApi, branchId: string): Promise<string> {
  const { version } = await api.capabilities();
  await api.changeCapabilities({ customer_accounts: true }, version);
  const [[customer], [item]] = await Promise.all([api.listCustomers(), api.listProducts({})]);
  await api.createSale({
    branch_id: branchId, payment_method: 'credit', customer_id: customer?.id, sale_date: businessToday(),
    lines: [{ product_id: item?.id ?? '', qty: '1', unit_price_minor: 50_000 }],
  }, 'layout-owes');
  return customer?.id ?? '';
}
