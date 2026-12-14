import { describe, expect, it } from 'vitest';
import { RetailError, businessToday, isWaiting } from './retail';
import { createMockRetail, mockMe, setMockApprovals, setMockProfitAccess } from './retail-mock';

const branch = mockMe('admin').branches?.[0]?.id ?? '';
const cash = (productId: string, qty: string) => ({ branch_id: branch, payment_method: 'cash', lines: [{ product_id: productId, qty }] });

describe('retail mock adapter (real response shapes)', () => {
  it('withholds cost and profit from a session without retail.profit.read', async () => {
    setMockProfitAccess(false);
    const api = createMockRetail();
    const products = await api.listProducts({ branchId: branch });
    expect(JSON.stringify(products)).not.toMatch(/cost/i);
    expect(JSON.stringify(await api.listStock({ branchId: branch }))).not.toMatch(/cost/i);
    const sale = await api.createSale(cash(products[0]?.id ?? '', '1.000'), 'k1-sale-key');
    expect(JSON.stringify(sale)).not.toMatch(/cost|profit/i);
    expect(JSON.stringify(await api.valuation({ branchId: branch }))).not.toMatch(/cost/i);
    await expect(api.dailyProfit({ branchId: branch, from: '2026-10-01', to: '2026-10-02' })).rejects.toMatchObject({ status: 403, code: 'permission_denied' });
  });

  it('shows cost and profit with retail.profit.read', async () => {
    setMockProfitAccess(true);
    const api = createMockRetail();
    const products = await api.listProducts({ branchId: branch });
    const sale = await api.createSale(cash(products[0]?.id ?? '', '1.000'), 'k1-sale-key');
    expect(sale.profit_minor).toBeGreaterThan(0);
    expect(sale.cost_total_minor).toBeGreaterThan(0);
    expect(sale.lines?.[0]?.unit_cost_minor).toBeGreaterThan(0);
    expect((await api.valuation({ branchId: branch })).value_at_cost_minor).toBeGreaterThan(0);
  });

  it('replays an Idempotency-Key instead of posting twice, and refuses a reused key', async () => {
    setMockProfitAccess(true);
    const api = createMockRetail();
    const [p] = await api.listProducts({ branchId: branch });
    const qtyOf = async () => Number((await api.listStock({ branchId: branch })).find((r) => r.product_id === p?.id)?.qty);
    const before = await qtyOf();
    const body = cash(p?.id ?? '', '2.000');
    const a = await api.createSale(body, 'same-key-01');
    const b = await api.createSale(body, 'same-key-01');
    expect(b.id).toBe(a.id);
    expect(before - (await qtyOf())).toBe(2);
    await expect(api.createSale(cash(p?.id ?? '', '3.000'), 'same-key-01')).rejects.toMatchObject({ code: 'idempotency_key_reused' });
  });

  it('sells a pack at its own price and moves its pieces, as the server does (issue #1098)', async () => {
    setMockProfitAccess(true);
    const api = createMockRetail();
    const [p] = await api.listProducts({ branchId: branch });
    const box = await api.createUnit('box');
    await api.addPack(p?.id ?? '', { unit_id: box.id ?? '', factor: '2', purpose: 'both', sell_minor: 9000 });
    await api.createPurchase({ supplier_id: (await api.listSuppliers())[0]?.id ?? '', payment_method: 'cash', lines: [{ product_id: p?.id ?? '', cost_minor: 1000, qty_by_branch: [{ branch_id: branch, qty: '10' }] }] }, 'pack-stock-01');
    const qtyOf = async () => Number((await api.listStock({ branchId: branch })).find((r) => r.product_id === p?.id)?.qty);
    const before = await qtyOf();
    const sale = await api.createSale({ branch_id: branch, payment_method: 'cash', lines: [{ product_id: p?.id ?? '', qty: '1.000', unit_id: box.id ?? '' }] }, 'pack-sale-01');
    expect(sale.total_minor).toBe(9000);
    expect(sale.lines?.[0]).toMatchObject({ qty: '2.000', sale_qty: '1.000', sale_unit: 'box', sale_unit_price_minor: 9000 });
    expect(before - (await qtyOf())).toBe(2);
  });

  it('buys by the carton at a cost per piece, as the server does (issue #1110)', async () => {
    setMockProfitAccess(true);
    const api = createMockRetail();
    const [p] = await api.listProducts({ branchId: branch });
    const carton = await api.createUnit('carton');
    await api.addPack(p?.id ?? '', { unit_id: carton.id ?? '', factor: '20', purpose: 'both' });
    const made = await api.createPurchase({ payment_method: 'cash', lines: [{ product_id: p?.id ?? '', unit_id: carton.id ?? '', cost_minor: 60000, qty_by_branch: [{ branch_id: branch, qty: '2' }] }] }, 'carton-buy-01');
    expect(made.total_minor).toBe(120000);
    expect(made.lines?.[0]).toMatchObject({ cost_minor: 3000, qty_total: '40.000', unit_cost_minor: 60000, unit_factor: '20.000', unit: 'carton' });
    expect((await api.listProducts({ branchId: branch })).find((x) => x.id === p?.id)?.cost_minor).toBe(3000);
  });

  it('refuses a sale above the branch balance with the server code', async () => {
    const api = createMockRetail();
    const [p] = await api.listProducts({ branchId: branch });
    const error = await api.createSale(cash(p?.id ?? '', '9999.000'), 'big-sale-key').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RetailError);
    expect(error).toMatchObject({ status: 422, code: 'insufficient_stock' });
  });

  it('updates prices on a restock and flags negative stock', async () => {
    setMockProfitAccess(true);
    const api = createMockRetail();
    const [p] = await api.listProducts({});
    await api.createPurchase({ purchased_on: '2026-10-05', payment_method: 'cash', lines: [{ product_id: p?.id ?? '', cost_minor: 1, sell_minor: 2, qty_by_branch: [{ branch_id: branch, qty: '1.000' }] }] }, 'restock-key-1');
    expect((await api.listProducts({})).find((x) => x.id === p?.id)).toMatchObject({ cost_minor: 1, sell_minor: 2 });
    expect((await api.listStock({ branchId: branch, negativeOnly: true })).every((r) => r.negative)).toBe(true);
  });

  it('lists a restock for a shop and an item only when one line holds that item at that shop (#372)', async () => {
    const api = createMockRetail();
    const [p1, p2] = await api.listProducts({});
    const other = '00000000-0000-4000-8000-0000000000a2';
    const restock = await api.createPurchase({ purchased_on: '2026-10-06', payment_method: 'cash', lines: [
      { product_id: p1?.id ?? '', cost_minor: 1, sell_minor: 2, qty_by_branch: [{ branch_id: branch, qty: '1.000' }] },
      { product_id: p2?.id ?? '', cost_minor: 1, sell_minor: 2, qty_by_branch: [{ branch_id: other, qty: '1.000' }] },
    ] }, 'restock-key-372');
    const ids = async (q: { branchId: string; productId: string }) => (await api.listPurchases(q)).items?.map((r) => r.id);
    expect(await ids({ branchId: branch, productId: p1?.id ?? '' })).toContain(restock.id);
    expect(await ids({ branchId: other, productId: p1?.id ?? '' })).not.toContain(restock.id);
  });

  it('works out a stock-take variance and commits it once', async () => {
    const api = createMockRetail();
    const [row] = await api.listStock({ branchId: branch });
    const draft = await api.createStocktake({ branch_id: branch, lines: [{ product_id: row?.product_id ?? '', counted_qty: '10.000' }] });
    expect(draft.lines?.[0]?.variance_qty).toBe((10 - Number(row?.qty)).toFixed(3));
    await api.commitStocktake(draft.id ?? '');
    await expect(api.commitStocktake(draft.id ?? '')).rejects.toMatchObject({ code: 'stocktake_committed' });
    expect((await api.listStock({ branchId: branch })).find((r) => r.product_id === row?.product_id)?.qty).toBe('10.000');
  });

  // Issue #636: as the server, a count to 0 or below half of what was held commits only when its line is acknowledged.
  it('refuses a big drop that is not acknowledged and commits it once it is', async () => {
    const api = createMockRetail();
    const row = (await api.listStock({ branchId: branch })).find((r) => Number(r.qty) > 0);
    const id = row?.product_id ?? '';
    const draft = await api.createStocktake({ branch_id: branch, lines: [{ product_id: id, counted_qty: '0' }] });
    await expect(api.commitStocktake(draft.id ?? '')).rejects.toMatchObject({ code: 'big_drop_not_acknowledged', status: 409 });
    expect((await api.listStock({ branchId: branch })).find((r) => r.product_id === id)?.qty).toBe(row?.qty);
    await api.commitStocktake(draft.id ?? '', [id]);
    expect((await api.listStock({ branchId: branch })).find((r) => r.product_id === id)?.qty).toBe('0.000');
  });

  // Issue #656: as the server, a draft is discarded without moving stock, once; it never commits after, and a committed count stays.
  it('discards a draft count without moving stock, and never a committed one', async () => {
    const api = createMockRetail();
    const row = (await api.listStock({ branchId: branch })).find((r) => Number(r.qty) > 0);
    const id = row?.product_id ?? '';
    const draft = await api.createStocktake({ branch_id: branch, lines: [{ product_id: id, counted_qty: '0' }] });
    expect((await api.discardStocktake(draft.id ?? '')).status).toBe('discarded');
    expect((await api.discardStocktake(draft.id ?? '')).status).toBe('discarded');
    await expect(api.commitStocktake(draft.id ?? '', [id])).rejects.toMatchObject({ code: 'stocktake_discarded', status: 409 });
    expect((await api.listStock({ branchId: branch })).find((r) => r.product_id === id)?.qty).toBe(row?.qty);
    const done = await api.createStocktake({ branch_id: branch, lines: [{ product_id: id, counted_qty: row?.qty ?? '0' }] });
    await api.commitStocktake(done.id ?? '');
    await expect(api.discardStocktake(done.id ?? '')).rejects.toMatchObject({ code: 'stocktake_committed', status: 409 });
  });

  it('moves stock between branches at cost, refuses beyond the source balance, and voids once', async () => {
    setMockProfitAccess(true);
    const api = createMockRetail();
    const to = mockMe('admin').branches?.[1]?.id ?? '';
    const [p] = await api.listProducts({ branchId: branch });
    const held = async (b: string) => Number((await api.listStock({ branchId: b })).find((r) => r.product_id === p?.id)?.qty);
    const [a0, b0] = [await held(branch), await held(to)];
    const body = { from_branch_id: branch, to_branch_id: to, lines: [{ product_id: p?.id ?? '', qty: '2.000' }] };
    const t = await api.createTransfer(body, 'move-key-1');
    expect(t.cost_total_minor).toBeGreaterThan(0);
    expect((await api.createTransfer(body, 'move-key-1')).id).toBe(t.id);
    expect([a0 - (await held(branch)), (await held(to)) - b0]).toEqual([2, 2]);
    await expect(api.createTransfer({ ...body, lines: [{ product_id: p?.id ?? '', qty: '9999.000' }] }, 'move-key-2'))
      .rejects.toMatchObject({ status: 422, code: 'insufficient_stock' });
    expect((await api.listTransfers({ branchId: to })).items).toHaveLength(1);
    expect((await api.voidTransfer(t.id ?? '', 'Test wrong branch')).status).toBe('voided');
    expect(await held(branch)).toBe(a0);
    await expect(api.voidTransfer(t.id ?? '', 'Test')).rejects.toMatchObject({ code: 'transfer_voided' });
  });

  it('refuses a void once the destination no longer holds the stock, and hides cost without profit read', async () => {
    setMockProfitAccess(false);
    const api = createMockRetail();
    const to = mockMe('admin').branches?.[1]?.id ?? '';
    const [p] = await api.listProducts({ branchId: branch });
    const t = await api.createTransfer({ from_branch_id: branch, to_branch_id: to, lines: [{ product_id: p?.id ?? '', qty: '1.000' }] }, 'move-key-3');
    expect(JSON.stringify(t)).not.toMatch(/cost/i);
    expect(JSON.stringify(await api.getTransfer(t.id ?? ''))).not.toMatch(/cost/i);
    const all = Number((await api.listStock({ branchId: to })).find((r) => r.product_id === p?.id)?.qty);
    await api.createSale({ branch_id: to, payment_method: 'cash', lines: [{ product_id: p?.id ?? '', qty: all.toFixed(3) }] }, 'empty-the-shelf');
    await expect(api.voidTransfer(t.id ?? '', 'Test')).rejects.toMatchObject({ status: 422, code: 'transfer_stock_moved' });
    setMockProfitAccess(true);
  });

  it('gives every item a category, filters stock by it and searches by its text', async () => {
    const api = createMockRetail();
    const [cables] = await api.listCategories();
    const stock = await api.listStock({ branchId: branch });
    expect(stock.every((r) => r.category && r.category_id)).toBe(true);
    const only = await api.listStock({ branchId: branch, categoryId: cables?.id });
    expect(only.length).toBeGreaterThan(0);
    expect(only.every((r) => r.category === cables?.name)).toBe(true);
    expect(only.length).toBeLessThan(stock.length);
    const found = await api.listProducts({ query: 'lighting', branchId: branch });
    expect(found.length).toBeGreaterThan(0);
    expect(found.every((p) => p.category === 'Lighting')).toBe(true);
  });

  it('values stock with expected profit per item, category and total only with retail.profit.read', async () => {
    setMockProfitAccess(true);
    const v = await createMockRetail().valuation({ branchId: branch });
    const row = (v.rows ?? []).find((r) => (r.qty ?? '0') !== '0.000' && (r.value_at_cost_minor ?? 0) > 0);
    expect(row?.expected_profit_minor).toBe((row?.expected_sales_minor ?? 0) - (row?.value_at_cost_minor ?? 0));
    expect(v.expected_profit_minor).toBe((v.expected_sales_minor ?? 0) - (v.value_at_cost_minor ?? 0));
    expect(v.expected_profit_bp).toBe(Math.round(((v.expected_profit_minor ?? 0) * 10000) / (v.value_at_cost_minor ?? 1)));
    expect((v.categories ?? []).reduce((s, c) => s + (c.expected_profit_minor ?? 0), 0)).toBe(v.expected_profit_minor);
    setMockProfitAccess(false);
    const plain = JSON.stringify(await createMockRetail().valuation({ branchId: branch }));
    expect(plain).not.toMatch(/cost|profit/i);
    expect(plain).toContain('categories');
    setMockProfitAccess(true);
  });

  it('lists every product with a balance per branch, a total and a negative flag per cell', async () => {
    setMockProfitAccess(true);
    const api = createMockRetail();
    const { branches, items } = await api.listStockAllBranches({});
    expect(branches).toHaveLength(2);
    const stock = await Promise.all((await api.listStock({ branchId: branches[0]?.id ?? '' })).map(async (r) => r));
    expect(items).toHaveLength(stock.length);
    for (const r of items) {
      expect(r.balances).toHaveLength(2);
      const sum = (r.balances ?? []).reduce((s, c) => s + Number(c.qty), 0);
      expect(Number(r.total_qty)).toBeCloseTo(sum, 3);
      expect(r.negative).toBe((r.balances ?? []).some((c) => c.negative));
    }
    expect(items.some((r) => r.negative)).toBe(true);
    expect((await api.listStockAllBranches({ negativeOnly: true })).items.every((r) => r.negative)).toBe(true);
    setMockProfitAccess(false);
    expect(JSON.stringify(await createMockRetail().listStockAllBranches({}))).not.toMatch(/cost/i);
    setMockProfitAccess(true);
  });

  it('values and reports profit for every branch when no branch is named', async () => {
    setMockProfitAccess(true);
    const api = createMockRetail();
    const products = await api.listProducts({ branchId: branch });
    await api.createSale(cash(products[1]?.id ?? '', '1.000'), 'all-branches-key');
    const v = await api.valuation({});
    expect(v.branches).toHaveLength(2);
    expect((v.branches ?? []).reduce((s, b) => s + (b.expected_sales_minor ?? 0), 0)).toBe(v.expected_sales_minor);
    const today = businessToday();
    const report = await api.dailyProfit({ from: today, to: today });
    expect(report.sales_minor).toBeGreaterThan(0);
    expect((report.rows ?? []).reduce((s, r) => s + (r.profit_minor ?? 0), 0)).toBe(report.profit_minor);
  });

  it('keeps out of stock to zero or less and low stock to 10 or fewer, for one branch and for all (issue #830)', async () => {
    const api = createMockRetail();
    const out = await api.listStock({ branchId: branch, level: 'out' });
    const low = await api.listStock({ branchId: branch, level: 'low' });
    expect(out.length).toBeGreaterThan(0);
    expect(out.every((r) => Number(r.qty) <= 0)).toBe(true);
    expect(low.every((r) => Number(r.qty) <= 10)).toBe(true);
    expect(low.length).toBeGreaterThanOrEqual(out.length);
    const stock = await api.listStock({ branchId: branch });
    expect(stock.filter((r) => Number(r.qty) <= 10)).toHaveLength(low.length);
    const all = await api.listStockAllBranches({ level: 'low' });
    expect(all.items.every((r) => Number(r.total_qty) <= 10)).toBe(true);
  });

  it('lists sales newest first, narrowed by payment method, buyer, product, branch, status and dates', async () => {
    setMockProfitAccess(true);
    const api = createMockRetail();
    const all = (await api.listSales({})).items ?? [];
    expect(all.length).toBeGreaterThan(3);
    const dates = all.map((s) => s.sale_date ?? '');
    expect([...dates].sort().reverse()).toEqual(dates);
    const credit = (await api.listSales({ paymentMethod: 'credit' })).items ?? [];
    expect(credit.length).toBeGreaterThan(0);
    expect(credit.every((s) => s.payment_method === 'credit')).toBe(true);
    const owes = (await api.listSales({ buyer: 'buyer 02' })).items ?? [];
    expect(owes.length).toBeGreaterThan(0);
    expect(owes.every((s) => s.buyer_name === 'Test Buyer 02')).toBe(true);
    const product = all[0]?.lines?.[0]?.product_id;
    expect(((await api.listSales({ productId: product })).items ?? []).every((s) => s.lines?.some((l) => l.product_id === product))).toBe(true);
    expect(((await api.listSales({ branchId: branch })).items ?? []).every((s) => s.branch_id === branch)).toBe(true);
    expect((await api.listSales({ status: 'voided' })).items).toHaveLength(0);
    expect((await api.listSales({ to: '2000-01-01' })).items).toHaveLength(0);
    const one = await api.getSale(all[0]?.id ?? '');
    expect(one.lines?.length).toBeGreaterThan(0);
    await expect(api.getSale('nope')).rejects.toMatchObject({ status: 404 });
  });

  it('takes a payment on a credit sale once per key, refuses more than the balance, and voids with stock back', async () => {
    setMockProfitAccess(true);
    const api = createMockRetail();
    const owing = (await api.listSales({ paymentMethod: 'credit', owing: 'owing' })).items?.[0] as { id: string; balance_minor: number; paid_minor: number; sale_date: string };
    const part = Math.floor(owing.balance_minor / 2);
    const first = await api.paySale(owing.id, { amount_minor: part, method: 'cash' }, 'pay-key-1');
    const again = await api.paySale(owing.id, { amount_minor: part, method: 'cash' }, 'pay-key-1');
    expect(again).toEqual(first);
    expect(first.sale_balance_minor).toBe(owing.balance_minor - part);
    expect((await api.getSale(owing.id)).paid_minor).toBe(owing.paid_minor + part);
    await expect(api.paySale(owing.id, { amount_minor: owing.balance_minor, method: 'cash' }, 'pay-key-2')).rejects.toMatchObject({ code: 'payment_exceeds_balance' });
    await expect(api.paySale(owing.id, { amount_minor: 1, method: 'cash', paid_on: '2999-01-01' }, 'pay-key-3')).rejects.toMatchObject({ status: 422 });
    await expect(api.voidSale(owing.id, 'Wrong buyer')).rejects.toMatchObject({ code: 'sale_has_payments' });
    const products = await api.listProducts({ branchId: branch });
    const product = products[0];
    const before = (await api.listStock({ branchId: branch })).find((r) => r.product_id === product?.id)?.qty;
    const sold = await api.createSale(cash(product?.id ?? '', '1.000'), 'void-sale-key');
    const voided = await api.voidSale(sold.id ?? '', ' Rang up twice ');
    expect(voided).toMatchObject({ status: 'voided', void_reason: 'Rang up twice' });
    expect((await api.listStock({ branchId: branch })).find((r) => r.product_id === product?.id)?.qty).toBe(before);
    await expect(api.voidSale(sold.id ?? '', 'Again')).rejects.toMatchObject({ code: 'sale_voided' });
    await expect(api.paySale(sold.id ?? '', { amount_minor: 1, method: 'cash' }, 'pay-key-4')).rejects.toMatchObject({ code: 'sale_not_payable' });
  });

  // JUSTIFICATION-A3: one new test for the new editSale demo method; no existing test covers it.
  it('edits a sale: voids it, keeps its day, links both and refuses as the server does (issue #1010)', async () => {
    const api = createMockRetail();
    const product = (await api.listProducts({ branchId: branch }))[0];
    const sold = await api.createSale({ ...cash(product?.id ?? '', '1.000'), sale_date: '2026-01-05' }, 'edit-sale-first');
    await expect(api.editSale(sold.id ?? '', { reason: 'Typed wrong price', lines: [] }, 'edit-none')).rejects.toMatchObject({ code: 'nothing_changed' });
    await expect(api.editSale(sold.id ?? '', { reason: 'Typo', lines: [{ line_no: 1, qty: '2' }] }, 'edit-short')).rejects.toMatchObject({ status: 400 });
    await expect(api.editSale(sold.id ?? '', { reason: 'Typed wrong price', lines: [{ line_no: 9, qty: '2' }] }, 'edit-line')).rejects.toMatchObject({ status: 400 });
    const stock = async () => (await api.listStock({ branchId: branch })).find((r) => r.product_id === product?.id)?.qty;
    const before = await stock();
    const edited = await api.editSale(sold.id ?? '', { reason: 'Typed wrong price', lines: [{ line_no: 1, unit_price_minor: 1234 }] }, 'edit-sale-key');
    expect(edited.sale_date).toBe('2026-01-05');
    expect(edited.lines?.[0]?.unit_price_minor).toBe(1234);
    expect(edited.edit).toMatchObject({ replaces_sale_id: sold.id, replaces_sale_no: sold.sale_no });
    expect(await stock()).toBe(before);
    const original = await api.getSale(sold.id ?? '');
    expect(original).toMatchObject({ status: 'voided' });
    expect(original.edit).toMatchObject({ replaced_by_sale_id: edited.id, replaced_by_sale_no: edited.sale_no });
    await expect(api.editSale(sold.id ?? '', { reason: 'Typed wrong price', lines: [{ line_no: 1, qty: '2' }] }, 'edit-again')).rejects.toMatchObject({ code: 'sale_voided' });
  });

  it('hides cost and profit from the sales lists without retail.profit.read', async () => {
    setMockProfitAccess(false);
    const api = createMockRetail();
    const page = await api.listSales({});
    expect(JSON.stringify(page)).not.toMatch(/cost|profit/i);
    expect(JSON.stringify(await api.getSale(page.items?.[0]?.id ?? ''))).not.toMatch(/cost|profit/i);
    setMockProfitAccess(true);
  });
});

