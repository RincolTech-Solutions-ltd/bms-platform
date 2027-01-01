import { useRouter } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import { RETAIL_CURRENCY } from '../api/retail';
import { businessToday, showDate } from '../api/business-day';
import { retailMessage } from '../api/retail-errors';
import { leaveOverlayStep } from '../app/back';
import { Answers } from '../app/ui/ActionBar';
import { Field } from '../app/ui/Field';
import { MoneyAmountInput } from '../app/ui/MoneyInput';
import { WORDS } from '../app/glossary';
import { Amounts } from '../components/Amounts';
import { exponentOf, formatMinor, parseMinor } from '../components/money';
import { useOptionalStaff } from '../areas/staff/context';
import { duplicateReasonOf } from '../areas/staff/retail/catalogue-names';
import { ReasonField, useChangeReasons } from '../areas/staff/retail/change-reasons';
import type { SettledHow } from './store';
import { BEING_CHANGED_WORDS, emptyForm, formHas, leaveAsItWas, leaveWords } from './being-changed';
import { beingSaved, draftInProgress, dropHeldDraft, formOpen, holdDraft, keepForFix, newIdempotencyKey, savesEnded, sayRestored } from '../areas/staff/retail/idempotency';
import { useSayDone } from '../areas/staff/retail/toast';
import { DAY_FIELDS, fixOf } from './entries';
import { useOffline, useOnline, useOutbox, type Offline } from './offline-context';
import { beingChanged, KEY_REUSED_CODE, RENAMED_KINDS, VERSION_CONFLICT, heldWords, mayBeRecorded, neverSent, newItemRef, refusedPayment, recordNoun, sinceWords, usedBy, waitsOnWords, type OutboxItem } from './outbox';
import { Reach } from './not-the-internet';

// The state of an entry kept on the phone that is not a sale (issue #812, ADR-067 decision 13), as the sync sheet and the
// form's Saved on this phone panel show it.

export { KEY_REUSED_CODE, mayBeRecorded };

/** Issue #1161 (ADR-174): the server's 403 for a new item from someone who may not see profit. The text of `CatalogueService` on the server. */
export const ADD_NEEDS_COST_CODE = 'add_item_needs_buying_prices';

/**
 * The server's amount and day of an entry, when they are not what the phone shows beside it (issue #1740). An entry sent again
 * late is answered with the record made the first time, and its maker sees what that is. The day is the one the entry names, else the day it
 * was made. Empty when they agree.
 */
export function serverHasWords(item: OutboxItem): string {
  const server = item.recorded?.server;
  if (item.state !== 'sent' || !server) return '';
  const amount = server.amountMinor !== undefined && item.totalMinor > 0 && server.amountMinor !== item.totalMinor ? formatMinor(server.amountMinor, RETAIL_CURRENCY) : '';
  const mine = DAY_FIELDS.map((f) => item.entry?.body[f]).find(Boolean) ?? businessToday(new Date(item.occurredAt));
  const day = server.day !== undefined && server.day !== mine ? showDate(server.day) : '';
  if (!amount && !day) return '';
  return ` The server has it${amount ? ` as ${amount}` : ''}${day ? ` on ${day}` : ''}.`;
}

/**
 * Said wherever Send again stands beside it. It holds for all the outbox keeps, however late: the same key goes, and each of these routes knows it for
 * good (ADR-249, whose table `entries.test.ts` reads for every kind).
 */
