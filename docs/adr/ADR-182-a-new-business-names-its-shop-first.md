# ADR-182: A new business names its shop first

## Status

Accepted, 17 Dec 2026 (issue #1153, slice 3). Follows ADR-180 ("one next step"); uses ADR-041, ADR-048 and ADR-089 unchanged.

## Context

Activation (`ApplicationService.activate`, FR-ONB-07) makes a business with one branch, **Head Office** (code `HQ`), which
stocks and sells (`stocks_goods` and `sells_goods` both true, the column defaults). Since ADR-180 a new owner's first screen leads
straight to Add your first item, and Quick add adds to the branch in use: for a new business that is Head Office. So a new owner's
whole stock went into the office. The dev lead's intent (17 Dec 2026): Head Office is the office; goods live in a shop or a store.

How others set up the first place:

- **Square**: the business name and address given at sign-up make the first location, which sells and holds stock; more
  locations are added later under Locations.
- **Loyverse**: sign-up makes one store, which sells and holds stock; the owner renames it and adds more stores in the Back
  Office settings.
- **Zoho Inventory**: the organisation's own name and address, asked at set-up, are its first (primary) location; more
  locations are optional.

None of them has an office that holds stock by default: the first place the owner names is the one that sells. We keep the head
office (it carries the business's structure, its cash records and lending branches), so the owner names the shop as the first
step instead.

Options weighed:

1. **Make Head Office keep no goods at activation** (backend). A retail business would then have no place to hold stock until a
   shop is added, so Quick add, Sell and the importer would each need their own "add a shop first" path; the provisioning SQL
   (`deploy/sql/create-tenant.sql`), the demo shop seeder and many ITs take a stocking head office for granted. Larger, and it
   moves the problem rather than solving it.
2. **Ask the shop's name on the application form and make it at activation** (backend). The operator activates, not the owner,
   so the name would be asked days before it is used; it needs a new application field, a migration and a second branch in the
   provisioning call. Possible later; not the smallest safe change.
3. **Ask on the first-day card** (PWA only). Uses the endpoints and server rules the branches page already uses. Chosen.

## Decision

1. **The first step of a business with only its head office is naming the shop.** `useFirstStep` (`retail/first-items.tsx`)
   gains the step `shop`, before `item`: the business has no item (the existing catalogue read), the person is the owner
   (`is_owner`) and may manage branches (`core.branches.manage`), and every branch in the profile is the head office. Retail, Home
   and Sell then show one card, **What is your shop called?**, with Name (needed), Where is it? (may be left empty) and one primary
   button, **Add my shop**. No new read: the profile already lists the branches.
2. **Add my shop** sends `POST /api/v1/branches` with the name, the place and the Shop flags (`sells_goods` and `stocks_goods`
   true, ADR-048), as Add a branch does; the server makes the code (ADR-089) and checks the plan's branch limit. Its refusal is
   shown in the server's words on the card and nothing else happens.
3. **Head Office then keeps no goods, only when nothing is held there.** When the head office still stocks and sells, the card
   reads the branch list for its version and sends `PATCH /api/v1/branches/{id}` with `stocks_goods` false, the branches page's
   own call (ADR-041). The server refuses it while stock, a transfer on the road or an uncommitted count is held there
   (`branch_still_has_stock`); since the step shows only while the business has no item, there is no sale there either. A refusal
   or no answer leaves Head Office as it was and never stops the shop.
4. **The new shop becomes the branch in use** once the profile, read again, lists it (the staff shell's `chooseBranch`, with its
   "You are now in ..." toast), and the card moves on to Add your first item.
5. **Nobody else sees anything new.** A seller, a cashier, or an owner with any branch besides the head office (a shop or a store)
   goes straight to Add your first item as before. The step counts as open under ADR-180 decision 2: the set-up checklist and the
   self-starting tours wait.
6. No change to activation, the API or the database: no migration, so no new IT. The ITs of the branch endpoints already cover
   the create, the code, the plan limit and the stocking refusal.

## Consequences

Better: a new owner's first goods go into a shop she named herself, with no detour to the branches page, and Head Office stays
the office with no stock of its own. One card, one primary button, as ADR-180 asks.

Worse: an owner whose head office really is her only shop must still name a shop; she can make Head Office keep goods again on the
Branches page. The step needs `core.branches.manage`, which every owner holds. Opening Quick add straight from the menu while the
step is open still adds to Head Office; the cards on Retail, Home and Sell lead the way before that.

Watch: a plan whose branch limit is 1 refuses the shop with the plan-limit words on the card; such a plan should allow at least the
head office and one shop. If owners often skip the card through the menu, the same step could be asked on Quick add too.