describe('the mock approval rules (issue #343)', () => {
  it('refuses a correction that changes nothing before it answers waiting, as the server does', async () => {
    setMockApprovals(['retail_stock_correction']);
    try {
      const api = createMockRetail();
      const branch = mockMe('admin').branches?.[0]?.id ?? '';
      const row = (await api.listStock({ branchId: branch }))[0];
      const qty = row?.qty ?? '0';
      const same = { branch_id: branch, product_id: row?.product_id ?? '', new_qty: qty, expected_qty: qty, reason_code: 'miscount' as const };
      await expect(api.correctStock(same, 'k1')).rejects.toMatchObject({ code: 'quantity_unchanged' });
      const changed = await api.correctStock({ ...same, new_qty: String(Number(qty) + 1) }, 'k2');
      expect(isWaiting(changed)).toBe(true);
    } finally {
      setMockApprovals([]);
    }
  });
});

describe('the mock Quick add paid by a package (issue #724)', () => {
  // JUSTIFICATION-A3: issue #724 asks for a test of the mock's paid levels; one new case, appended.
  it('takes the carton price for whole cartons paid by Quick add, as the server does (issue #724)', async () => {
    const api = createMockRetail();
    const carton = (await api.listUnits()).find((u) => u.name === 'Carton')?.id ?? (await api.createUnit('Carton')).id ?? '';
    const half = (await api.createUnit('Test Half Carton')).id ?? '';
    const base = { sell_minor: 6_000, cost_minor: 4_167, branch_id: branch, paid_from: 'cash', paid_level_unit_id: carton, paid_level_cost_minor: 100_000 };
    const packs = [{ unit_id: carton, factor: '24', purpose: 'both' }, { unit_id: half, factor: '12', purpose: 'sell' }];
    // 1 carton and 5 pieces: 100,000 and 5 at 4,167, never 29 at 4,167 (120,843).
    const a = await api.quickAdd({ ...base, description: 'Test Marker Pen', qty: '29', packs }, 'qa-carton-724-a');
    expect(a).toMatchObject({ paid_from: 'cash', paid_minor: 100_000 + 5 * 4_167 });
    const b = await api.quickAdd({ ...base, description: 'Test Marker Fine', qty: '24', packs }, 'qa-carton-724-b');
    expect(b.paid_minor).toBe(100_000);
    // A pack only for selling is no buying level.
    await expect(api.quickAdd({ ...base, product_id: b.product_id, qty: '12', paid_level_unit_id: half, paid_level_cost_minor: 50_000 }, 'qa-carton-724-c'))
      .rejects.toMatchObject({ status: 422, code: 'unknown_pack_unit' });
    // Refused on a new item, nothing is kept, as the server's one transaction.
    await expect(api.quickAdd({ ...base, description: 'Test Marker Thick', qty: '12', packs, paid_level_unit_id: half }, 'qa-carton-724-d')).rejects.toMatchObject({ code: 'unknown_pack_unit' });
    expect((await api.listProducts({ branchId: branch })).some((p) => p.description === 'Test Marker Thick')).toBe(false);
  });

  it('lists every active item for the whole-list picker, past the 50 of a search (issue #999)', async () => {
    const api = createMockRetail();
    const [seed] = await api.listProducts({ branchId: branch });
    const category = (await api.listCategories())[0];
    const before = (await api.listAllProducts({ branchId: branch })).length;
    for (let i = 0; i < 55; i++) {
      await api.createProduct({ description: `Test filler ${i}`, category_id: category?.id ?? '', unit_id: seed?.unit_id ?? '', sell_minor: 1000, cost_minor: 500 });
    }
    const all = await api.listAllProducts({ branchId: branch });
    expect(all).toHaveLength(before + 55);
    expect(all.length).toBeGreaterThan(50);
    expect(all.every((p) => p.qty !== undefined)).toBe(true);
  }, 60000);
});