export const SEND_AGAIN_WORDS = 'This may already be recorded. Send again to check; it is never recorded twice.';
/** Fix or Discard came too late (issue #1741): the entry was on its way, so nothing here changed it. */
export const LATE_WORDS = 'It was already on its way, so it was not changed. When it is recorded, you can change it in its list.';
/** An entry that was fixed or discarded, in this tab or another (issue #1734): nothing goes under its old key. */
export const SETTLED_WORDS: Record<SettledHow, string> = {
  fixed: 'This was put right already. Check whether it was recorded before you enter it again.',
  discarded: 'This was discarded already, so it is not sent. Start a new entry if you still need it.',
  left: 'The entry was left as it was, so this change is not saved. Look at it in the list before you enter it again.',
  went: LATE_WORDS,
};
/** To the person who discarded it on this page just now (issue #1815): nothing happened "already". */
export const DISCARDED_WORDS = 'Discarded. It is not sent.';
/** Under an entry that waits but may have reached the server, or is on its way now: why there is no Fix and no Discard. */
export const MAY_HAVE_GONE_WORDS = 'It may already be recorded, so it cannot be changed here. Once it is sent, you can change it in its list.';
export const GOING_WORDS = 'It cannot be changed while it is being sent.';
/** Under a sale that went without its customer (issue #1803). */
export const NO_CUSTOMER_WORDS = 'It was recorded without the customer, so it is not in that customer\'s sales.';
/** The phone could not write that an entry is fixed or discarded, so it is neither. */
export const NOT_CHANGED_WORDS = 'This could not be changed. Try again.';
/** For somebody who cannot send it again. */
export const MAY_BE_RECORDED_WORDS = 'This may already be recorded, so check whether it was recorded before you enter it again.';

/**
 * Waiting, sending, sent (or sent and waiting for an administrator, ADR-091), not recorded, or held for its maker (issue
 * #852, `name` theirs when known), in plain words.
 */
export function entryStateWords(item: OutboxItem, name?: string): string {
  if (item.state === 'held') return heldWords(name);
  // Issue #1740: sent again late, the server had it already and it was voided or undone since. Never said as refused.
  const since = item.state === 'sent' ? item.recorded?.since : undefined;
  if (since) return `Sent. ${sinceWords(since)}`;
  if (item.state === 'sent') return item.recorded?.waiting ? 'Sent. It waits for an administrator to approve it.' : 'Sent. It is recorded.';
  if (item.state === 'failed' && item.error?.code === KEY_REUSED_CODE) return retailMessage({ code: KEY_REUSED_CODE }, 422);
  if (mayBeRecorded(item)) return SEND_AGAIN_WORDS;
  if (item.state === 'failed') return `Not recorded: ${item.error?.message ?? ''}${beingChanged(item) ? ` ${BEING_CHANGED_WORDS}` : ''}`;
  if (item.state === 'sending') return 'Sending';
  if (beingChanged(item)) return BEING_CHANGED_WORDS;
  if (neverSent(item)) return 'Waiting to be sent';
  return item.attempts > 0 ? `Waiting to try again: ${item.error?.message ?? ''}` : 'Waiting to be sent';
}

/**
 * Issue #1142 (ADR-169): the list pages lost their forms, so an entry kept on the phone before that, whose Fix still names the
 * old list address, opens the form's own page instead (else Fix would take the entry back onto a page with no form). An advance
 * or a repayment named its form by `?show=new` or `?show=repay` on Advances; each is now a page of its own. So is a payment on a
 * customer's account, whose form stood on the account page (issue #1510).
 */
const MOVED_FORMS: Record<string, string> = {
  '/staff/retail/expenses': '/staff/retail/expenses/new',
  '/staff/retail/savings': '/staff/retail/savings/new',
  '/staff/retail/banking': '/staff/retail/banking/new',
  '/staff/retail/withdrawals': '/staff/retail/withdrawals/new',
};

/** Where Fix opens an entry's form: its own address, or for one kept before issue #1142, where that form lives now. */
export function fixTarget(fix: { to: string; search?: Record<string, string> }): { to: string; search?: Record<string, string> } {
  if (fix.to === '/staff/retail/advances' && (fix.search?.show === 'new' || fix.search?.show === 'repay')) {
    const { show, ...rest } = fix.search;
    return { to: show === 'new' ? '/staff/retail/advances/new' : '/staff/retail/advances/repay', ...(Object.keys(rest).length > 0 ? { search: rest } : {}) };
  }
  const onAccount = /^\/staff\/retail\/accounts\/([^/]+)$/.exec(fix.to);
  const moved = onAccount ? `/staff/retail/credit-sales/pay/${onAccount[1]}` : MOVED_FORMS[fix.to];
  return moved ? { ...fix, to: moved } : fix;
}

