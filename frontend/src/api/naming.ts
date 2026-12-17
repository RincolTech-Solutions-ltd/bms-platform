import { api } from './client';
import { RetailError, unwrap } from './retail';
import type { components } from './schema';

// Consistent names (issue #1207 slice 1, ADR-186, FR-RET-130, FR-AIA-12), typed by the generated schema: suggestions while a
// new category or item is named (the free checks, then the AI assistant only when they found nothing), and Tidy my names,
// the owner's review of the business's own names. Every suggestion is offered for a tap; nothing changes a name by itself.

type S = components['schemas'];

export type NamingSuggestion = S['RetailNamingSuggestion'];
export type NamingSuggestions = S['RetailNamingSuggestions'];
export type TidyRow = S['RetailTidyRow'];
export type TidyList = S['RetailTidyList'];
export type TidyBatch = S['RetailTidyBatch'];
export type TidyAction = S['RetailTidyAction'];
export type TidyApplied = S['RetailTidyApplied'];
export type NamingKind = 'category' | 'item';

export const naming = {
  async suggest(kind: NamingKind, name: string): Promise<NamingSuggestions> {
    return unwrap(await api.POST('/api/v1/retail/naming/suggestions', { body: { kind, name } }));
  },
  async tidy(): Promise<TidyList> {
    return unwrap(await api.GET('/api/v1/retail/naming/tidy'));
  },
  async batch(batch: number): Promise<TidyBatch> {
    return unwrap(await api.POST('/api/v1/retail/naming/tidy/batches', { body: { batch } }));
  },
  async apply(actions: TidyAction[]): Promise<TidyApplied[]> {
    return (unwrap(await api.POST('/api/v1/retail/naming/tidy/apply', { body: { actions } })).results ?? []);
  },
};

export { RetailError };
