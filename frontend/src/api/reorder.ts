import { api } from './client';
import { unwrap } from './retail';
import type { components } from './schema';

// The reorder brain (issue #1150, ADR-177): the items that run out before the next delivery, one tap that makes a draft order
// per supplier and shop, a supplier's lead days, and an order's PDF to share on WhatsApp. Its own module, as evening.ts is, so
// the fabricated retail mock needs no copy of it.

type S = components['schemas'];

export type Reorder = S['RetailReorder'];
export type ReorderSupplier = S['RetailReorderSupplier'];
export type ReorderLine = S['RetailReorderLine'];
export type ReorderBuildLine = S['RetailReorderBuildLine'];
export type ReorderBuilt = S['RetailReorderBuilt'];
export type ReorderLeadDays = S['RetailSupplierLeadDays'];
export type ReorderLeadDaysList = S['RetailSupplierLeadDaysList'];

export const reorder = {
  async plan(branchId?: string): Promise<Reorder> {
    return unwrap(await api.GET('/api/v1/retail/reorder', { params: { query: { branch_id: branchId } } }));
  },

  /** One draft order per supplier and shop; all or none. */
  async build(lines: ReorderBuildLine[], key: string): Promise<ReorderBuilt> {
    return unwrap(await api.POST('/api/v1/retail/reorder/orders', { params: { header: { 'Idempotency-Key': key } }, body: { lines } }));
  },

  /** Every supplier in use with their lead days, for the Delivery days list. */
  async leadDaysList(): Promise<ReorderLeadDaysList> {
    return unwrap(await api.GET('/api/v1/retail/reorder/suppliers'));
  },

  /** A supplier's lead days, read from the supplier itself, for the Delivery days page. */
  async leadDays(supplierId: string): Promise<ReorderLeadDays> {
    return unwrap(await api.GET('/api/v1/retail/reorder/suppliers/{supplier_id}', { params: { path: { supplier_id: supplierId } } }));
  },

  /** Sets a supplier's lead days, or clears them with null. */
  async setLeadDays(supplierId: string, leadDays: number | null): Promise<ReorderLeadDays> {
    return unwrap(await api.PUT('/api/v1/retail/reorder/suppliers/{supplier_id}', { params: { path: { supplier_id: supplierId } }, body: { lead_days: leadDays ?? undefined } }));
  },

  /** The order as a PDF, the file shared on WhatsApp. */
  async orderPdf(orderId: string): Promise<Blob> {
    const result = await api.GET('/api/v1/retail/purchase-orders/{order_id}/pdf', { params: { path: { order_id: orderId } }, parseAs: 'blob' });
    return unwrap(result as { data?: Blob; error?: unknown; response: Response });
  },
};