/** The name of the person who made an item, when this phone knows it: the signed-in person's own items only. */
export function makerName(offline: Offline | null, item: OutboxItem): string | undefined {
  return offline && item.scope === offline.scope ? offline.name : undefined;
}

/** What names a waiting entry, so that it cannot leave the phone before that is sent. `here`: its name and price can still be put right. */
function usedWords(item: OutboxItem, users: number, here: boolean): string {
  const what = item.entry?.kind === 'purchase' ? 'delivery' : recordNoun(item);
  return `${users === 1 ? '1 sale or entry on this phone uses' : `${users} sales and entries on this phone use`} this ${what}, so it cannot be ${here ? 'discarded' : 'changed'} before it is sent.`;
}

/** The form of the entry has its draft under the shop of the entry, so it opens only with that shop in use. */
export const formIsOfShop = (item: OutboxItem): boolean => item.entry?.kind === 'stocktake' || item.entry?.fix?.draftName.split(':').includes(item.branchId) === true;

/**
 * The state, and what its maker can do. A refused entry: Fix (its form opens on it, with a new key), Send again, or Discard (asked first). One that was
 * never sent (issue #1741): Fix or Discard, and any other one that waits says why not. While it is fixed it stays
 * here, and can be sent as it was. No manager decides an entry: the server never recorded it.
 * `onFixed`: its form opens on it, so what stands in the place of that form, or over it, goes. `inPlace`: that form is under it, so Fix moves to no other
 * address (issue #1844).
 */