// Review of #1128 (FR-RET-120, ADR-165): the mock counts low stock by the business's level and refuses what the server refuses.
describe('retail mock: the business low stock level', () => {
  it('filters Low by the saved level, and at 0 keeps only what is out', async () => {
    const api = createMockRetail();
    const qtys = (await api.listStock({ branchId: branch })).map((r) => Number(r.qty));
    const lowAt = async () => (await api.listStock({ branchId: branch, level: 'low' })).map((r) => Number(r.qty));
    expect(await lowAt()).toEqual(qtys.filter((q) => q <= 10));
    let read = await api.capabilities();
    read = await api.changeCapabilities({ low_stock_level: 2 }, read.version);
    expect(read.capabilities.low_stock_level).toBe(2);
    expect(await lowAt()).toEqual(qtys.filter((q) => q <= 2));
    read = await api.changeCapabilities({ low_stock_level: 0 }, read.version);
    expect(await lowAt()).toEqual(qtys.filter((q) => q <= 0));
  });

  it('refuses a level that is not a whole number from 0 to 100000 with the server 422', async () => {
    const api = createMockRetail();
    const read = await api.capabilities();
    for (const bad of [-5, 2.5, 200_000, '4']) {
      const refused = await api.changeCapabilities({ low_stock_level: bad as number }, read.version).then(() => null, (e: unknown) => e);
      expect(refused).toBeInstanceOf(RetailError);
      expect((refused as RetailError).status).toBe(422);
      expect((refused as RetailError).code).toBe('validation_failed');
      expect((refused as RetailError).problem?.errors).toEqual([{ field: 'low_stock_level', code: 'invalid', message: 'Use a whole number from 0 to 100000.' }]);
    }
    expect((await api.capabilities()).capabilities.low_stock_level).toBe(10);
  });
});
