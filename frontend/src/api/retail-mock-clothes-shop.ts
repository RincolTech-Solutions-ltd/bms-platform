// FABRICATED: the clothes and bedding shop of the how-to videos and the walkthrough tests (walkthrough suite slice 1, issue #1198,
// ADR-185). Every name, item, price and phone number here is invented; nothing comes from a real business. It is the kind of shop
// that sells baby clothes, clothes and bedding, most of it in sizes and colours: the retail mock (VITE_RETAIL_MOCK) uses it in place
// of its own test data when VITE_RETAIL_MOCK_SEED is "clothes-shop", which only the video recorder and the walkthrough tests set
// (src/help/videos). A production build never holds the mock, so it never holds this file either. Its pictures are flat drawings
// made in code (src/help/videos/pictures.mjs), never a real photo. The names a viewer reads are plain shop names (ADR-183).

import type { DemoShopSeed } from './retail-mock-demo-shop';

/** Pieces at the shop and the store of the sizes and colours that are running out, by "size|colour"; the rest have plenty. */
const RUNNING_OUT: Record<string, [number, number]> = {
  '0-3m|Pink': [2, 0],
  '3-6m|White': [1, 4],
  '6-12m|Blue': [0, 6],
  'M|Black': [3, 0],
  'XL|Red': [0, 0],
  '6-7y|White': [4, 10],
  '6x6|Cream': [1, 0],
};

/** Plenty of a size and colour: between 12 and 30 at the shop, and a few more at the store. */
const plenty = (i: number): [number, number] => [12 + ((i * 7) % 19), 6 + ((i * 5) % 11)];
const stock = (size: string | undefined, colour: string | undefined, i: number): [number, number] => RUNNING_OUT[`${size ?? ''}|${colour ?? ''}`] ?? plenty(i);

export const CLOTHES_SHOP: DemoShopSeed = {
  fabricated: true,
  business: 'Sunbird Kids and Home',
  branches: [
    { code: 'MS', name: 'Main Shop', is_head_office: true },
    { code: 'ST', name: 'Back Store', is_head_office: false, sells_goods: false },
  ],
  owner: 'Amina Owner',
  seller: 'Sam Seller',
  categories: ['Baby clothes', 'Clothes', 'School uniforms', 'Bedding'],
  // The items with one size (the mock's few past sales use the first six): code, category, name, unit, buying price and selling price in UGX.
  products: [
    ['CS01', 'Baby clothes', 'Baby blanket', 'piece', 15000, 25000],
    ['CS02', 'Baby clothes', 'Baby socks 3 pairs', 'piece', 4000, 7000],
    ['CS03', 'Bedding', 'Duvet 6x6', 'piece', 90000, 140000],
    ['CS04', 'Bedding', 'Pillowcase pair', 'piece', 8000, 15000],
    ['CS05', 'Baby clothes', 'Baby hat', 'piece', 3000, 6000],
    ['CS06', 'Bedding', 'Bath towel', 'piece', 12000, 20000],
  ],
  stock: { CS01: [14, 20], CS02: [30, 40], CS03: [6, 4], CS04: [25, 30], CS05: [20, 15], CS06: [18, 12] },
  photos: {
    CS01: { kind: 'blanket', colour: 'Cream' },
    CS03: { kind: 'duvet', colour: 'White' },
    CS04: { kind: 'pillowcase', colour: 'Blue' },
  },
  families: [
    { category: 'Baby clothes', name: 'Baby bodysuit', unit: 'piece', costMinor: 6000, sellMinor: 10000, sizes: ['0-3m', '3-6m', '6-12m'], colours: ['White', 'Pink', 'Blue'], stock, picture: { kind: 'bodysuit', colour: 'White', eachColour: true } },
    { category: 'Clothes', name: 'T-shirt', unit: 'piece', costMinor: 9000, sellMinor: 15000, sizes: ['S', 'M', 'L', 'XL'], colours: ['White', 'Black', 'Red'], stock, picture: { kind: 'tshirt', colour: 'White', eachColour: true } },
    { category: 'Clothes', name: 'Girls dress', unit: 'piece', costMinor: 18000, sellMinor: 30000, sizes: ['2-3y', '4-5y', '6-7y'], colours: ['Yellow', 'Pink'], stock, picture: { kind: 'dress', colour: 'Yellow', eachColour: true } },
    { category: 'School uniforms', name: 'School shirt', unit: 'piece', costMinor: 12000, sellMinor: 20000, sizes: ['6-7y', '8-9y', '10-11y', '12-13y'], colours: ['White'], stock, picture: { kind: 'shirt', colour: 'White' } },
    { category: 'Bedding', name: 'Bed sheet', unit: 'piece', costMinor: 30000, sellMinor: 45000, sizes: ['4x6', '5x6', '6x6'], colours: ['White', 'Blue', 'Cream'], stock, picture: { kind: 'sheet', colour: 'Blue', eachColour: true } },
  ],
  customers: [{ name: 'Walk-in Customer 01', contact: '+256700000012' }],
  suppliers: ['Bluebird Textiles', 'Greenleaf Garments'],
};
