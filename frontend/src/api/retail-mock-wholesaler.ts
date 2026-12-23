// FABRICATED: the wholesaler of the how-to videos and the walkthrough tests (walkthrough suite slice 2, ADR-185). Every name,
// item, price and phone number here is invented; nothing comes from a real business. It is a distributor of drinks, food and soap
// that sells by the carton and by the piece, to shops and kiosks on account at a wholesale price list and to walk-in buyers at a
// retail one, and buys from suppliers with purchase orders. The retail mock (VITE_RETAIL_MOCK) uses it in place of its own test
// data when VITE_RETAIL_MOCK_SEED is "wholesaler", which only the video recorder and the walkthrough tests set (src/help/videos).
// A production build never holds the mock, so it never holds this file either. The names a viewer reads are plain business names
// (ADR-183).
//
// The items, stock and suppliers are made as the other seeds make them. The trade part (`trade`) is made through the mock's own API
// when the mock starts (createSeededMockRetail in retail-mock.ts), so every price, account, order and delivery follows the same
// rules as one a person makes on the screens.

import type { DemoShopSeed } from './retail-mock-demo-shop';

/** An item's carton: how many pieces it holds, and its price at each price list (the item's own price is the piece's). */
export interface SeedCarton { pieces: number }

/** A price list: its name, and per item code the price of a piece and of a carton, in UGX. */
export interface SeedPriceList { name: string; prices: Record<string, { piece: number; carton?: number }> }

/** A credit customer: its group, limit and terms, and the credit sales it already owes for (days ago, item code, cartons). */
export interface SeedAccount {
  name: string;
  contact: string;
  group?: string;
  limit: number;
  termsDays: number;
  owes: { daysAgo: number; code: string; cartons: number }[];
}

/** A purchase order: its supplier, lines in cartons at a carton cost, and how far it has gone. */
export interface SeedOrder {
  supplier: string;
  lines: { code: string; cartons: number; cartonCost: number }[];
  /** sent: on its way; received: all of it delivered; billed: delivered and its supplier invoice recorded. */
  stage: 'sent' | 'received' | 'billed';
  daysAgo: number;
  /** The supplier's delivery note number on the delivery, and its invoice number once billed. */
  deliveryRef?: string;
  invoiceRef?: string;
}

export interface TradeSeed {
  /** The trade switches of a wholesaler (BusinessTypes.PRESETS 'wholesale', ADR-033). */
  profile: 'wholesale';
  capabilities: string[];
  cartons: Record<string, SeedCarton>;
  priceLists: SeedPriceList[];
  /** Customer groups and the price list each one buys at. */
  groups: { name: string; priceList: string }[];
  accounts: SeedAccount[];
  /** More suppliers than the two every seed has: a forwarder who is owed transport and duty, and another. */
  moreSuppliers: string[];
  orders: SeedOrder[];
}

export type WholesalerSeed = DemoShopSeed & { trade: TradeSeed };


