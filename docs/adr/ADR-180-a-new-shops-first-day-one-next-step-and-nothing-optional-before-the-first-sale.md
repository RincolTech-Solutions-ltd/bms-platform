# ADR-180: A new shop's first day: one next step, and nothing optional before the first sale

## Status

Accepted, 17 Dec 2026 (issue #1153, slice 1; dev lead's standing rule of 17 Dec 2026). ADR-182 adds a step before the first item:
a business whose only branch is the head office names its shop first.

## Context

A new trial owner (a spare-parts shop, not technical) got her account and said she could not start from a demo alone and needed
real training. The dev lead's standing rule since 17 Dec 2026 is that the app must be so plain that nobody ever needs a phone call
or training, and that every place a new owner can get stuck is a bug. Walking her first day in the code at 412 px showed:

- After the password, the two-step offer made "Turn on two-step sign-in" the brand button, with a badge and a paragraph about
  authenticator apps, and "Skip for now" plain. The obvious tap led into setting up an authenticator app before seeing the shop.
- The password page also showed the install card with its own brand Install button: two primaries on the first page.
- The first sign-in on a phone opened the Retail page, but an administrator who had not dismissed Business set-up was sent to the
  set-up checklist (logo, theme colour, receipt footer, branches, staff) on every start from the main address (ADR-132 decision 7),
  and the welcome tour (ADR-025) started by itself: about forty steps that open Business set-up, logo and colour first.
- The Retail page itself showed every shop page (thirty and more rows) and the owner's figures, all nothing, with no next step.
  The "Get your shop ready" card that leads a new shop to add items (issue #615) was on Home and Sell only, and offered five
  ways to start (Quick add an item, Set up your shop, Add your first items, Import a list, a help article).
- After the first item, Quick add's primary step was Add another; Sell it was a plain button.

## Decision

1. **One next step while the shop is new.** While the business has no item, Retail, Home and Sell show one card, "Add your first
   item", whose one brand action opens Quick add (else the Items page, else the import, whichever the person may open), with
   "Add many at once" as a plain row. While it has items and no completed sale, Retail and Home show "Record your first sale"
   with Record a sale as the one brand action. The state is read by `useFirstStep` (`retail/first-items.tsx`): one page of the
   catalogue (the existing first-items read) and, only once there are items and only for someone who may sell and read sales,
   one page of completed sales. Once a sale is seen the device keeps `bms.firstSale.<user id>` and never asks again. A read
   that fails or waits for the network is no step, so the shop is never held back by an answer it did not get.
2. **Nothing optional before the first sale.** While the first step is open or being read, the staff shell does not take the
   administrator to the Business set-up checklist from the main address (amends ADR-132 decision 7), and no tour starts by
   itself (`TourProvider` `hold`, amends ADR-025: the welcome tour waits, Help still starts any tour). After the first sale both
   behave as before.
3. **The figures wait for the first item.** On Retail the owner's dashboard (or a seller's own sales) is left out while the shop
   has no item; it comes back with the first item.
4. **After the shop's first item, Sell it leads.** Quick add remembers that the shop had no item when it opened, and its Next row
   then draws Sell it first as the primary (`NextSteps` `first`); for every later item the order of docs/ui/next-steps.md stands.
5. **The invitation's second step goes to the shop.** "Your password is set" with one line on two-step sign-in, "Go to my shop" as
   the one brand button and "Turn on two-step sign-in" plain beside it. A business that requires two-step sign-in of the person
   (ADR-046) still cannot skip it. The install card is not shown while the first password is chosen, and its Install button is
   plain wherever the card sits above a page, so the page's own action stays the one primary.

6. **A new shop's stock is opening stock.** While the shop has no item, Quick add's Paid with starts on Stock I had before using
   the app, so nothing leaves the till before the first sale (as Odoo, Zoho and Square treat opening stock); once the shop has
   an item, Cash is the default again, and a choice the person made is never changed. This narrows ADR-174 decision 5 for the
   empty-shop case only.

## Consequences

Better: a new owner goes from the invitation to her first sale with one obvious tap on each screen, and the optional set-up waits
until she has sold something. No new route, no migration, no server change.

Worse: the staff shell reads one catalogue page on each start for a shop person (the same read Home and Sell already make, under
the same cache key), and one page of sales until the first sale is seen on that device. Two-step sign-in is now the plain choice
on the invitation; owners who want it turn it on there or later at Your two-step sign-in. A business that set up its logo before
selling sees the checklist only after its first sale.

Watch: an owner who really bought her first items that morning must switch Paid with to Cash, Mobile money or On credit on the
first item; every later item starts on Cash again.
