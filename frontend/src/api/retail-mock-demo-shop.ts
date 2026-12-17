// FABRICATED: the "Demo Shop" seed of the how-to videos (issue #1098, ADR-162). Every name, item, price and phone number here is
// invented; nothing comes from a real business. The retail mock (VITE_RETAIL_MOCK) uses it in place of its own test data when
// VITE_RETAIL_MOCK_SEED is "demo-shop" (the shop with its items), "new-shop" (the same shop on its first day, with no item yet) or
// "unnamed-shop" (the business before its shop is named, ADR-182), which only the help video recorder (src/help/videos/record.mjs)
// sets. A production build never holds the mock, so it never holds this file either. The names a viewer reads on the screen are plain shop names, never "demo" or "fabricated" (ADR-183): the
// video shows a shop, and the code, the tests and the ADRs say it is made up.

export interface DemoShopSeed {
  fabricated: true;
  /** The business name on a receipt. */
  business: string;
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
  business: 'Mango Tree Shop',
  branches: [
    { code: 'MS', name: 'Main Shop', is_head_office: true },
    { code: 'ST', name: 'Back Store', is_head_office: false, sells_goods: false },
  ],
  owner: 'Amina Owner',
  seller: 'Sam Seller',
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
  customers: [{ name: 'Walk-in Customer 01', contact: '+256700000011' }],
  suppliers: ['Bluebird Wholesalers', 'Greenleaf Foods Supplier'],
};

/** The same shop on its first day: its one branch, no item and no stock yet, and only the category every new shop starts with (#1153). */
export const NEW_SHOP: DemoShopSeed = { ...DEMO_SHOP, branches: DEMO_SHOP.branches.slice(0, 1), categories: ['General'], products: [], stock: {} };

/**
 * The business as activation makes it, before its shop is named (ADR-182): only its head office, still called Head Office, no item
 * and only General. The name your shop video starts here; the Name your shop step stands in front of every retail page.
 */
export const UNNAMED_SHOP: DemoShopSeed = { ...NEW_SHOP, branches: [{ code: 'HQ', name: 'Head Office', is_head_office: true }] };

/** The seed the mock runs on: the Demo Shop, the new shop or the unnamed shop when VITE_RETAIL_MOCK_SEED asks for it, else none. */
export function demoShopSeed(flag: string | undefined): DemoShopSeed | undefined {
  return flag === 'demo-shop' ? DEMO_SHOP : flag === 'new-shop' ? NEW_SHOP : flag === 'unnamed-shop' ? UNNAMED_SHOP : undefined;
}
