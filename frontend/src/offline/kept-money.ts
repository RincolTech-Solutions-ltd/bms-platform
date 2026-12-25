import { isMoneyOwed, type OutboxItem } from './outbox';
import type { SyncSnapshot } from './sync-engine';

// Money kept on this phone, against what the server last said is owed (ADR-152 decision 7). The one rule for every form that takes it off:
// a payment on a sale, a payment on an account, a repayment of an advance.

const over = (item: OutboxItem): boolean => item.state === 'sent' || item.state === 'discarded' || item.state === 'failed';

/**
 * The entries kept on this phone and still to be sent. Not a refused one (it shows in the bar with Fix), and never one a form of this app
 * is still waiting on: that is the form's own request, which is on its way and not kept (review of #1550).
 */
export const keptEntries = (outbox: SyncSnapshot): OutboxItem[] => outbox.items.filter((i) => !over(i) && !outbox.formHeld?.includes(i.id));

/**
 * What comes off a balance read at `readAt` (the `dataUpdatedAt` of its query): the entries kept, and those sent since that read, which it
 * cannot know of yet. Without it a debt just paid would be offered again until the balance is read again.
 */
export const notInRead = (outbox: SyncSnapshot, readAt: number | undefined): OutboxItem[] => [
  ...keptEntries(outbox),
  ...outbox.items.filter((i) => i.state === 'sent' && isMoneyOwed(i) && readAt !== undefined && i.sentAt !== undefined && readAt < i.sentAt),
];

export const sumOf = (items: readonly OutboxItem[]): number => items.reduce((sum, i) => sum + i.totalMinor, 0);
