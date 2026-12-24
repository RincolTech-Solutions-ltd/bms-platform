import { EmptyState, NoAccess } from '../../../app/ui/EmptyState';
import { useStaff } from '../context';
import { loanStatusWords } from './loan-state';
import { stepPassed, type ApplicationStep } from './permissions';

/** A step of an application that does not open: past or before its time, in the loan's own status, or no right to take it (issue #1412). */
export function StepRefused({ loan, step, what }: { loan: { id?: string; status?: string; branch_id?: string; created_by?: string }; step: ApplicationStep; what: string }) {
  const { me } = useStaff();
  if (!stepPassed(me, loan, step)) return <NoAccess what={what} />;
  return <EmptyState text={`You cannot ${what} now. Its status is: ${loanStatusWords(loan.status)}.`} action={{ label: 'Open the loan', to: `/staff/lending/loans/${loan.id ?? ''}` }} />;
}
