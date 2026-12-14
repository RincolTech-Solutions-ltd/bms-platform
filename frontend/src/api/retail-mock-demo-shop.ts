// FABRICATED: the "Demo Shop" seed of the how-to videos (issue #1098, ADR-161). Every name, item, price and phone number here is
// invented; nothing comes from a real business. The retail mock (VITE_RETAIL_MOCK) uses it in place of its own test data when
// VITE_RETAIL_MOCK_SEED is "demo-shop", which only the help video recorder (src/help/videos/record.mjs) sets. A production
// build never holds the mock, so it never holds this file either.

export interface DemoShopSeed {
  fabricated: true;
  branches: { code: string; name: string; is_head_office: boolean; sells_goods?: boolean }[];
  owner: string;
  seller: string;
  categories: string[];
  /** Code, category, name, unit, buying price and selling price in UGX (whole shillings, no decimals). */
  products: [string, string, string, string, number, number][];
  /** Pieces in stock at the shop and at the store, by item code. */
  stock: Record<string, [number, number]>;
  customers: { name: string; contact: string }[];
  suppliers: string[];
}

export const DEMO_SHOP: DemoShopSeed = {
  fabricated: true,
  branches: [
    { code: 'DS', name: 'Demo Shop', is_head_office: true },
    { code: 'ST', name: 'Demo Store', is_head_office: false, sells_goods: false },
  ],
  owner: 'Demo Owner',
  seller: 'Demo Seller',
  categories: ['Drinks', 'Food', 'Soap and cleaning', 'Stationery'],
  products: [
    ['DS01', 'Drinks', 'Soda 500ml', 'piece', 1200, 2000],
    ['DS02', 'Drinks', 'Drinking water 1.5 litre', 'piece', 1500, 2500],
    ['DS03', 'Food', 'Sugar 1kg packet', 'piece', 4200, 5000],
    ['DS04', 'Food', 'Rice 5kg bag', 'piece', 18000, 23000],
    ['DS05', 'Food', 'Cooking oil 1 litre', 'piece', 6500, 8000],
    ['DS06', 'Soap and cleaning', 'Bar soap 800g', 'piece', 3800, 5000],
    ['DS07', 'Soap and cleaning', 'Washing powder 500g', 'piece', 3000, 4000],
    ['DS08', 'Stationery', 'Exercise book 96 pages', 'piece', 700, 1000],
    ['DS09', 'Stationery', 'Blue pen', 'piece', 300, 500],
    ['DS10', 'Food', 'Salt 500g', 'piece', 500, 1000],
    ['DS11', 'Drinks', 'Juice 300ml', 'piece', 1000, 1500],
    ['DS12', 'Food', 'Biscuits packet', 'piece', 800, 1200],
  ],
  stock: {
    DS01: [48, 96], DS02: [30, 60], DS03: [40, 50], DS04: [12, 20], DS05: [24, 36], DS06: [60, 100],
    DS07: [36, 48], DS08: [80, 200], DS09: [100, 300], DS10: [45, 60], DS11: [40, 72], DS12: [50, 90],
  },
  customers: [{ name: 'Demo Customer 01', contact: '+256700000011' }],
  suppliers: ['Demo Wholesaler', 'Demo Supplier 02'],
};

/** The seed the mock runs on: the Demo Shop when VITE_RETAIL_MOCK_SEED asks for it, else none (the mock's own test data). */
export function demoShopSeed(flag: string | undefined): DemoShopSeed | undefined {
  return flag === 'demo-shop' ? DEMO_SHOP : undefined;
}
