import { api } from './client';
import { RetailError, unwrap } from './retail';
import type { components } from './schema';

// The credit collector (issue #1151, ADR-179, FR-RET-126), typed by the generated schema: who to chase first, the reminder our
// code writes from the buyer's records, the buyer's yes or stop, reminders sent from the owner's own phone and promises to pay.
// Every route is the owner's (retail.credit.manage).

type S = components['schemas'];

export type Collector = S['RetailCreditCollector'];
export type CollectorBuyer = S['RetailCollectorBuyer'];
export type CollectorPromise = S['RetailCollectorPromise'];
export type CollectorDraft = S['RetailCollectorDraft'];
export type ReminderChannel = 'whatsapp' | 'sms';
export type ConsentHow = 'in_person' | 'on_the_phone' | 'in_writing';

export const creditCollector = {
  async list(): Promise<Collector> {
    return unwrap(await api.GET('/api/v1/retail/credit-collector'));
  },
  async draft(customerId: string): Promise<CollectorDraft> {
    return unwrap(await api.GET('/api/v1/retail/credit-collector/{customer_id}/draft', { params: { path: { customer_id: customerId } } }));
  },
  async consent(customerId: string, status: 'agreed' | 'stopped', how?: ConsentHow): Promise<S['RetailCollectorConsent']> {
    return unwrap(
      await api.PUT('/api/v1/retail/credit-collector/{customer_id}/consent', {
        params: { path: { customer_id: customerId } },
        body: how ? { status, how } : { status },
      }),
    );
  },
  async remind(customerId: string, channel: ReminderChannel): Promise<S['RetailCollectorReminder']> {
    return unwrap(
      await api.POST('/api/v1/retail/credit-collector/{customer_id}/reminders', {
        params: { path: { customer_id: customerId } },
        body: { channel },
      }),
    );
  },
  async promise(customerId: string, promisedOn: string, amountMinor: number): Promise<CollectorPromise> {
    return unwrap(
      await api.POST('/api/v1/retail/credit-collector/{customer_id}/promises', {
        params: { path: { customer_id: customerId } },
        body: { promised_on: promisedOn, amount_minor: amountMinor },
      }),
    );
  },
  /** 204 on success, so the body is not unwrapped. */
  async cancelPromise(customerId: string, promiseId: string): Promise<void> {
    const result = await api.POST('/api/v1/retail/credit-collector/{customer_id}/promises/{promise_id}/cancel', {
      params: { path: { customer_id: customerId, promise_id: promiseId } },
    });
    if (!result.response.ok) unwrap({ ...result, data: undefined });
  },
};

export { RetailError };