export function EntryState({ item, onFixed, inPlace = false }: { item: OutboxItem; onFixed?: () => void; inPlace?: boolean }) {
  const offline = useOffline();
  const outbox = useOutbox();
  const router = useRouter({ warn: false });
  const staff = useOptionalStaff();
  const [asking, setAsking] = useState(false);
  const [askingNew, setAskingNew] = useState(false);
  const [formInUse, setFormInUse] = useState(false);
  const [stillSaving, setStillSaving] = useState(false);
  const [notChanged, setNotChanged] = useState(false);
  const [shopNot, setShopNot] = useState<'held' | 'gone' | null>(null);
  const [fixing, setFixing] = useState(false);
  const online = useOnline();
  const say = useSayDone();
  const saving = item.entry?.kind === 'stocktake' ? 'Your count' : 'The last entry from that form';
  const busy = useRef(false);
  // Issue #1055: an entry that uses a new item added on the phone says which one it waits for, and why.
  const waits = item.state === 'queued' && !beingChanged(item) ? waitsOnWords(item, outbox.items) : '';
  const waiting = neverSent(item) && !outbox.formHeld?.includes(item.id);
  // A held entry has nothing to Fix, Send again or Discard (issue #852): it is kept as it is and goes with its maker.
  if (item.state !== 'failed' && !waiting) {
    // In one paragraph, so the row in the list needs no more room than its buttons had (review of #1806).
    if (item.state === 'sending' && item.entry) return <p className="muted">{entryStateWords(item)}. <span data-testid="why-not-changed">{GOING_WORDS}</span></p>;
    const why = item.state === 'queued' ? MAY_HAVE_GONE_WORDS : '';
    return (
      <>
        <p className="muted" data-testid={waits ? 'waits-on' : undefined}><Amounts>{waits || `${entryStateWords(item, makerName(offline, item))}${serverHasWords(item)}`}</Amounts></p>
        {why && item.entry && <p className="muted" data-testid="why-not-changed">{why}</p>}
      </>
    );
  }
  // A refused new item is put right here, under the same temporary id, so what uses it still names it (issue #1055).
  // Issue #1055, last slice (ADR-153): so is a refused category, unit, name, supplier or customer, by its name.
  const anItem = item.entry?.kind === 'item' || item.entry?.kind === 'quick-add';
  if (fixing) return anItem ? <NewItemFix item={item} onDone={() => setFixing(false)} /> : <NewRecordFix item={item} onDone={() => setFixing(false)} />;
  const users = usedBy(item, outbox.items).length;
  // The server may have recorded it (it gave up answering, or was still recording): a new key, or discarding it and typing
  // it again, could save it twice, so only Send again, under its own key, is offered (the lead's decision 2 on the third
  // review of #839; Fix and Discard come back once the server has refused that key). An entry sent online first whose
  // answer was lost may still be recorded by that first request after a refusal of the outbox's try, so it is Fixed only
  // once the server has refused its key again, after Send again (the lead's decision on the fourth review).
  // A key already used is a certain answer (issue #1576): the first entry is there. Sent again it is refused again, and Fix would record the
  // same money twice without a word, so it opens as a new entry only after a question.
  const reused = item.error?.code === KEY_REUSED_CODE;
  const maybeRecorded = mayBeRecorded(item);
  // A price change refused because the price moved on (fourth review of #1057): sent again it is refused again, so Send again
  // is not offered, and Fix opens the price as the server has it, so only online.
  const stalePrice = item.entry?.kind === 'price' && item.error?.code === VERSION_CONFLICT;
  const inUse = waiting && users > 0;
  const fix = maybeRecorded || (inUse && !beingChanged(item)) || (stalePrice && !online) ? undefined : item.entry?.fix;
  // Issue #1161 (ADR-174): a new item refused because its maker may not see profit cannot be fixed on this phone: it
  // says who adds it, and only Discard is offered.
  const noCostAccess = item.error?.code === ADD_NEEDS_COST_CODE;
  const fixHere = !maybeRecorded && !reused && !noCostAccess && newItemRef(item) !== undefined && RENAMED_KINDS.includes(item.entry?.kind ?? 'item');
  /** Off the phone, with its sign; undefined when it is not, and said when the phone could not write it: the entry then stays as it is. */
  const takeOff = async (how: SettledHow) => {
    setNotChanged(false);
    try {
      const back = await offline?.engine.takeBack(item.id, how);
      // Another tab was first, and the phone could not be read after it: the entry still stands here (issue #1766).
      if (!back && offline?.engine.snapshot().items.some((i) => i.id === item.id && i.state === 'failed')) setNotChanged(true);
      if (back) emptyForm(back);
      return back;
    } catch {
      setNotChanged(true);
      return undefined;
    }
  };
  /**
   * The form of one shop has its draft under that shop: with another one in use it would open empty, and the entry could be typed a second time (review of
   * #1806). So it is asked before anything else whether its shop can be in use; when not, the entry says why and stays as it is (issue #1815). The shop is
   * switched only as the form opens, so a Fix that opens none leaves the person where they are.
   */
  const ofShop = formIsOfShop(item);
  const elsewhere = ofShop && staff !== null && staff.branch !== item.branchId;
  const mayOpen = (): boolean => {
    const why = !elsewhere ? null : !(staff.me.branches ?? []).some((b) => b.id === item.branchId) ? 'gone' : staff.branchHeld?.() ? 'held' : null;
    setShopNot(why);
    return why === null;
  };
  const fixIt = async () => {
    if (fixHere) return setFixing(true);
    if (!fix || busy.current) return;
    // What the last tap said is not about this one.
    setFormInUse(false);
    setNotChanged(false);
    setShopNot(null);
    // Another entry of that form is on its way (fifth review of #1818): nothing is marked, switched or taken off until it has its answer.
    if (beingSaved(fix.draftName)) {
      setStillSaving(true);
      void savesEnded(fix.draftName).then(() => setStillSaving(false));
      return;
    }
    /** For a save that began in the form since. The row may be gone by then, so the app says why no form opens yet (issue #1829). */
    const otherSaves = async () => {
      if (beingSaved(fix.draftName)) say(`${saving} is still being saved. The one you are fixing opens after it.`, undefined, 'info');
      await savesEnded(fix.draftName);
    };
    /** False when a screen holds the shop since it was asked: said here, and Fix opens the form once the shop can be switched. */
    const inItsShop = (): boolean => {
      const held = elsewhere && staff.chooseBranch?.(item.branchId) === false;
      if (held) setShopNot('held');
      return !held;
    };
    const open = (there = inItsShop()) => {
      if (!there) return;
      // The list behind the dot has a step of its own in the history: it goes first, or it would undo the step to the form (issue #1844).
      busy.current = true;
      (inPlace ? (now: () => void) => now() : leaveOverlayStep)(() => {
        busy.current = false;
        // Asked before anything closes: a form that is on the screen reads the draft where it stands.
        const here = inPlace || formOpen(fix.draftName);
        onFixed?.();
        sayRestored(fix.draftName);
        const target = fixTarget(fix);
        if (!here) void router?.navigate({ to: target.to, ...(target.search ? { search: target.search } : {}) });
      });
    };
    // Its form in this tab has the change already, with what was typed since.
    if (formHas(item)) return mayOpen() ? open() : undefined;
    // The form already holds other work (review of #839): nothing is written over it and the entry stays here.
    if (draftInProgress(fix.draftName)) {
      setFormInUse(true);
      return;
    }
    if (!mayOpen()) return;
    // A refused count brings the server's words back with its counts, so Count stock names the items to check (review of #1059).
    // A new advance gets a temporary id of its own: the first one is saved under the old one, which the server makes once.
    const { draft: fixed, day } = fixOf(item);
    const draft = reused && item.entry?.kind === 'advance' ? { ...(fixed as object), clientRef: undefined } : fixed;
    // One that was never sent stays here, not sent, until its form saves the changed one: nothing of it is lost by a sign-out or a closed app. It is marked
    // before its form has the draft, so an app that dies in between leaves no filled form beside an entry that still goes (issue #1741).
    // A refused payment stays in the same way (issue #1829): nothing may be owed any more, and then its form does not open.
    if (waiting || refusedPayment(item)) {
      busy.current = true;
      setNotChanged(false);
      const form = newIdempotencyKey();
      const begun = await offline?.engine.change(item.id, form).catch(() => undefined);
      if (begun) await otherSaves();
      const kept = begun ? keepForFix(fix.draftName, draft, undefined, form, day) : null;
      // No room for the draft: the entry waits as it did.
      if (begun && kept === null) await offline?.engine.leaveAsItWas(item.id).catch(() => undefined);
      busy.current = false;
      if (kept !== null) return open();
      if (begun !== false) setNotChanged(true);
      return;
    }
    const staysHere = item.entry?.kind === 'advance' && !reused;
    // The tab has it before it leaves the phone, so an app that dies in between, or a phone with no room, never loses it. No form reads it before `open`.
    const key = keepForFix(fix.draftName, item.entry?.kind === 'stocktake' ? { ...(fix.draft as object), why: reused ? entryStateWords(item) : item.error?.message } : draft, undefined, undefined, day, staysHere ? undefined : item.id);
    if (key === null) return setNotChanged(true);
    holdDraft(fix.draftName);
    // A refused advance stays in the outbox while it is fixed (ADR-154), so a repayment kept after it keeps waiting; its form
    // saves the fixed one under the same temporary id and takes this one off then.
    if (staysHere) return inItsShop() ? open(true) : dropHeldDraft(fix.draftName);
    busy.current = true;
    // One put right or discarded in another tab opens no form, so the shop stays. The others leave the phone only once their shop is in use: after it there
    // is no row left to say why no form opened.
    const settled = elsewhere ? await offline?.engine.settledAs(item.id).catch(() => undefined) : undefined;
    const there = settled !== undefined || inItsShop();
    const back = there ? await takeOff('fixed') : undefined;
    // A save that began in the form meanwhile ends there first; the draft is in the tab, held.
    if (back) await otherSaves();
    busy.current = false;
    if (back) return open(true);
    dropHeldDraft(fix.draftName);
  };
  const leave = async () => {
    if (!offline || busy.current) return;
    busy.current = true;
    setNotChanged(false);
    await leaveAsItWas(offline, item, online).catch(() => setNotChanged(true)).finally(() => (busy.current = false));
  };
  return (
    <>
      {maybeRecorded ? (
        <>
          <p className="sync-reason">{SEND_AGAIN_WORDS}</p>
          {/* The server's words, less a "Tap Fix ...": there is no Fix yet. */}
          <p className="muted">{item.error?.message.replace(/ Tap Fix .*$/, '')}</p>
        </>
      ) : waiting ? (
        <p className="muted" data-testid={waits ? 'waits-on' : undefined}>{waits || entryStateWords(item)}</p>
      ) : (
        <p className="sync-reason">{entryStateWords(item)}</p>
      )}
      {inUse && <p className="muted" data-testid="in-use">{usedWords(item, users, fixHere || beingChanged(item))}</p>}
      {noCostAccess && !maybeRecorded && <p className="muted" data-testid="needs-cost-discard">Ask the owner to add this item, then Discard it here.</p>}
      {stalePrice && !maybeRecorded && !online && <p className="muted" data-testid="stale-price-online"><Reach>Fix it when the phone is back online: the price is then read again.</Reach></p>}
      {formInUse && <p role="alert">That form has other work in it. Save or clear it first, then tap {reused ? 'This is a new entry' : 'Fix'} again.</p>}
      {stillSaving && <p role="alert">{`${saving} is still being saved. Wait a moment, then tap ${reused ? 'This is a new entry' : 'Fix'} again.`}</p>}
      {notChanged && <p role="alert">{NOT_CHANGED_WORDS}</p>}
      {shopNot === 'gone' && (
        <p role="alert">
          {staff?.me.is_owner === true
            ? `${item.branchName} is not one of your shops now, so this entry cannot be changed here. If it was closed, reopen it in Branches, then tap ${reused ? 'This is a new entry' : 'Fix'} again.`
            : `You no longer have ${item.branchName}, so this entry cannot be changed here. Ask the owner to give you that shop again.`}
        </p>
      )}
      {shopNot === 'held' && <p role="alert"><Reach>{`This entry is of ${item.branchName}, and the shop cannot be switched now: a count on your sale is not saved. Connect to the internet, save the count in Sell or press Not now, then tap ${reused ? 'This is a new entry' : 'Fix'} again.`}</Reach></p>}
      {askingNew ? (
        <div role="alert" className="alert alert-warning" data-testid="confirm-new">
          <p>The first one is saved. If this is the same one, it is recorded twice. Open it as a new entry?</p>
          <Answers>
            <button type="button" className="btn-danger" onClick={() => { setAskingNew(false); void fixIt(); }}>Open it as new</button>
            <button type="button" onClick={() => setAskingNew(false)}>Keep it here</button>
          </Answers>
        </div>
      ) : asking ? (
        <div className="stack">
          <p>{waiting ? 'Discard this entry? It was not sent yet, so it is not recorded.' : 'Discard this entry? It is not recorded and is not sent again.'}</p>
          {users > 0 && !reused && <p data-testid="discard-users">{users === 1 ? `1 sale or entry uses this ${recordNoun(item)}: the server refuses it too.` : `${users} sales and entries use this ${recordNoun(item)}: the server refuses them too.`}</p>}
          <div className="cluster">
            <button type="button" className="btn-danger btn-sm" onClick={() => void takeOff('discarded')}>
              Discard
            </button>
            <button type="button" className="btn-ghost btn-sm" onClick={() => setAsking(false)}>
              Keep it
            </button>
          </div>
        </div>
      ) : (
        <div className={`cluster entry-actions${beingChanged(item) ? ' entry-actions-three' : ''}`}>
          {(fix || fixHere) && !noCostAccess && (
            <button type="button" className="btn-sm" onClick={() => (reused && !beingChanged(item) ? setAskingNew(true) : void fixIt())}>
              {reused ? 'This is a new entry' : 'Fix'}
            </button>
          )}
          {beingChanged(item) && <button type="button" className="btn-sm" onClick={() => void leave()}>{leaveWords(item)}</button>}
          {/* While it may be recorded this is the only button there is, so no refusal takes it away: the next answer brings the others back. */}
          {!waiting && !beingChanged(item) && (maybeRecorded || (!stalePrice && !noCostAccess && !reused)) && (
            <button type="button" className="btn-sm" onClick={() => void offline?.engine.sendAgain(item.id)}>
              Send again
            </button>
          )}
          {!maybeRecorded && !inUse && (
            <button type="button" className="btn-ghost btn-sm" onClick={() => setAsking(true)}>
              Discard
            </button>
          )}
        </div>
      )}
    </>
  );
}

