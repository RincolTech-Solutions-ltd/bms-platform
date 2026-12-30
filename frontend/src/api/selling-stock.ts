import { api } from './client';
import { retailMockEnabled, unwrap } from './retail';
import type { components } from './schema';

// Issue #1289 (ADR-203): the items that did not sell lately at a branch, and the suggested minimums of the items that did.
// The low stock badge counts only items that sold within the business's selling window (30 days unless the owner chose), so
// these two lists are where the rest goes: the quiet items to hide or retire, and a minimum of about a week of sales for each
// selling item, never over a level the owner typed himself.

export type QuietItems = components['schemas']['RetailQuietItems'];
export type QuietItem = components['schemas']['RetailQuietItem'];
export type MinimumSuggestions = components['schemas']['RetailMinimumSuggestions'];
export type MinimumSuggestion = components['schemas']['RetailMinimumSuggestion'];
export type AcceptedMinimums = components['schemas']['AcceptRetailMinimumsResult'];

// Statically false in a build without VITE_RETAIL_MOCK, as in retail.ts: the made-up shop of the help videos and of development.
const practice = import.meta.env.VITE_RETAIL_MOCK && retailMockEnabled() ? import('./retail-parts-mock') : null;

export const sellingStockApi = {
  /** hidden: the items hidden from the list at this branch instead. */
  async quiet(branchId: string, hidden = false): Promise<QuietItems> {
    if (practice) return (await practice).quietItems(branchId);
    return unwrap(await api.GET('/api/v1/retail/stock/not-selling', { params: { query: { branch_id: branchId, hidden: hidden || undefined } } }));
  },

  /** Keeps the item off the list at the branch until it sells there again. */
  async hide(branchId: string, productId: string): Promise<void> {
    const result = await api.POST('/api/v1/retail/stock/not-selling/hide', { body: { branch_id: branchId, product_id: productId } });
    // 204 has no body, so unwrap is only for the refusal.
    if (!result.response.ok) unwrap(result);
  },

  /** Puts a hidden item back on the list at the branch. */
  async unhide(branchId: string, productId: string): Promise<void> {
    const result = await api.POST('/api/v1/retail/stock/not-selling/unhide', { body: { branch_id: branchId, product_id: productId } });
    // 204 has no body, so unwrap is only for the refusal.
    if (!result.response.ok) unwrap(result);
  },

  async suggestions(branchId: string): Promise<MinimumSuggestions> {
    if (practice) return (await practice).minimumSuggestions(branchId);
    return unwrap(await api.GET('/api/v1/retail/stock/minimum-suggestions', { params: { query: { branch_id: branchId } } }));
  },

  /** Saves suggested minimums as the branch's own levels; a level the owner set is skipped by the server. */
  async accept(branchId: string, items: { product_id: string; min_qty: string }[]): Promise<AcceptedMinimums> {
    return unwrap(
      await api.POST('/api/v1/retail/stock/minimum-suggestions/accept', {
        body: { branch_id: branchId, items } as never,
      }),
    );
  },
};
