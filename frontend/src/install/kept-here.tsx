import { useOptionalStaff } from '../areas/staff/context';
import { KEPT_FORMS, keptKey, readKept } from '../areas/staff/lending/kept-form';
import { useOffline, useOutbox } from '../offline/offline-context';
import { waiting } from '../offline/outbox';

// What stays behind in this browser (issue #1520): an app on an iPhone's home screen keeps its own copy of everything, so sales not
// sent yet and an unfinished form are not in it. Said before the person changes over, never after.

/** The person's own unfinished member or loan application kept in this browser. */
export function keptFormHere(userId: string | undefined): boolean {
  if (!userId) return false;
  try {
    return KEPT_FORMS.some((form) => readKept(localStorage, keptKey(window.location.host, userId, form), (raw) => raw ?? {}) !== null);
  } catch {
    return false;
  }
}

const entries = (n: number) => (n === 1 ? '1 entry' : `${n} entries`);

export function KeptHere() {
  const me = useOptionalStaff()?.me;
  const others = useOffline()?.othersWaiting ?? 0;
  const mine = waiting(useOutbox().items).length;
  const form = keptFormHere(me?.user_id);
  if (mine === 0 && others === 0 && !form) return null;
  return (
    <div className="alert alert-warning alert-stack" data-testid="kept-here">
      <strong>First, finish what is in this browser</strong>
      {mine > 0 && (
        <span>{entries(mine)} not sent yet. The new app will not have {mine === 1 ? 'it' : 'them'}. Stay here with the internet on until {mine === 1 ? 'it is' : 'they are'} sent.</span>
      )}
      {form && <span>An unfinished form is kept here. The new app will not have it. Finish it here.</span>}
      {others > 0 && <span>{entries(others)} by another person not sent yet. That person signs in here to send {others === 1 ? 'it' : 'them'}.</span>}
    </div>
  );
}