/**
 * Fix of a refused new item (issue #1055, ADR-151): its name and its selling price, put right on the phone and sent again
 * under the same temporary id, so the sales and deliveries that use it go after it, unchanged. The server's words stay above.
 */
function NewItemFix({ item, onDone }: { item: OutboxItem; onDone: () => void }) {
  const offline = useOffline();
  const shown = item.entry?.newItem;
  const body = item.entry?.body ?? {};
  const [name, setName] = useState(shown?.description ?? String(body.description ?? ''));
  const [sell, setSell] = useState(typeof body.sell_minor === 'number' ? minorText(body.sell_minor, RETAIL_CURRENCY) : '');
  const [tried, setTried] = useState(false);
  // Review of #1056: a name already in the list may be added anyway by an administrator, with a reason, as online (#352).
  const staff = useOptionalStaff();
  const mayAddAnyway = item.error?.code === 'duplicate_product_name' && (staff?.me.permissions ?? []).includes('core.settings.manage');
  const [reason, setReason] = useState('');
  // Issue #1865 (ADR-148): while the business asks for no reasons a tick says it is meant, with a note if they like.
  const asked = useChangeReasons();
  const [meant, setMeant] = useState(false);
  // Issue #1161 (ADR-174): an item kept with no buying price, refused for it once the rule applies to it, gets one here, from
  // someone who may see profit.
  const askCost = !(typeof body.cost_minor === 'number' && body.cost_minor > 0) && (staff?.me.permissions ?? []).includes('retail.profit.read');
  const [cost, setCost] = useState('');
  const costMinor = askCost ? parseMinor(cost, RETAIL_CURRENCY) : null;
  const sellMinor = parseMinor(sell, RETAIL_CURRENCY);
  const nameProblem = name.trim() === '' ? 'Type what the item is.' : null;
  const sellProblem = sellMinor === null ? `Type the price you sell one at, in ${RETAIL_CURRENCY}.` : null;
  const costProblem = askCost && (costMinor === null || costMinor <= 0) ? `Type what you paid for one, in ${RETAIL_CURRENCY}.` : null;
  const reasonProblem = asked && reason.trim() !== '' && reason.trim().length < 5 ? 'Say why in at least 5 characters, or change the name.' : null;
  const save = () => {
    setTried(true);
    if (!item.entry || nameProblem || sellProblem || costProblem || reasonProblem || sellMinor === null) return;
    const description = name.trim();
    const rest = Object.fromEntries(Object.entries(body).filter(([k]) => k !== 'duplicate_reason'));
    const paid = askCost && costMinor !== null ? { cost_minor: costMinor } : {};
    const anyway = mayAddAnyway && (asked ? reason.trim() !== '' : meant) ? duplicateReasonOf(asked, reason) : null;
    void offline?.engine.amendNewItem(item.id, {
      body: { ...rest, description, sell_minor: sellMinor, ...paid, ...(anyway ? { duplicate_reason: anyway } : {}) },
      words: `${item.entry.kind === 'quick-add' ? 'Quick add' : 'New item'}, ${description}`,
      newItem: shown ? { ...shown, description, sell_minor: sellMinor, ...paid } : undefined,
    });
    onDone();
  };
  return (
    <div className="stack" role="group" aria-label="Fix the new item" data-testid="new-item-fix">
      <p className={item.state === 'failed' ? 'sync-reason' : 'muted'}>{entryStateWords(item)}</p>
      <Field id={`fix-${item.id}-name`} label="Description" required value={name} maxLength={300} onChange={(e) => setName(e.target.value)} error={nameProblem} showError={tried} autoComplete="off" />
      <Field
        id={`fix-${item.id}-sell`}
        label={`${WORDS.sellingPrice} (${RETAIL_CURRENCY})`}
        required
        error={sellProblem}
        showError={tried}
        control={(props) => <MoneyAmountInput {...props} value={sell} onChange={setSell} autoComplete="off" />}
      />
      {askCost && (
        <Field
          id={`fix-${item.id}-cost`}
          label={`${WORDS.buyingPrice} (${RETAIL_CURRENCY})`}
          required
          error={costProblem}
          showError={tried}
          control={(props) => <MoneyAmountInput {...props} value={cost} onChange={setCost} autoComplete="off" />}
        />
      )}
      {mayAddAnyway && !asked && (
        <>
          <label><input type="checkbox" checked={meant} onChange={(e) => setMeant(e.target.checked)} /> Add it anyway, it is a different item</label>
          {meant && <ReasonField id={`fix-${item.id}-reason`} label="Why it is a different item" value={reason} onChange={setReason} asked={false} />}
        </>
      )}
      {mayAddAnyway && asked && (
        <Field id={`fix-${item.id}-reason`} label="Or add it anyway: why it is a different item" optional value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} error={reasonProblem} showError={tried} autoComplete="off" />
      )}
      <div className="cluster">
        <button type="button" className="btn-sm" onClick={save}>
          {item.state === 'failed' ? 'Send it again' : 'Save'}
        </button>
        <button type="button" className="btn-ghost btn-sm" onClick={onDone}>
          Cancel
        </button>
      </div>
    </div>
  );
}

