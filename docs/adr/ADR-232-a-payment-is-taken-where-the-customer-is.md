# ADR-232: A payment is taken where the customer is

## Status: Accepted

Issue #1510, part of #1501. Amends ADR-228 (point 4: Record payment is on the customer too, not only on the sale) and ADR-033 (the form
of a payment on account leaves the account page). No migration, no endpoint, no permission.

## Context

Customers who owe and Collect credit could call and remind, but a person with the customer's money in hand had to leave, find the sale in
Credit sales and pay it there. With customer accounts on, the account had a form of its own, with the same three questions drawn a second
time. The pages of what customers owe lit two different tabs.

The server has two ways to take the money. With the `customer_accounts` capability on, `POST /retail/customers/{id}/payments` shares one
payment over several sales, the oldest first or as the person chooses. Without it, `POST /retail/sales/{id}/payments` pays one sale.

## Decision

1. **One page takes the payment:** `/staff/retail/credit-sales/pay/$customerId`, named Record payment. The button opens it from Customers
   who owe, Collect credit, the customer opened in Credit sales, and the account. It shows for a person who may record a payment
   (`retail.sale.create`) and read what is owed (`retail.sale.read`), while something is owed. Its Save payment is in the bar at the bottom
   with the amount (ADR-229), and after it the person is back where they were.
2. **No new rule for money.** With customer accounts on, the page is the payment on account, and the page shows which sales the money pays
   before it is saved. Without them the person taps the sale the money is for, the oldest first, and pays that one with the form of the
   sale. The app never splits one amount over several sales by itself: several requests could stop half way.
3. **One set of questions.** The amount, How is it paid? and Date received are one part (`PaymentFields`), drawn by the payment on one sale
   and by the payment on account.
4. **Never more than can be paid.** The most that may be paid counts only the shops where the person may take payments, leaves out sales
   brought in from the old records, and takes off payments kept on the phone, also after they were sent, until what is owed is read
   again (ADR-152, decision 7). The form's own request on its way takes nothing off. What is left out is said with its reason, and
   where a page knows that none of it can be paid by this person, Record payment is not there. The server checks all of it again.
5. **Never twice.** One request at a time and one key for each payment, as before. A request that failed is sent again with the same amount and the
   same key. After a payment on one of several sales the list of the sales is shown again, with what the server answered is left of the
   sale just paid while the sales are read again. Opened again before the new figures are read, the page waits for them while online. Offline it shows
   the last loaded figures and says that they were loaded earlier and the customer may owe less (issue #1571: figures put back from the
   phone are old, which does not mean that something was saved since); the server checks the payment
   when it is sent. A kept payment sent while another is on its way comes off until the sales are read again: too little may be offered for
   a moment, never too much. "Saved on this phone" stays until the person presses Done. The next sale is never opened by itself, so a hurried second press pays nothing.
   A sale tapped is a step of its own: Back returns to the list, and the focus goes with what is shown.
6. **What was paid is what is said.** The page shows which sales the money will pay from what it last read. When a payment is
   saved online and the server answers that it paid other sales or other amounts, the page lists what was paid before the person leaves.
   It gives no reason, since it does not know one. A payment kept on the phone and sent later says nothing: the page is gone by then, and
   the account shows which sales it paid.
7. **A day or a shop nobody chose is not kept.** Left alone they are today and the shop in use when the payment is saved (ADR-231, point 6
   as amended). The amount and the way of paying are kept with them once the person has changed something.
8. **Every page of what customers owe lights the same tab** (Money): Credit sales, Record payment, Customers who owe, Credit control,
   Collect credit, Customer accounts, one account and Customer ageing (`page-home.ts`). A page with a row of its own in the side menu keeps
   that row lit.
9. **A total says its shops** on each of these pages. A customer opened in Credit sales counts the shop chosen at the top; Record payment
   counts every shop the person may read, and both say so.

## Consequences

- Money is taken in two taps from any list of customers who owe.
- On the account the form is one tap further away than it was. The account opens on what is owed, with Record payment under it.
- A payment kept on the phone before this change and refused later opens its form on the new page (`fixTarget`).
- Without customer accounts a customer who pays for three sales at once is three payments. A business that wants one turns customer
  accounts on.
- A buyer who is only a name typed in with a sale has no customer record, so there is no page to open: the payment is taken on the sale,
  one tap from their name in Credit sales.
