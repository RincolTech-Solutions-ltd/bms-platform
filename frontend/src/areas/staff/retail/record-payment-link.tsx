import { Link, useRouter } from '@tanstack/react-router';
import { useStaff } from '../context';
import { canTakePayments } from './permissions';

/**
 * Record payment, wherever a customer who owes is on screen (issue #1510): their row or sheet in Customers who owe, Collect credit, the
 * customer opened in Credit sales and their account. It opens the one page that takes a payment. Drawn only for a person who may take one
 * and while there is something to pay; nothing outside a router, as the other links of these pages.
 */
export function RecordPaymentLink({ customerId, name, owed, payable = true, main = false, tour }: { customerId: string | undefined; name: string | undefined; owed: number; /** False where the page knows that nothing of it can be paid by this person here. */ payable?: boolean; main?: boolean; tour?: string }) {
  const { me } = useStaff();
  const router = useRouter({ warn: false });
  if (!router || !customerId || owed <= 0 || !payable || !canTakePayments(me)) return null;
  return (
    <p data-tour={tour}>
      <Link className={main ? 'btn btn-primary' : 'btn'} to="/staff/retail/credit-sales/pay/$customerId" params={{ customerId }} aria-label={name ? `Record payment from ${name}` : undefined}>Record payment</Link>
    </p>
  );
}
