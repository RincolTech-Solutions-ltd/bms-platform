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
import { newCustomersOf, samePhone, type NewCustomers, type Press } from './unanswered-customers';

// A customer chosen from the list on a sale, an order or a quotation (issue #688): the list ends with "+ Add a customer" for
// whoever may add customers (the Customers screen's permission), which adds one by name in a sheet over the form and chooses
// it, so the sale, order or quotation keeps everything typed. Its phone and terms are set later on the customer's own page.

const CUSTOMERS = ['retail', 'customers'];

/** What this person's adds of customers go under (issue #1756), for the form of `formKey`: a form that goes on to the next sale has a new key. */
export function useNewCustomers(formKey: string): NewCustomers {
  const { me } = useStaff();
  const userId = me.user_id ?? '';
  const form = useRef<{ key: string; press: Press | null }>({ key: formKey, press: null });
  if (form.current.key !== formKey) Object.assign(form.current, { key: formKey, press: null });
  return useMemo(() => newCustomersOf(userId, newIdempotencyKey, form.current), [userId]);
}

/** A number stays on one line; other words a person typed as the contact may break. */
const Contact = ({ text }: { text: string }) => (/^[+\d\s()-]{1,20}$/.test(text) ? <span className="one-line">{text}</span> : <>{text}</>);

/**
 * The server already had a customer under this add's id (issue #1756). It may be the same person or another one of that name, so the
 * person decides. `typed`: the phone typed, or empty.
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

/** An answer with the press it belongs to. */
interface Answer { customer: Customer & { replayed?: boolean }; press: Press }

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
   * This picker went before the answer came, with the name standing in the form as it was sent. True when the form took the customer;
   * otherwise the customer is only in the list (issue #1756).
   */
  onLate?: (customer: Customer) => boolean;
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
  const screenToast = useContext(ScreenToast) ?? ((text: string, tone: 'success' | 'info') => appToast(text, undefined, tone));
  const canAdd = canUse(me, 'buyers');
  // As they are when an answer comes.
  const now = useRef({ here: true, value });
  now.current.value = value;
  useEffect(() => {
    now.current.here = true;
    return () => { now.current.here = false; };
  }, []);
  const [found, setFound] = useState<Answer | null>(null);
  const create = async (name: string): Promise<Answer> => {
    const press = newCustomers.press(name, '');
    return { customer: await retail.createCustomer({ name, client_ref: press.ref }), press };
  };
  const listed = (c: Customer) => {
    queryClient.setQueryData<Customer[]>(CUSTOMERS, (was) => was && [...was.filter((x) => x.id !== c.id), c]);
    void queryClient.invalidateQueries({ queryKey: CUSTOMERS });
  };
  const choose = ({ customer: c, press }: Answer, done: (row: Picked) => void, said = 'Added') => {
    newCustomers.settled(press.ref);
    listed(c);
    screenToast(`${said} the customer ${c.name ?? ''}.`, 'success');
    done({ value: c.id ?? '', label: c.name ?? '' });
  };
  const answered = (answer: Answer, done: (row: Picked) => void) => {
    const { customer: c, press } = answer;
    const sure = c.replayed !== true || press.mine;
    const { here, value: chosen } = now.current;
    const stands = newCustomers.stands(press);
    if (stands && here) {
      if (sure) choose(answer, done);
      else setFound(answer);
      return;
    }
    listed(c);
    if (stands && sure && onLate?.(c) === true) {
      newCustomers.settled(press.ref);
      screenToast(`Added the customer ${c.name ?? ''}.`, 'success');
    } else if (newCustomers.isNews(press) && chosen !== c.id) {
      screenToast(`${c.name ?? ''} is now in your customers${here ? ', but not chosen here' : ''}.`, 'info');
    }
  };
  if (quietWhenEmpty && !canAdd && customers.data !== undefined && customers.data.length === 0) return null;
  return (
    <PickerWithAdd
      id={id}
      label={label}
      thing="customer"
      options={(customers.data ?? []).map((c) => ({ value: c.id ?? '', label: c.name ?? '' }))}
      value={value}
      onChange={(customerId) => { newCustomers.touched(); onChange(customerId); }}
      placeholder={placeholder}
      canAdd={canAdd}
      addOnlyWhenEmpty={quietWhenEmpty}
      hint={hint}
      onClosed={() => { newCustomers.touched(); setFound(null); onTyped?.(''); }}
      loading={customers.data === undefined}
      load={customers}
      empty="No customers yet."
      ask="Ask the owner to add your customers first."
      form={(done, cancel) => found ? (
        <CustomerFound
          customer={found.customer}
          typed=""
          onUse={() => choose(found, done, 'Chose')}
          onAnother={async () => {
            newCustomers.settled(found.press.ref);
            answered(await create(found.press.name), done);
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
            onTyped: (name) => { newCustomers.touched(); onTyped?.(name); },
            create,
            onAdded: (answer: Answer) => answered(answer, done),
          }}
        />
      )}
    />
  );
}
