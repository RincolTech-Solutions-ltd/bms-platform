// Issue #1756: a customer whose add was sent and not chosen yet, with the temporary id it goes under each time (ADR-153). They
// stand beside the forms and not in a form's draft, so a saved or cleared sale, another form and the app opened again all find
// them. Each person has their own on the phone. They go when the customer is chosen, a day after the last press, and at a sign-out.
//
// The one rule. The server's answer decides: a customer made now is chosen, and one it already had is asked about. It is not asked
// only when the same person pressed again: the name and phone stood untouched since the press that made the id, and the customer has
// that phone.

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

/** One press of Add, sent under `ref`. `mine`: this name and phone, as they stand in the form, made the id. */
export interface Press { ref: string; name: string; phone: string; mine: boolean }

/** This answer needs no question. */
export const isSure = (press: Press, customer: { contact?: string | null; replayed?: boolean }): boolean =>
  customer.replayed !== true || (press.mine && samePhone(press.phone, customer.contact));

export interface NewCustomers {
  /**
   * Add was pressed. The press that still stands untouched is the same one again. Otherwise an add of this name that waits goes under its
   * id, since the answer is then asked about; `offline` nobody can be asked, so only with the same phone. Otherwise the id is new.
   */
  press: (name: string, phone: string, offline?: boolean) => Press;
  /** The name or phone was typed in, another customer chosen, or the sheet, the sale or the screen left: no press stands any more. */
  touched: () => void;
  /** The form is as it was at this press: only then may its answer choose the customer, or ask. */
  stands: (press: Press) => boolean;
  /** The person has this customer now, or said it is another one: the id is used up. */
  settled: (ref: string) => void;
  /** Whether an answer that chose nothing is worth words: not once its customer was chosen, nor while a newer press waits under the same id. */
  isNews: (press: Press) => boolean;
}

/** `form` holds the press that stands in the open form. */
export function newCustomersOf(userId: string, newId: () => string, form: { press: Press | null } = { press: null }): NewCustomers {
  return {
    press: (name, phone, offline = false) => {
      const list = read(userId);
      const plain = plainPhone(phone);
      const same = list.filter((c) => c.name === name);
      const again = form.press?.name === name && samePhone(form.press.phone, phone) ? form.press : null;
      const sent = again ? undefined : same.find((c) => c.phone === plain && !(offline && plain === '')) ?? (offline ? undefined : same[0]);
      const press = again ?? { ref: sent?.ref ?? newId(), name, phone, mine: sent === undefined };
      const before = list.find((c) => c.ref === press.ref);
      const next = { name, phone: before && before.phone !== plain ? UNSURE : plain, ref: press.ref, at: Date.now() };
      write(userId, [...list.filter((c) => c.ref !== press.ref), next]);
      form.press = press;
      return press;
    },
    touched: () => { form.press = null; },
    stands: (press) => form.press === press,
    settled: (ref) => {
      if (form.press?.ref === ref) form.press = null;
      write(userId, read(userId).filter((c) => c.ref !== ref));
    },
    isNews: (press) => read(userId).some((c) => c.ref === press.ref) && (form.press === press || form.press?.ref !== press.ref),
  };
}
