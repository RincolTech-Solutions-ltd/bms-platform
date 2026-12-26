import { isMoneyOwed, type OutboxItem } from './outbox';
import { readStep } from './read-order';
import type { SyncSnapshot } from './sync-engine';

// Money kept on this phone, against what the server last said is owed (ADR-152 decision 7). The one rule for every form that takes it off:
// a payment on a sale, a payment on an account, a repayment of an advance. A banking kept here is not in the cash to bank either (issue #1575).

const over = (item: OutboxItem): boolean => item.state === 'sent' || item.state === 'discarded' || item.state === 'failed';

/**
 * The entries kept on this phone and still to be sent. Not a refused one (it shows in the bar with Fix), and never one a form of this app
 * is still waiting on: that is the form's own request, which is on its way and not kept (review of #1550).
 */
export const keptEntries = (outbox: SyncSnapshot): OutboxItem[] => outbox.items.filter((i) => !over(i) && !outbox.formHeld?.includes(i.id));

/** A read as a query gives it: its answer, and when that came by the phone's clock. */
export interface Read { data: unknown; dataUpdatedAt: number }

/** `item` was sent, and `read` cannot know of it: it started before the answer to it came. */
function sentAfter(outbox: SyncSnapshot, item: OutboxItem, read: Read): boolean {
  if (item.state !== 'sent' || !isMoneyOwed(item) || read.data === undefined) return false;
  const sent = outbox.sentSteps?.[item.id];
  const started = readStep(read.data);
  if (sent !== undefined) return started === undefined || started < sent;
  // Sent before the app was opened, so every read of the server since then knows of it. A copy put back from the phone has no step
  // either: only then the clock decides.
  return started === undefined && item.sentAt !== undefined && read.dataUpdatedAt < item.sentAt;
}

/**
 * What comes off what was read: the entries kept, and those sent since that read started, which it cannot know of yet. Without it a debt
 * just paid would be offered again until it is read again.
 */
export function notInRead(outbox: SyncSnapshot, read: Read): OutboxItem[] {
  // Read before anything else, though not always used: React Query draws a screen again only for what it read, and a new answer with the
  // same figures changes this alone. Without it a sent payment would stay off after the read that knows of it.
  void read.dataUpdatedAt;
  return [...keptEntries(outbox), ...outbox.items.filter((i) => sentAfter(outbox, i, read))];
}

export const sumOf = (items: readonly OutboxItem[]): number => items.reduce((sum, i) => sum + i.totalMinor, 0);
