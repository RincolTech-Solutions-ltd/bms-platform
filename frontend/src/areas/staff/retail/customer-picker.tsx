import { useQueryClient } from '@tanstack/react-query';
import { useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { retail, type Customer } from '../../../api/retail';
import { BusyButton } from '../../../app/ui/BusyButton';
import { AddByName } from '../../../app/ui/EmptyChoice';
import { PickerWithAdd, type Picked } from '../../../app/ui/PickerWithAdd';
import { useStaff } from '../context';
import { newIdempotencyKey } from './idempotency';
import { canUse } from './permissions';
import { ScreenToast, useSayDone } from './toast';
import { Problem } from './ui';
import { newCustomersOf, samePhone, type NewCustomers } from './unanswered-customers';

// A customer chosen from the list on a sale, an order or a quotation (issue #688): the list ends with "+ Add a customer" for
// whoever may add customers (the Customers screen's permission), which adds one by name in a sheet over the form and chooses
// it, so the sale, order or quotation keeps everything typed. Its phone and terms are set later on the customer's own page.

const CUSTOMERS = ['retail', 'customers'];

/**
 * The temporary ids of the customers this person added that are not answered yet (issue #1756), for the form of `formKey`. A form that
 * goes on to the next sale has a new key, and what it sent before is then of an earlier one.
 */
export function useNewCustomers(formKey: string): NewCustomers {
  const { me } = useStaff();
  const userId = me.user_id ?? '';
  const form = useRef({ key: formKey, ours: new Set<string>() });
  if (form.current.key !== formKey) form.current = { key: formKey, ours: new Set() };
  return useMemo(() => newCustomersOf(userId, newIdempotencyKey, () => form.current.ours), [userId]);
}

/** A number stays on one line; other words a person typed as the contact may break. */
const Contact = ({ text }: { text: string }) => (/^[+\d\s()-]{1,20}$/.test(text) ? <span className="one-line">{text}</span> : <>{text}</>);

/**
 * The server answered with the customer of an earlier add (issue #1756): its phone is not the one typed, or the add was of an earlier form.
 * It may be the same person or another one of that name, so the person decides. `typed`: the phone typed, or empty.
 */
export function CustomerFound({ customer, typed, onUse, onAnother }: { customer: Customer; typed: string; onUse: () => void; onAnother: () => unknown }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const box = useRef<HTMLDivElement>(null);
  // The button that was pressed is gone: the question has the focus in its place.
  useEffect(() => box.current?.focus(), []);
  const another = async () => {
    // toast-exempt: said elsewhere: the add behind onAnother says the customer was added
    setBusy(true);
    setError(null);
    try {
      await onAnother();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div ref={box} tabIndex={-1} role="alert" className="alert alert-warning customer-found" data-testid="customer-found">
      <p>Already in your customers: {customer.name}, {customer.contact ? <Contact text={customer.contact} /> : 'no phone'}.</p>
      <p>You typed {typed === '' ? 'no phone' : <Contact text={typed} />}. Is it the same person?</p>
      {typed !== '' && !samePhone(typed, customer.contact) && (
        <p>If you use this customer, {customer.contact ? <>the number <Contact text={customer.contact} /> stays</> : 'there is still no phone'}.</p>
      )}
      <Problem error={error} />
      <div className="cluster">
        <button type="button" className="rt-primary" onClick={() => { if (!busy) onUse(); }}>Use this customer</button>
        <BusyButton type="button" busy={busy} onClick={() => void another()}>Add another customer</BusyButton>
      </div>
    </div>
  );
}

/** An answer with the add it belongs to. */
interface Answer { customer: Customer; name: string; ref: string }

export function CustomerPicker({ id, label, placeholder, customers, value, onChange, hint, quietWhenEmpty = false, onTyped, newCustomers, onLate }: {
  id: string;
  label: ReactNode;
  /** The empty first choice, such as "No customer". */
  placeholder: string;
  /** The read of the customers. */
  customers: { data?: Customer[]; isError: boolean; refetch: () => unknown };
  value: string;
  onChange: (customerId: string) => void;
  hint?: ReactNode;
  /** The name typed in the open add sheet, empty once the person closes it: Sell keeps it when the network goes (issue #1746). */
  onTyped?: (name: string) => void;
  /** Of the form this picker is in. */
  newCustomers: NewCustomers;
  /**
   * The answer came after its sheet was closed or this picker has gone: the name that was sent, and the customer. True when the form took
   * the customer for a name it still holds; otherwise the customer is only in the list (issue #1756).
   */
  onLate?: (name: string, customer: Customer) => boolean;
  /**
   * The customer is optional and a typed name is enough (an order, a quotation): with no customers the select offers only
   * "+ Add a customer", never the empty line, and with no way to add one the field is left out, as before #688. It is never
   * marked needed, so Save never goes to it.
   */
  quietWhenEmpty?: boolean;
}) {
  const { me } = useStaff();
  const queryClient = useQueryClient();
  // The screen's own toast, or the app's where the screen gives none (Sell, orders, quotations).
  const appToast = useSayDone();
  const screenToast = useContext(ScreenToast) ?? ((text: string) => appToast(text));
  const canAdd = canUse(me, 'buyers');
  // The add the open sheet sent last: only its answer may choose a customer (issue #1756).
  const sent = useRef<string | null>(null);
  const [found, setFound] = useState<Answer | null>(null);
  useEffect(() => () => { sent.current = null; }, []);
  const create = async (name: string): Promise<Answer> => {
    const ref = newCustomers.refFor(name, '');
    sent.current = ref;
    return { customer: await retail.createCustomer({ name, client_ref: ref }), name, ref };
  };
  const listed = ({ customer: c, ref }: Answer) => {
    newCustomers.made(ref);
    queryClient.setQueryData<Customer[]>(CUSTOMERS, (was) => was && [...was.filter((x) => x.id !== c.id), c]);
    void queryClient.invalidateQueries({ queryKey: CUSTOMERS });
  };
  // Closes the sheet as it stands and chooses: an add sent again from a sheet opened again may be answered by its first send.
  const doneNow = useRef<(row: Picked) => boolean>(() => false);
  const choose = (answer: Answer, said = 'Added') => {
    const { customer: c } = answer;
    listed(answer);
    screenToast(`${said} the customer ${c.name ?? ''}.`, 'success');
    doneNow.current({ value: c.id ?? '', label: c.name ?? '' });
  };
  const answered = (answer: Answer) => {
    const { customer: c, name, ref } = answer;
    // No phone is typed here, so one in the answer is of a customer added before. So may be any answer to an id of an earlier form.
    const certain = newCustomers.isOurs(ref) && samePhone('', c.contact);
    if (sent.current === ref) {
      if (certain) choose(answer);
      else setFound(answer);
      return;
    }
    // Answered or kept offline already, by the same add sent again.
    const waited = newCustomers.waits(ref);
    listed(answer);
    if (!waited) return;
    const taken = certain && onLate?.(name, c) === true;
    screenToast(taken ? `Added the customer ${c.name ?? ''}.` : `${c.name ?? ''} is now in your customers, but not chosen here.`, taken ? 'success' : 'info');
  };
  if (quietWhenEmpty && !canAdd && customers.data !== undefined && customers.data.length === 0) return null;
  return (
    <PickerWithAdd
      id={id}
      label={label}
      thing="customer"
      options={(customers.data ?? []).map((c) => ({ value: c.id ?? '', label: c.name ?? '' }))}
      value={value}
      onChange={onChange}
      placeholder={placeholder}
      canAdd={canAdd}
      addOnlyWhenEmpty={quietWhenEmpty}
      hint={hint}
      onClosed={() => { sent.current = null; setFound(null); onTyped?.(''); }}
      loading={customers.data === undefined}
      load={customers}
      empty="No customers yet."
      ask="Ask the owner to add your customers first."
      form={(done, cancel) => {
        doneNow.current = done;
        return found ? (
        <CustomerFound
          customer={found.customer}
          typed=""
          onUse={() => choose(found, 'Chose')}
          onAnother={async () => {
            newCustomers.made(found.ref);
            answered(await create(found.name));
          }}
        />
      ) : (
        <AddByName
          id={`${id}-add`}
          onCancel={cancel}
          add={{
            label: 'Add a customer',
            name: 'Name of the new customer',
            send: 'Add customer',
            maxLength: 200,
            onTyped,
            create,
            onAdded: answered,
          }}
        />
      );
      }}
    />
  );
}