/**
 * Fix of a refused new record (issue #1055, ADR-153): a category, unit, name, supplier or customer refused (a name already in
 * the list, say) is renamed on the phone and sent again under the same temporary id, so what uses it goes after it unchanged.
 */
function NewRecordFix({ item, onDone }: { item: OutboxItem; onDone: () => void }) {
  const offline = useOffline();
  const shown = item.entry?.newRecord;
  const body = item.entry?.body ?? {};
  const noun = recordNoun(item);
  const [name, setName] = useState(shown?.name ?? String(body.name ?? ''));
  const [tried, setTried] = useState(false);
  const problem = name.trim() === '' ? `Type the name of the ${noun}.` : null;
  const save = () => {
    setTried(true);
    if (!item.entry || problem) return;
    const named = name.trim();
    const title = (item.entry.words.split(',')[0] ?? '').trim();
    void offline?.engine.amendNewItem(item.id, {
      body: { ...body, name: named },
      words: `${title}, ${named}`,
      newRecord: shown ? { ...shown, name: named } : undefined,
    });
    onDone();
  };
  return (
    <div className="stack" role="group" aria-label={`Fix the new ${noun}`} data-testid="new-record-fix">
      <p className={item.state === 'failed' ? 'sync-reason' : 'muted'}>{entryStateWords(item)}</p>
      <Field id={`fix-${item.id}-name`} label="Name" required value={name} maxLength={200} onChange={(e) => setName(e.target.value)} error={problem} showError={tried} autoComplete="off" />
      <div className="cluster">
        <button type="button" className="btn-sm" onClick={save}>
          {item.state === 'failed' ? 'Send it again' : 'Save'}
        </button>
        <button type="button" className="btn-ghost btn-sm" onClick={onDone}>
          Cancel
        </button>
      </div>
    </div>
  );
}

/** An amount in minor units as it is typed (12000, or 120.50 for a currency with cents), from its integer digits (ADR-004). */
export function minorText(minor: number, currency: string): string {
  const exponent = exponentOf(currency) ?? 0;
  const digits = String(Math.abs(Math.trunc(minor))).padStart(exponent + 1, '0');
  return exponent === 0 ? digits : `${digits.slice(0, digits.length - exponent)}.${digits.slice(digits.length - exponent)}`;
}
