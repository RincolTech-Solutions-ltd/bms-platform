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
  const still = (list ?? []).filter((c) => c.at > since);
  // What is over leaves the phone as soon as it is seen, not only at the next add.
  if (list && still.length < list.length) write(userId, still);
  return still;
}

/** At the start of the app and every hour it stays open: every person's names and phones whose day is over go from the phone. */
export function sweepUnansweredCustomers(): void {
  try {
    Object.keys(localStorage).filter((key) => key.startsWith(PREFIX)).forEach((key) => read(key.slice(PREFIX.length)));
  } catch {
    // Blocked storage: nothing was kept there.
  }
}
const SWEEP_EVERY_MS = 60 * 60_000;
export function startSweepingCustomers(): void {
  sweepUnansweredCustomers();
  setInterval(sweepUnansweredCustomers, SWEEP_EVERY_MS);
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
   * taken too, since the person may be correcting it, and the answer then shows whose phone it has. `exact` is for a customer kept
   * offline, where nobody can be asked: it takes one sent with the same phone, and one with no phone only of this form.
   */
  refFor: (name: string, phone: string, exact?: boolean) => string;
  /** This add was answered, and only this one. */
  made: (ref: string) => void;
  waits: (ref: string) => boolean;
  /** This open form made the id. One of an earlier form or visit may be of another person of that name, so its answer is always asked about. */
  isOurs: (ref: string) => boolean;
}

/** `ours`: the ids made in the open form, as long as it is on the same sale, order or quotation. */
export function newCustomersOf(userId: string, newId: () => string, ours: () => Set<string> = ((own) => () => own)(new Set<string>())): NewCustomers {
  return {
    refFor: (name, phone, exact = false) => {
      const list = read(userId);
      const plain = plainPhone(phone);
      const same = list.filter((c) => c.name === name);
      const own = (c: Unanswered) => ours().has(c.ref);
      const alike = same.filter((c) => c.phone === plain);
      const sent = alike.find(own) ?? (exact ? (plain === '' ? undefined : alike[0]) : alike[0] ?? same.find(own) ?? same[0]);
      const next = sent ? { ...sent, phone: sent.phone === plain ? plain : UNSURE } : { name, phone: plain, ref: newId(), at: Date.now() };
      if (!sent) ours().add(next.ref);
      write(userId, [...list.filter((c) => c.ref !== next.ref), next]);
      return next.ref;
    },
    made: (ref) => write(userId, read(userId).filter((c) => c.ref !== ref)),
    waits: (ref) => read(userId).some((c) => c.ref === ref),
    isOurs: (ref) => ours().has(ref),
  };
}
