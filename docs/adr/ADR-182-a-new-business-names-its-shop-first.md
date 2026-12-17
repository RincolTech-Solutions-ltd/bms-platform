# ADR-182: A new business names its shop first

## Status

Accepted, 17 Dec 2026 (issue #1153, slice 3, #1190; the dev lead's direction of 17 Dec 2026: "a first time user really should
name their shop(s) the right name"). Follows ADR-180 ("one next step"); uses ADR-041, ADR-048 and ADR-089 unchanged.

## Context

Activation (`ApplicationService.activate`, FR-ONB-07) makes a business with one branch, **Head Office** (code `HQ`), which
stocks and sells (`stocks_goods` and `sells_goods` both true, the column defaults). Since ADR-180 a new owner's first screen leads
straight to Add your first item, and Quick add adds to the branch in use: for a new business that is Head Office. So a new owner's
whole stock went into the office. The dev lead's intent: Head Office is the office; goods live in a shop or a store, and a first
time user names her shop(s) with their real names. A first version that only asked on the Retail, Home and Sell cards could be
skipped through the menu or a link, and the trial plan in use allows one branch, which the head office already takes; a real trial
business's head office had to be renamed by hand.

How others set up the first place:

- **Square**: the business name and address given at sign-up make the first location, which sells and holds stock; more
  locations are added later under Locations.
- **Loyverse**: sign-up makes one store, which sells and holds stock; the owner renames it and adds more stores in the Back
  Office settings.
- **Zoho Inventory**: the organisation's own name and address, asked at set-up, are its first (primary) location; more
  locations are optional.

None of them has an office that holds stock by default: the first place the owner names is the one that sells, and it is named
before anything is sold. We keep the head office (it carries the business's structure, its cash records and lending branches).

Options weighed:

1. **Make Head Office keep no goods at activation** (backend). A retail business would then have no place to hold stock until a
   shop is added, and a one-branch plan could never have one; the provisioning SQL (`deploy/sql/create-tenant.sql`), the demo
   shop seeder and many ITs take a stocking head office for granted.
2. **Ask the shop's name on the application form and make it at activation** (backend). The operator activates, not the owner,
   so the name would be asked days before it is used; it needs a new application field, a migration and a second branch in the
   provisioning call. Possible later.
3. **A required step in the app before any retail page** (PWA, existing endpoints). Chosen.

## Decision

1. **Who and when.** Only a retail business is ever held: the retail module on and lending off (`retailBusiness`). Lending
   businesses, and businesses with both, often run for good with one branch called Head Office and no item (on staging: the
   lending pilot and four others), so retail being one module among others is not enough; a profile that lists no modules is not
   held either. Such a business is new while it has no item (the first-day catalogue read of ADR-180; a business with no item has
   no sale, since a sale needs an item and items are switched off, never deleted) and the only branch in the person's profile is
   the head office, still called Head Office (the name activation gives it, compared without case or extra spaces). `useFirstStep`
   (`retail/first-items.tsx`) then gives `shop` to someone who may manage branches (`core.branches.manage`; the owner holds it)
   and `shop-ask` to anyone else. A head office already renamed (by this step on a one-branch plan, or by hand), or any other
   branch, ends it for good. Existing businesses with items never see it.
2. **A guard, not a card.** The staff shell (`areas/staff/route.tsx`) draws the step in place of the page on the two layout
   starts (`LAYOUT_HOME`: Home, `/staff`, and Retail, `/staff/retail`) and every page under `/staff/retail` (`shopGuarded`): Quick
   add, Add many, Items, Buy stock, Sell, Stock and any deep link, which keeps its address and opens itself once the shop is
   named. Money, Insights, Help, More, Settings (`/staff/setup`, Branches included) and the other modules stay open. No retail
   write is drawn outside the page: the shell's Find a screen and Help only navigate to pages, which the guard covers, and the
   tours wait (decision 2 of ADR-180). Someone with `shop-ask` sees one line, "Ask the owner to set up the shop first.", and nothing
   else. While the step's read is on its way the page is drawn as before, so no business waits on it (ADR-180 decision 1). The
   step counts as open for ADR-180 decision 2: the set-up checklist and the self-starting tours wait.
3. **The step: Name your shop** (`NameYourShop`, `retail/name-your-shop.tsx`). One shop box, "What is your shop called?",
   started on the business's own name as an editable suggestion; "Where is it?", optional, with the hint "Helps tell your shops
   apart."; Add another shop (a plain button, up to ten shops, each with Remove this shop); and one primary, Save my shop (Save my
   shops with more than one).
4. **The right name** (`retail/shop-names.ts`). Refused, case and spaces aside, with the message under the field (shown once the
   box is left or Save is pressed; the button stays enabled and focuses the first wrong box): an empty name; the placeholders
   Head Office, HQ, Main, Main shop, Test, Default, New shop, and Shop or Branch alone or with a number ("Shop 1", "shop2",
   "Branch 3"); a name with fewer than three letters; the same name for two shops on the form.
5. **With room on the plan** every named shop is added with `POST /api/v1/branches` as a Shop (`sells_goods` and `stocks_goods`
   true, ADR-048; the server makes the code, ADR-089). Then, when Head Office still stocks and sells, the step reads the branch list
   for its version and sends `PATCH /api/v1/branches/{id}` with `stocks_goods` false, the Branches page's own call (ADR-041). The
   server refuses that while stock, a transfer on the road or a count is held there; the refusal leaves Head Office as it was and
   never stops the shops. A failure part way (no answer) is shown on the form, the shops already added are marked Added and are
   not sent again. Since an add whose answer was lost may still have been made, also before the form was opened again (another
   page and back, or the release of decision 8), every Save first reads the branch list once and takes an open branch with the
   same name (case and spaces aside) as that row's shop, the head office under that name as the renamed shop, so no shop is ever
   made twice and a full plan never reports a made shop as not added. A failed Save also reads the profile again, so a shop that
   was made after all lifts the step by itself.
6. **With room for one branch** (the trial plan in use) the first add is refused with `plan_limit_reached`. The step then renames
   the head office into the first shop with `PATCH /api/v1/branches/{id}`: the name, the place when one is typed, and
   `sells_goods` and `stocks_goods` true, so it keeps code HQ, stays the head office and stocks and sells. If more shops were
   typed, the form keeps the first, says "Your plan has one shop. <name> is your shop. Not added: <names>.", hides Add another
   shop, and Go on continues. A plan with room for some but not all of them says "Your plan has no room for more shops. Not added:
   <names>." the same way. **How the case is told apart:** by trying the add and falling back on the server's own
   `plan_limit_reached`, not by reading the plan first. The plan is an operator's record (no read of it for every owner), its limit
   is counted under a lock per business (ADR-089) and a refused add writes nothing, so the server's answer is the one source of
   truth and a plan whose limit changes needs nothing here. The rename endpoint already existed (FR-BR-01:
   `core.branches.manage`, If-Match, audited as `core.branch.updated`, bound to the tenant); `ShopFirstRenameIT` covers this path.
7. **The name check runs in the app only.** The same branch endpoints serve the Branches page, the importer and the operator's
   tools, where names such as "Main" or "Shop 1" already exist and stay allowed; a server rule would refuse unrelated renames of
   such branches, and a rule only for this flow would need a new request field and a regenerated API schema. The server's own
   checks (the name present, at most 200 characters, a unique code, the plan limit, the stocking rules) apply as always.
8. **The first shop becomes the branch in use** (the shell's `chooseBranch`, once the profile, read again, lists it, with its "You
   are now in ..." toast). The shell is told before the profile is read, and the guard stays up, saying "Opening your shop", until
   then, so the page asked for never opens with Head Office in use; then the page opens, then Add your first item as in ADR-180.
   Online the guard lets go after ten seconds without the shop in the profile (the shop is still chosen whenever the profile later
   lists it, and a Save from the form that comes back makes nothing twice, decision 5). Offline it says "Saved. Your shop opens
   when you are back online." and waits for the connection, never a spinning button.
9. No change to activation, the API or the database: no migration.

## Consequences

Better: a new owner cannot put her first goods into the office or sell from a shop called "Shop 1": her shop(s) have their real
names before anything else, in one step, and a one-branch plan just turns Head Office into her shop. No new route, endpoint or
migration.

Worse: an owner whose shop really is called "Main" or "Test" must type a fuller name (such as "Main Street Hardware"). A seller
whose profile lists only Head Office, in a business that has other shops she cannot see and no item yet, sees the ask-the-owner
line until the first item exists. A page asked for during the first read is drawn for a moment before the step replaces it. A new
business with both lending and retail is not held and names its shops on the Branches page.

Watch: the step is told by the head office's activation name, so a business whose owner renames the head office back to
"Head Office" with no item yet is asked again. If a plan's limit is raised later, more shops are added on the Branches page.
