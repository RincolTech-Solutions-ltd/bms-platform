import { useEffect } from 'react';
import { useAddress } from './screen-link';

// A form whose record is in the query of its address (ADR-239), where the record can also be chosen in the form itself: a supplier, an
// advance. Choosing it there is going to that record's page: the address names it, so a reload opens the same form, with the same draft
// and key, and never another one's.

/** The field to put the cursor back in once the page is drawn anew for the record chosen in it. */
let focusOn: string | null = null;

/**
 * Puts the record chosen in the form into the address, in place of this step: `name` is what the address
 * calls it, `field` the id of the field it was chosen in. An empty id leaves the address with none. Null outside a router (a test drawing
 * the form alone), where the choice stays in the form.
 */
export function useRecordAddress(to: string, name: string, field?: string): ((id: string) => void) | null {
  const { routed, go } = useAddress();
  useEffect(() => {
    if (focusOn === null || focusOn !== field) return;
    focusOn = null;
    document.getElementById(field)?.focus({ preventScroll: true });
  }, [field]);
  if (!routed) return null;
  return (id) => {
    focusOn = field ?? null;
    go(to, id ? { [name]: id } : {}, true);
  };
}
