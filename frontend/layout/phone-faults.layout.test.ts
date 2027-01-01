import react from '@vitejs/plugin-react';
import { chromium, type Browser, type Page } from 'playwright';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { helpCorpus } from '../vite.config';
import { heldDelivery, keptControls, keptOnShop, keptPlace, largeTextLines, ownRequests, profitRows, savedPurchase, savedSale, sentMessage, waitingOrder, wholeLines } from './phone-faults-checks';
import { SHOP_CAPS } from './shop-caps';

// Issues #1783 and #1795 (docs/ui-rules.md rules 15, 53 and 67), in the whole shop on the retail mock, on a phone of 320, 360 and 412: a long message stays
// between the edges of the screen, the title is clear of the top bar once a sale or a purchase is saved, and What my stock is worth stays
// where the person tapped. Its own server, as amounts-whole.layout.test.ts has: the mock is switched on when the modules load.

let browser: Browser;
let server: ViteDevServer;
const MOCK = { VITE_RETAIL_MOCK: '1', VITE_RETAIL_MOCK_CAPS: SHOP_CAPS.split(',').filter((c) => c !== 'price_lists').join(',') };

beforeAll(async () => {
  Object.assign(process.env, MOCK);
  server = await createServer({
    configFile: false,
    root: process.cwd(),
    cacheDir: 'node_modules/.vite-layout-faults',
    plugins: [react(), helpCorpus()],
    appType: 'mpa',
    logLevel: 'error',
    optimizeDeps: { entries: ['layout/every-page.html'] },
    server: { port: 0, host: '127.0.0.1' },
  });
  await server.listen();
  await server.environments.client.depsOptimizer?.scanProcessing;
  browser = await chromium.launch();
}, 120_000);

afterAll(async () => {
  await browser?.close();
  await server?.close();
  for (const key of Object.keys(MOCK)) delete process.env[key];
});

const CHECKS: [string, (page: Page, base: string, theme: string) => Promise<string[]>][] = [
  ['the message of an order just sent is said once, between the edges', sentMessage],
  ['an order that waits for approval says so where the person pressed, and when it is opened again', waitingOrder],
  ['a delivery that waits for its costs leaves room for the name of the supplier', heldDelivery],
  ['the title is clear of the bar after a sale is saved', savedSale],
  ['the title is clear of the bar after a purchase is saved', savedPurchase],
  ['Made so far stays where the person tapped', keptPlace],
  ['Made so far of one shop stays too, on the first tap', keptOnShop],
  ['Controls stays where the person tapped', keptControls],
  ['the lines of a sale and of an order are whole, the total beside the name', wholeLines],
  ['with larger text the price of a line stays with its quantity, and the arrow with the name', largeTextLines],
  ['a period of Made so far gives each figure a line of its own', profitRows],
  ['what somebody sent for approval is whole, one tap from the record', ownRequests],
];

describe.each([[320, 568], [360, 640], [412, 915]])('on a phone %i by %i', (width, height) => {
  describe.each(['light', 'dark'])('%s', (theme) => {
    it.each(CHECKS)('%s', async (_, check) => {
      const page = await browser.newPage({ viewport: { width, height }, hasTouch: true, isMobile: true });
      const wrong = await check(page, server.resolvedUrls?.local[0] ?? '', theme);
      await page.close();
      expect(wrong).toEqual([]);
    });
  });
});
