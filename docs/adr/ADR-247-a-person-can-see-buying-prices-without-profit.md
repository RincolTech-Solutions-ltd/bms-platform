# ADR-247: A person can see buying prices without profit

## Status: Accepted

Issue #1652. Amends ADR-055 (retail roles) and ADR-020 decision 10 (cost and profit fields). Builds on ADR-017 (each permission has its own
branches). Migration `V202`.

## Context

An owner wants a supervisor to see what the goods cost and what the stock is worth at cost, to check deliveries and shelf prices, and does
not want that person to see the profit. The app could not do it: one permission, `retail.profit.read`, opened every buying price together with
every profit figure, and only an administrator holds it. The other way was to make the person an administrator, which shows everything.

## Decision

1. **A new permission, `retail.cost.read`.** It shows buying prices and the stock value at buying price, and no profit.
   `retail.profit.read` stays as it is and keeps showing cost and profit together, so nobody who has it sees less.
2. **A new role on top of another, `retail_costs`, "Can see buying prices".** It holds that one permission. An administrator gives it, per
   shop, as a tick on the invitation or as another role under Change roles, like Purchasing and the till (ADR-055).
3. **`retail.profit.read` stays the rule everywhere; only the places named here ask the new question** (`RetailCatalogue.maySeeCost`):

   | Place | What the person sees | Shop |
   |---|---|---|
   | Items, one item, the sizes of an item | the last price paid | one for the business |
   | Price history of an item | the old and new buying price | one for the business |
   | Export of Items | the buying price column | one for the business |
   | My stock and Prices and stock, one shop or all | the average buying price | per shop |
   | The item's own page | the average buying price of each shop | per shop |
   | My stock by category or shop, and its Export | what the stock cost | per shop |
   | Stock value, and its Export | buying price and value at buying price | per shop |

4. **A figure kept per shop shows only for the shops of the tick; one kept for the business shows with a tick at any shop.** The average
   buying price and the value of the stock are per shop. The last price paid for an item, and its history, are kept once for the whole
   business, so a person given the tick at one shop sees them although a delivery to another shop may have set them. The words on the
   screen say so. A total over several shops is sent only when the person may see every shop in it.
5. **An answer that holds both is split field by field.** Stock value sends the cost, and leaves out the value at the selling price, the
   expected profit, its percent, and the stock account of the books with its difference. My stock grouped sends what was paid, and leaves
   out what it sells for. The value of the stock at the selling price stays the owner's figure (ADR-055 decision 5): beside the cost it is
   the expected profit of the shop in one subtraction.
6. **Everything else stays with `retail.profit.read`**, also where the figure is a cost and no profit. A cost of goods on a sale or a
   movement is the profit of that sale, one subtraction away. Costs of usage, damage, counts and transfers, purchases that other people
   made, landed costs, the dashboard, Stock health, margins, prices to check, minimum profit, the evening report, Download my data and
   the AI assistant do not change.
7. **Reading only.** The role adds no item (ADR-174 still asks `retail.profit.read`), types no cost, changes no price, and opens no purchase.
8. **The person must see selling prices.** The tick is offered for Sales person and Supervisor. A storekeeper sees no prices at all, by the
   owner's decision in ADR-055, and a branch manager sees none in the shop module. If the role reaches such a person all the same, the
   server shows no buying price. *Offering it to a storekeeper was the other way:* it would show the more sensitive price to a person who
   is not shown the price on the shelf.
9. **It counts at once.** The server reads a person's roles on every request, so a tick given or taken off counts on the next one,
   with no new sign-in. The app reads what the person may see again when it opens or comes back to the front, and then throws away what
   the phone kept under the old rights (ADR-116).

## Consequences

**Better:** an owner can let a supervisor check costs and keeps the profit to themselves. A new screen shows no cost by mistake, because the
new permission counts only where a place was moved on purpose. `RetailBuyingPricesIT` compares every other read with and without the tick.

**Worse, and said openly:** a person who sees the buying price and the selling price of an item can work out the profit on that item. The tick
hides the profit figures and the reports, not the arithmetic. The invitation and the role's own words say this before it is given. With the
quantity sold, which a supervisor sees, the same person could work out a near figure for a day by hand. The heading of a category on My stock
adds up selling prices for everybody who sees them, as before, so beside the cost of that category the same subtraction is possible.

**Watch for:** a new answer that carries a cost asks for `retail.profit.read` until somebody decides otherwise and adds the place to the table
above. A place that shows a cost beside a figure from which the profit follows (a sale line, a margin, a floor) must not move. Do not
read the role's name in a check; ask `maySeeCost`.