export const WHOLESALER: WholesalerSeed = {
  fabricated: true,
  business: 'Riverside Wholesale Traders',
  branches: [
    { code: 'MD', name: 'Main Depot', is_head_office: true },
    { code: 'BS', name: 'Bulk Store', is_head_office: false, sells_goods: false },
  ],
  owner: 'Sarah Owner',
  seller: 'Peter Seller',
  categories: ['Drinks', 'Food', 'Soap and cleaning'],
  products: [
    ['WS01', 'Drinks', 'Soda 300ml', 'piece', 700, 1000],
    ['WS02', 'Drinks', 'Drinking water 500ml', 'piece', 400, 700],
    ['WS03', 'Soap and cleaning', 'Bar soap 800g', 'piece', 3800, 4500],
    ['WS04', 'Soap and cleaning', 'Washing powder 500g', 'piece', 3000, 3800],
    ['WS05', 'Food', 'Cooking oil 1 litre', 'piece', 6500, 8000],
    ['WS06', 'Food', 'Sugar 1kg packet', 'piece', 4000, 4800],
    ['WS07', 'Food', 'Rice 5kg bag', 'piece', 18000, 22000],
    ['WS08', 'Food', 'Salt 500g', 'piece', 500, 800],
  ],
  stock: {
    WS01: [1200, 2400], WS02: [960, 1440], WS03: [500, 750], WS04: [400, 600],
    WS05: [240, 360], WS06: [400, 800], WS07: [60, 120], WS08: [600, 1000],
  },
  customers: [{ name: 'Walk-in Customer 01', contact: '+256700000031' }],
  suppliers: ['Lakeside Beverages', 'Eastern Soap Industries'],
  trade: {
    profile: 'wholesale',
    capabilities: ['units', 'price_lists', 'customer_accounts', 'documents', 'purchasing'],
    cartons: {
      WS01: { pieces: 24 }, WS02: { pieces: 24 }, WS03: { pieces: 25 }, WS04: { pieces: 20 },
      WS05: { pieces: 12 }, WS06: { pieces: 20 }, WS08: { pieces: 25 },
    },
    priceLists: [
      {
        name: 'Retail',
        prices: {
          WS01: { piece: 1000, carton: 23000 }, WS02: { piece: 700, carton: 16000 }, WS03: { piece: 4500, carton: 110000 },
          WS04: { piece: 3800, carton: 74000 }, WS05: { piece: 8000, carton: 94000 }, WS06: { piece: 4800, carton: 94000 },
          WS07: { piece: 22000 }, WS08: { piece: 800, carton: 19000 },
        },
      },
      {
        name: 'Wholesale',
        prices: {
          WS01: { piece: 900, carton: 20000 }, WS02: { piece: 600, carton: 13000 }, WS03: { piece: 4200, carton: 100000 },
          WS04: { piece: 3500, carton: 66000 }, WS05: { piece: 7400, carton: 86000 }, WS06: { piece: 4500, carton: 88000 },
          WS07: { piece: 20500 }, WS08: { piece: 700, carton: 16000 },
        },
      },
    ],
    groups: [
      { name: 'Shops and kiosks', priceList: 'Wholesale' },
      { name: 'Walk-in buyers', priceList: 'Retail' },
    ],
    accounts: [
      { name: 'Kato General Store', contact: '+256700000032', group: 'Shops and kiosks', limit: 2_000_000, termsDays: 30, owes: [{ daysAgo: 52, code: 'WS03', cartons: 4 }, { daysAgo: 12, code: 'WS01', cartons: 10 }] },
      { name: 'Hilltop Mini Market', contact: '+256700000033', group: 'Shops and kiosks', limit: 1_000_000, termsDays: 14, owes: [{ daysAgo: 75, code: 'WS06', cartons: 2 }, { daysAgo: 20, code: 'WS05', cartons: 3 }] },
      { name: 'Sunrise Kiosk', contact: '+256700000034', group: 'Shops and kiosks', limit: 300_000, termsDays: 7, owes: [{ daysAgo: 3, code: 'WS01', cartons: 12 }] },
      { name: 'Greenhill Primary School', contact: '+256700000035', limit: 3_000_000, termsDays: 30, owes: [] },
    ],
    moreSuppliers: ['Valley Foods Distributors', 'Swift Clearing and Forwarding'],
    orders: [
      // Soda and water on their way: the receive goods video takes in part of it.
      { supplier: 'Lakeside Beverages', lines: [{ code: 'WS01', cartons: 40, cartonCost: 16800 }, { code: 'WS02', cartons: 20, cartonCost: 9600 }], stage: 'sent', daysAgo: 2 },
      // Sugar and oil delivered, its invoice not in yet: the supplier invoice and landed cost videos use it.
      { supplier: 'Valley Foods Distributors', lines: [{ code: 'WS06', cartons: 20, cartonCost: 80000 }, { code: 'WS05', cartons: 10, cartonCost: 78000 }], stage: 'received', daysAgo: 4, deliveryRef: 'DN 4471' },
      // Soap delivered and billed: the supplier credit note video returns some of it.
      { supplier: 'Eastern Soap Industries', lines: [{ code: 'WS03', cartons: 12, cartonCost: 95000 }, { code: 'WS04', cartons: 10, cartonCost: 60000 }], stage: 'billed', daysAgo: 6, deliveryRef: 'DN 2093', invoiceRef: 'INV 2093' },
    ],
  },
};
