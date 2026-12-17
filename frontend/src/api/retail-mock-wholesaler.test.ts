import { afterAll, describe, expect, it, vi } from 'vitest';

// The wholesaler seed's trade part (walkthrough suite slice 2) is made through the mock's own API when the mock starts
// (createSeededMockRetail): the figures the wholesale videos say must be what the mock holds. Fabricated data.

async function wholesaler() {
  vi.resetModules();
  vi.stubEnv('VITE_RETAIL_MOCK_SEED', 'wholesaler');
  const m = await import('./retail-mock');
  return m.createSeededMockRetail();
}

describe('the wholesaler seed in the mock', () => {
  afterAll(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('has its trade features on, its cartons, two price lists and the groups on them', async () => {
    const api = await wholesaler();
    const caps = (await api.capabilities()).capabilities as Record<string, unknown>;
    for (const k of ['units', 'price_lists', 'customer_accounts', 'documents', 'purchasing']) expect(caps[k], k).toBe(true);
    expect((await api.listPriceLists()).map((l) => l.name)).toEqual(['Retail', 'Wholesale']);
    expect((await api.listCustomerGroups()).map((g) => [g.name, g.price_list])).toEqual([['Shops and kiosks', 'Wholesale'], ['Walk-in buyers', 'Retail']]);
    const [soda] = await api.listProducts({ query: 'WS01' });
    expect((soda?.packs ?? []).map((k) => [k.unit, Number(k.factor)])).toEqual([['carton', 24]]);
  });

  it('owes what the ageing and account videos say, at the wholesale carton prices', async () => {
    const api = await wholesaler();
    const owed = Object.fromEntries(await Promise.all((await api.listCustomers()).map(async (c) => [c.name, (await api.customerAccount(c.id ?? '')).balance_minor])));
    expect(owed).toMatchObject({ 'Kato General Store': 600_000, 'Hilltop Mini Market': 434_000, 'Sunrise Kiosk': 240_000, 'Greenhill Primary School': 0 });
  });

  it('refuses a credit sale above the limit on the resolved carton price, and sells a carton at its list price', async () => {
    const api = await wholesaler();
    const sunrise = (await api.listCustomers()).find((c) => c.name === 'Sunrise Kiosk');
    const [soda] = await api.listProducts({ query: 'WS01' });
    const carton = soda?.packs?.[0]?.unit_id;
    const sell = (qty: string) => api.createSale({ payment_method: 'credit', customer_id: sunrise?.id, lines: [{ product_id: soda?.id ?? '', qty, unit_id: carton }] }, `k-${qty}`);
    await expect(sell('4')).rejects.toMatchObject({ code: 'credit_limit_exceeded' });
    await expect(sell('3')).resolves.toMatchObject({ total_minor: 60_000 });
  });

  it('has an order on its way, a delivery not invoiced and an invoice to credit', async () => {
    const api = await wholesaler();
    expect((await api.listPurchaseOrders({})).items?.map((o) => [o.supplier_name, o.status])).toEqual(expect.arrayContaining([['Lakeside Beverages', 'sent'], ['Valley Foods Distributors', 'received'], ['Eastern Soap Industries', 'received']]));
    expect((await api.listSupplierBills({})).items?.map((b) => b.supplier_ref)).toEqual(['INV 2093']);
  });
});
