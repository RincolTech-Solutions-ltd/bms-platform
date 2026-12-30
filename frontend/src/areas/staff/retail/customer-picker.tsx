import { useQueryClient } from '@tanstack/react-query';
import { useContext, useRef, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { retail, type Customer } from '../../../api/retail';
import { AddByName } from '../../../app/ui/EmptyChoice';
import { PickerWithAdd } from '../../../app/ui/PickerWithAdd';
import { useStaff } from '../context';
import { newIdempotencyKey } from './idempotency';
import { canUse } from './permissions';
import type { NewCustomer } from './sale-state';
import { ScreenToast } from './toast';

// A customer chosen from the list on a sale, an order or a quotation (issue #688): the list ends with "+ Add a customer" for
// whoever may add customers (the Customers screen's permission), which adds one by name in a sheet over the form and chooses
// it, so the sale, order or quotation keeps everything typed. Its phone and terms are set later on the customer's own page.

const CUSTOMERS = ['retail', 'customers'];

/** The temporary ids of the customers added from one form. */
export interface NewCustomers {
  /** The id this name goes under, the same one until it is answered. */
  refFor: (name: string) => string;
  /** The customer is there: the same name added after this is another person. */
  made: (name: string) => void;
}

/**
 * Issue #1756: a customer whose save got no answer is made once however often it is sent. Its temporary id is kept in the form's own
 * draft, so it is the same one after the sheet was closed, the network went or the app was opened again.
 */
export function useNewCustomers<D extends { newCustomers?: NewCustomer[] }>(draft: D, setDraft: Dispatch<SetStateAction<D>>): NewCustomers {
  const now = useRef(draft.newCustomers ?? []);
  now.current = draft.newCustomers ?? [];
  const put = (next: NewCustomer[]) => {
    now.current = next;
    setDraft((d) => ({ ...d, newCustomers: next.length > 0 ? next : undefined }));
  };
  return {
    refFor: (name) => {
      const sent = now.current.find((c) => c.name === name);
      if (sent) return sent.ref;
      const ref = newIdempotencyKey();
      put([...now.current, { name, ref }]);
      return ref;
    },
    made: (name) => {
      if (now.current.some((c) => c.name === name)) put(now.current.filter((c) => c.name !== name));
    },
  };
}

export function CustomerPicker({ id, label, placeholder, customers, value, onChange, hint, quietWhenEmpty = false, onTyped, newCustomers, onMade }: {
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
  /** The add was answered, also when this picker has gone meanwhile: the name that was sent, and the customer (issue #1756). */
  onMade?: (name: string, customer: Customer) => void;
  /**
   * The customer is optional and a typed name is enough (an order, a quotation): with no customers the select offers only
   * "+ Add a customer", never the empty line, and with no way to add one the field is left out, as before #688. It is never
   * marked needed, so Save never goes to it.
   */
  quietWhenEmpty?: boolean;
}) {
  const { me } = useStaff();
  const queryClient = useQueryClient();
  const screenToast = useContext(ScreenToast);
  const canAdd = canUse(me, 'buyers');
  const sentName = useRef('');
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
      onClosed={() => onTyped?.('')}
      loading={customers.data === undefined}
      load={customers}
      empty="No customers yet."
      ask="Ask the owner to add your customers first."
      form={(done, cancel) => (
        <AddByName
          id={`${id}-add`}
          onCancel={cancel}
          add={{
            label: 'Add a customer',
            name: 'Name of the new customer',
            send: 'Add customer',
            maxLength: 200,
            onTyped,
            create: (name) => {
              sentName.current = name;
              return retail.createCustomer({ name, client_ref: newCustomers.refFor(name) });
            },
            onAdded: (c: Customer) => {
              newCustomers.made(sentName.current);
              onMade?.(sentName.current, c);
              queryClient.setQueryData<Customer[]>(CUSTOMERS, (was) => was && [...was.filter((x) => x.id !== c.id), c]);
              void queryClient.invalidateQueries({ queryKey: CUSTOMERS });
              screenToast?.(`Added the customer ${c.name ?? ''}.`, 'success');
              done({ value: c.id ?? '', label: c.name ?? '' });
            },
          }}
        />
      )}
    />
  );
}
