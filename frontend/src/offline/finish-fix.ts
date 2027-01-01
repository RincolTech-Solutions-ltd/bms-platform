import { useEffect } from 'react';
import { useOptionalStaff } from '../areas/staff/context';
import { whatItIs } from '../areas/staff/retail/entry-nouns';
import { dropHeldDraft, halfFixed, sayRestored } from '../areas/staff/retail/idempotency';
import { useSayDone } from '../areas/staff/retail/toast';
import { formIsOfShop } from './entry-state';
import { useOffline, useOutbox, type Offline } from './offline-context';
import { mayBeRecorded, type OutboxItem } from './outbox';

// Issue #1824: Fix of a refused entry keeps its draft in the tab and then takes the entry off the phone. An app that closed between the two left it in both
// places, where it could be recorded twice. So the next start finishes what Fix began, or leaves the entry in the list and the form empty.

/** Being finished now: the bar may be drawn again meanwhile. */
const atWork = new Set<string>();

/** The entry when it is off the phone now and its form has it; undefined when nothing is to be said. */
async function finish({ engine }: Offline, name: string, id: string, shop: string | null | undefined): Promise<OutboxItem | undefined> {
  await engine.load();
  const item = engine.snapshot().items.find((i) => i.id === id);
  if (!item) {
    // It was off the phone already, so the draft is all there is of it. What was discarded in another tab is not wanted any more. An entry that Fix took off has
    // its sign; with none at all something else became of it, maybe it was sent, so the form asks to look first.
    const how = await engine.settledAs(id);
    if (how === 'discarded') dropHeldDraft(name);
    else sayRestored(name, how === undefined);
    return undefined;
  }
  // The form of another shop is not seen from here: in the list the entry says which shop it is of, and Fix goes there.
  // Fix is not offered for one that may be recorded: another tab sent it again meanwhile and had no answer. Under a new key it could be recorded twice.
  const mayGo = item.state === 'failed' && !mayBeRecorded(item) && !(formIsOfShop(item) && shop !== undefined && shop !== item.branchId);
  const back = mayGo ? await engine.takeBack(id, 'fixed').catch(() => undefined) : undefined;
  if (back) sayRestored(name);
  else dropHeldDraft(name);
  return back;
}

/** Finishes what Fix began before the app closed. Once for the app, in its bar. */
export function useFinishFix(): void {
  const offline = useOffline();
  const staff = useOptionalStaff();
  // No shop in use is another one too.
  const shop = staff === null ? undefined : staff.branch;
  const items = useOutbox().items;
  const say = useSayDone();
  useEffect(() => {
    if (!offline) return;
    for (const { name, id } of halfFixed().filter((h) => !atWork.has(h.name))) {
      atWork.add(name);
      // A phone that cannot be read now is asked again when the list changes; until then the entry is in no form.
      void finish(offline, name, id, shop)
        .then((item) => { if (item) say(`${whatItIs(item)} that you were fixing is in its form. It is not saved yet.`, undefined, 'info'); }, () => undefined)
        .finally(() => atWork.delete(name));
    }
  }, [offline, shop, items, say]);
}
