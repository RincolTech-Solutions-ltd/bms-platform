import { afterEach, describe, expect, it, vi } from 'vitest';

// Issue #1628: the wholesale prices saved on an item's own page go in the lists the phone keeps, from the server's answer, and change no
// stock figure. The real client runs, with a stand-in for the server. Invented ids and figures.

const { sent } = vi.hoisted(() => {
  const sent: string[] = [];
  const Base = globalThis.Request;
  globalThis.Request = class extends Base {
    constructor(input: RequestInfo | URL, init?: RequestInit) {
      super(typeof input === 'string' && input.startsWith('/') ? `http://localhost${input}` : input, init);
    }
  } as typeof Request;
  globalThis.fetch = (async (input: Request) => {
    sent.push(`${input.method} ${new URL(input.url).pathname}`);
    const refused = input.headers.get('Idempotency-Key') === 'refused';
    const body = refused ? { code: 'validation_failed', detail: 'Test' } : { price_list_id: 'w', price_list: 'Wholesale', prices: [{ product_id: 'p-1', unit_id: 'u-1', price_minor: 900 }] };
    return new Response(JSON.stringify(body), { status: refused ? 422 : 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return { sent };
});

const { retail } = await import('./retail');
const { onItemsSaved, onListsChanged } = await import('./saved-items');

const off: (() => void)[] = [];
afterEach(() => off.splice(0).forEach((stop) => stop()));

describe('the wholesale prices of an item saved on its own page', () => {
  it('are told to the lists on the phone as the server has them, and to no list of stock', async () => {
    const lists = vi.fn();
    const items = vi.fn();
    off.push(onListsChanged(lists), onItemsSaved(items));
    await retail.setWholesalePrices('p-1', { wholesale_prices: [{ price_minor: 900 }] }, 'saved');
    expect(sent).toEqual(['PUT /api/v1/retail/products/p-1/wholesale-prices']);
    expect(lists.mock.calls).toEqual([[{ prices: { price_list_id: 'w', price_list: 'Wholesale', prices: [{ product_id: 'p-1', unit_id: 'u-1', price_minor: 900 }] } }]]);
    expect(items).not.toHaveBeenCalled();
  });

  it('are told to nobody when they were refused', async () => {
    const lists = vi.fn();
    off.push(onListsChanged(lists));
    await expect(retail.setWholesalePrices('p-1', { wholesale_prices: [{ price_minor: 900 }] }, 'refused')).rejects.toThrow();
    expect(lists).not.toHaveBeenCalled();
  });
});
