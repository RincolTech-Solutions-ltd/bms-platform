import { useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { type AdminBranch, BranchesError, branches } from '../../../api/branches';
import type { Me } from '../../../api/client';
import { useBusinessName } from '../../../app/branding';
import { PageTitle } from '../../../app/ui/PageFrame';
import { ActionBar } from '../../../app/ui/ActionBar';
import { BusyButton } from '../../../app/ui/BusyButton';
import { Field, FieldsNeededNote, focusFirstMissing } from '../../../app/ui/Field';
import { KIND_FLAGS } from '../branches/state';
import { nameProblems, normalName } from './shop-names';

// A new business names its shop(s) before anything else (issue #1153 slice 3, ADR-182; the dev lead, 17 Dec 2026: "a first time
// user really should name their shop(s) the right name"). Activation makes only Head Office, which stocks and sells; a new owner who
// went straight to Quick add put all her stock into the office. While a retail business (retail on, no lending) has no item and
// its only branch is the head office still called Head Office, the staff shell draws this step in place of Home and every retail
// page (`shopGuarded`); Money, Insights, Help, More and Settings stay open. Someone who may not manage branches sees one line asking the owner.
//
// With room on the plan, each named shop is added as a Shop (sells and keeps stock, ADR-048) through the Branches page's own call,
// then Head Office is switched to keep no goods (ADR-041; refused by the server while anything is held there, which never stops the
// shops). On a plan with room for one branch the add is refused with `plan_limit_reached`, and the first shop is the head office
// renamed, still stocking and selling. The first shop becomes the branch in use (`onNamed`, chosen by the shell once the profile
// lists it).

export const SHOP_SETUP_TITLE = 'Name your shop';
export const SHOP_SETUP_TEXT = 'Your items and sales go in your shop. Use the name your customers know it by.';
export const ASK_OWNER_SHOP = 'Ask the owner to set up the shop first.';
export const ADD_ANOTHER = 'Add another shop';
export const WHERE_HINT = 'Helps tell your shops apart.';
export const ONE_SHOP_PLAN = 'Your plan has one shop.';
export const GO_ON = 'Go on';
const MAX_SHOPS = 10;

/**
 * True for a page the step stands in front of: the retail business's Home (the office layout's start) and every retail page (the
 * phone layout's start and all under it). Money, Insights, Help, More, Settings and every other module stay open.
 */
export function shopGuarded(pathname: string): boolean {
  const p = pathname.replace(/\/+$/, '');
  return p === '/staff' || p === '/staff/retail' || p.startsWith('/staff/retail/');
}

/** What a seller sees on a retail page until the owner has named the shop. */
export function ShopAskOwner() {
  return (
    <main className="rt">
      <PageTitle title="Your shop has no name yet" />
      <p role="status" data-testid="shop-ask-owner">{ASK_OWNER_SHOP}</p>
    </main>
  );
}

type Row = { key: number; name: string; location: string; added?: string };

const plural = (n: number) => (n === 1 ? 'shop' : 'shops');

export function NameYourShop({ me, onNamed }: { me: Me; onNamed: (branchId: string) => void }) {
  const queryClient = useQueryClient();
  const businessName = useBusinessName();
  const keys = useRef(1);
  const typed = useRef(false);
  const [rows, setRows] = useState<Row[]>([{ key: 0, name: '', location: '' }]);
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  // A second tap before the first's render lands is ignored too.
  const working = useRef(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  // Once the plan's limit is met: the line that says so, and the shop to go on with.
  const [full, setFull] = useState<{ words: string; first: string } | null>(null);
  const form = useRef<HTMLFormElement>(null);

  // The business's own name is the first suggestion, until the person types.
  useEffect(() => {
    if (!businessName || typed.current) return;
    setRows((all) => all.map((r, i) => (i === 0 && r.name === '' ? { ...r, name: businessName } : r)));
  }, [businessName]);

  const problems = nameProblems(rows.map((r) => r.name));
  const change = (key: number, part: Partial<Row>) => {
    if (part.name !== undefined) typed.current = true;
    setRows((all) => all.map((r) => (r.key === key ? { ...r, ...part } : r)));
  };

  /** Pickers, defaults and stock lists follow the branch list, as on the Branches page. Never waited on: offline it waits. */
  const refreshLists = () => {
    void queryClient.invalidateQueries({ queryKey: ['me'] });
    void queryClient.invalidateQueries({ queryKey: ['staff-branches'] });
    void queryClient.invalidateQueries({ queryKey: ['setup-branches'] });
    void queryClient.invalidateQueries({ queryKey: ['retail', 'stocked-branches'] });
  };

  // The shell holds the page ("Opening your shop") from this moment until the profile lists the shop, then makes it the branch in
  // use; so it is told first, and the profile is read after (review of #1191).
  function finish(first: string) {
    onNamed(first);
    refreshLists();
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (full) {
      if (working.current) return;
      working.current = true;
      finish(full.first);
      return;
    }
    setSent(true);
    if (problems.some((p) => p !== null)) {
      // After the errors are drawn, so the first wrong field is found and focused.
      setTimeout(() => form.current && focusFirstMissing(form.current));
      return;
    }
    if (working.current) return;
    working.current = true;
    // toast-exempt: said elsewhere: the branch switch says "You are now in <shop>" and the step gives way to the first item
    setBusy(true);
    setRefusal(null);
    const office = (me.branches ?? []).find((b) => b.is_head_office);
    // The version is the server's, so the head office is read again rather than taken from the profile.
    const freshOffice = async () => (office ? (await branches.list()).find((b) => b.id === office.id) : undefined);
    const now = rows.map((r) => ({ ...r }));
    let renamed = false;
    let limit = false;
    try {
      // A shop whose answer never came back may have been made (review of #1191), also before this form was opened again: so every
      // Save first reads the branches once, and an open branch that already has a row's name is that row's shop, never made twice.
      // The head office under that name is the renamed shop.
      {
        const openBranches = (await branches.list()).filter((b) => b.status !== 'inactive');
        for (const row of now) {
          if (row.added) continue;
          const same = openBranches.find((b) => normalName(b.name) === normalName(row.name));
          if (!same?.id) continue;
          row.added = same.id;
          if (same.id === office?.id) renamed = true;
        }
      }
      for (const row of now) {
        if (row.added) continue;
        const name = row.name.trim().replace(/\s+/g, ' ');
        const location = row.location.trim();
        try {
          row.added = (await branches.create({ name, location: location || undefined, ...KIND_FLAGS.shop })).id;
        } catch (err) {
          if (!(err instanceof BranchesError && err.code === 'plan_limit_reached')) throw err;
          limit = true;
          // No room for a second branch and no shop made yet: the head office becomes the first shop.
          if (!now.some((r) => r.added) && !renamed) {
            const fresh = await freshOffice();
            if (!fresh) throw err;
            const shop: AdminBranch = await branches.update(fresh, { name, ...(location ? { location } : {}), ...KIND_FLAGS.shop });
            row.added = shop.id;
            renamed = true;
          }
          break;
        }
      }
    } catch (err) {
      setRows(now);
      setRefusal(err instanceof Error ? err.message : 'Could not add the shop.');
      // A shop that was made after all lifts the step by itself once the profile lists it.
      if (now.some((r) => r.added)) refreshLists();
      else void queryClient.invalidateQueries({ queryKey: ['me'] });
      working.current = false;
      setBusy(false);
      return;
    }
    if (!renamed && now.some((r) => r.added) && office && office.stocks_goods !== false && office.sells_goods !== false) {
      try {
        const fresh = await freshOffice();
        if (fresh && fresh.stocks_goods !== false) await branches.setStocking(fresh, false);
      } catch {
        // Head Office keeps goods as before (something is held there, or no answer): the shops are made all the same.
      }
    }
    const first = now.find((r) => r.added)?.added;
    const left = now.filter((r) => !r.added);
    try {
      if (!first) return;
      if (limit && left.length > 0) {
        const names = left.map((r) => r.name.trim()).join(', ');
        setRows(now.filter((r) => r.added));
        setFull({
          first,
          words: renamed
            ? `${ONE_SHOP_PLAN} ${now.find((r) => r.added)?.name.trim()} is your shop. Not added: ${names}.`
            : `Your plan has no room for more shops. Not added: ${names}.`,
        });
        return;
      }
      setRows(now);
      finish(first);
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  const open = rows.filter((r) => !r.added);
  return (
    <main className="rt">
      <PageTitle title={SHOP_SETUP_TITLE} />
      <form ref={form} className="stack" aria-label={SHOP_SETUP_TITLE} data-testid="shop-setup" noValidate onSubmit={(e) => void submit(e)}>
        <p>{SHOP_SETUP_TEXT}</p>
        {!full && open.length > 0 && <FieldsNeededNote />}
        {rows.map((row, i) => (
          <fieldset key={row.key} className="stack" data-testid="shop-row">
            {rows.length > 1 && <legend>{i === 0 ? 'Your shop' : 'Another shop'}</legend>}
            <Field
              label="What is your shop called?"
              required={!row.added}
              disabled={Boolean(row.added) || busy}
              hint={row.added ? 'Added.' : undefined}
              value={row.name}
              maxLength={200}
              autoComplete="off"
              error={row.added ? null : problems[i]}
              showError={sent}
              onChange={(e) => change(row.key, { name: e.target.value })}
            />
            <Field
              label="Where is it?"
              hint={WHERE_HINT}
              disabled={Boolean(row.added) || busy}
              value={row.location}
              maxLength={200}
              onChange={(e) => change(row.key, { location: e.target.value })}
            />
            {i > 0 && !row.added && !full && (
              <button type="button" /* busy-exempt: removes a row on the form, nothing is sent */ className="btn-ghost" disabled={busy} onClick={() => setRows((all) => all.filter((r) => r.key !== row.key))}>
                Remove this shop
              </button>
            )}
          </fieldset>
        ))}
        {full ? (
          <p role="status" data-testid="shop-plan-full">{full.words}</p>
        ) : (
          rows.length < MAX_SHOPS && (
            <button
              type="button" /* busy-exempt: adds a row on the form, nothing is sent */
              className="btn"
              disabled={busy}
              onClick={() => setRows((all) => [...all, { key: keys.current++, name: '', location: '' }])}
            >
              {ADD_ANOTHER}
            </button>
          )
        )}
        {refusal && <p role="alert" className="alert alert-danger">{refusal}</p>}
        <ActionBar>
          <BusyButton type="submit" className="rt-primary" busy={busy}>
            {full ? GO_ON : `Save my ${plural(open.length)}`}
          </BusyButton>
        </ActionBar>
      </form>
    </main>
  );
}
