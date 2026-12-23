import { QueryClient } from '@tanstack/react-query';
import { expect, it } from 'vitest';
import { asOfWords, stockInReads } from './saved-stock';

// What a shop held when the phone last read it (read-cache.ts keeps My stock's reads). Items and quantities are invented.

const at = (hhmm: string) => Date.parse(`2026-12-23T${hhmm}:00+03:00`);

it('takes the newest read of My stock that holds the item, for one shop or every shop, and never another shop\'s', () => {
  const client = new QueryClient();
  const put = (key: unknown[], data: unknown, time: string) => client.setQueryData(['retail', 'stock', ...key], data, { updatedAt: at(time) });
  const cache = client.getQueryCache();
  expect(stockInReads(cache, 'p1', 'b1')).toBeNull();
  put(['b1', '', ''], [{ product_id: 'p1', qty: '12.000' }], '10:30');
  put(['b2', '', ''], [{ product_id: 'p1', qty: '99.000' }], '11:00');
  expect(stockInReads(cache, 'p1', 'b1')).toEqual({ qty: '12.000', at: at('10:30') });
  put(['all', ''], { branches: [{ id: 'b1' }, { id: 'b3' }], items: [{ product_id: 'p1', balances: [{ branch_id: 'b1', qty: '9.000' }, { branch_id: 'b3', qty: '0' }] }] }, '10:45');
  expect(stockInReads(cache, 'p1', 'b1')).toEqual({ qty: '9.000', at: at('10:45') });
  expect(stockInReads(cache, 'p1', 'b3')).toEqual({ qty: '0', at: at('10:45') });
  // Not on the phone: an item no read holds, and a shop never read.
  expect(stockInReads(cache, 'p2', 'b1')).toBeNull();
  expect(stockInReads(cache, 'p1', 'b4')).toBeNull();
});

it('says the time first, then the day', () => {
  expect(asOfWords(at('10:30'), at('15:00'), 'Africa/Kampala')).toBe('10:30 today');
  expect(asOfWords(at('10:30') - 2 * 86_400_000, at('15:00'), 'Africa/Kampala')).toBe('10:30 on 21 Dec');
});
