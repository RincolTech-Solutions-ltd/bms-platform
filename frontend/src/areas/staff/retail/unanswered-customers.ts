import { newIdempotencyKey } from './idempotency';

// Issue #1756: a customer whose add was sent and not answered yet, with the temporary id it goes under each time (ADR-153). They
// stand beside the forms and not in a form's draft, so a saved or cleared sale, another form and the app opened again all find
// them. Each person has their own on the phone. They go when the add is answered, after a day, and at a sign-out.

interface Unanswered { name: string; phone: string; ref: string; at: number }

const PREFIX = 'bms-unanswered-customers:';
const KEPT_MS = 24 * 60 * 60_000;
/** The phone of an id that was sent with more than one: which of them the server has is not known, so it is nobody's typed phone. */
const UNSURE = '?';
/** What the phone's storage did not take: it lasts as long as the page. */
const onlyHere = new Map<string, Unanswered[]>();

/** One form for each way of writing a number, as the server finds them: 0772..., 772... and +256772... are the same nine digits. */
function plainPhone(phone: string | null | undefined): string {
  const digits = (phone ?? '').replace(/\D/g, '');
  return digits.length >= 9 ? digits.slice(-9) : (phone ?? '').replace(/\s/g, '').toLowerCase();
}
export const samePhone = (a: string | null | undefined, b: string | null | undefined): boolean => plainPhone(a) === plainPhone(b);

function read(userId: string): Unanswered[] {
  let list = onlyHere.get(userId);
  try {
    const kept = list ?? (JSON.parse(localStorage.getItem(PREFIX + userId) ?? 'null') as unknown);
    if (Array.isArray(kept)) list = kept as Unanswered[];
  } catch {
    // Unreadable or blocked storage: none is known.
  }
  const since = Date.now() - KEPT_MS;
  return (list ?? []).filter((c) => c.at > since);
}

function write(userId: string, list: Unanswered[]): void {
  try {
    if (list.length > 0) localStorage.setItem(PREFIX + userId, JSON.stringify(list));
    else localStorage.removeItem(PREFIX + userId);
    onlyHere.delete(userId);
  } catch {
    onlyHere.set(userId, list);
  }
}

/** At a sign-out: the names go from the phone with the session. */
export const forgetUnansweredCustomers = (userId: string | undefined): void => write(userId ?? '', []);

export interface NewCustomers {
  /**
   * The id to send this customer under: the one an add of the same name still waits under, or a new one. One sent with another phone is
   * taken too, since the person may be correcting it, and the answer then shows whose phone it has. `exact` leaves such a one alone, for
   * a customer kept offline, where there is no answer to ask about.
   */
  refFor: (name: string, phone: string, exact?: boolean) => string;
  /** This add was answered, and only this one. */
  made: (ref: string) => void;
  waits: (ref: string) => boolean;
}

export function newCustomersOf(userId: string): NewCustomers {
  return {
    refFor: (name, phone, exact = false) => {
      const list = read(userId);
      const plain = plainPhone(phone);
      const same = list.filter((c) => c.name === name);
      const sent = same.find((c) => c.phone === plain) ?? (exact ? undefined : same[0]);
      const next = sent ? { ...sent, phone: sent.phone === plain ? plain : UNSURE } : { name, phone: plain, ref: newIdempotencyKey(), at: Date.now() };
      write(userId, [...list.filter((c) => c.ref !== next.ref), next]);
      return next.ref;
    },
    made: (ref) => write(userId, read(userId).filter((c) => c.ref !== ref)),
    waits: (ref) => read(userId).some((c) => c.ref === ref),
  };
}
