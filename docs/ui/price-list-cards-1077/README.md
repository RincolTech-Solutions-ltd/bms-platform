# Price list cards on a phone (issue #1077)

`price-list-cards-412.png`: the Price lists page at 412px with a list open. Each price is a card (item, unit, from
quantity, selling price, status, End) instead of the wide table, and the page does not scroll sideways. The first price
is under the floor a sale from this list would use, so a cost reader sees "Below the lowest allowed price (UGX 105,000)";
an allowed price shows nothing. Made by `SHOT=1 npm run test:layout -- layout/price-list-cards.layout.test.ts` from
`frontend/` with fabricated data.
