# Price list cards on a phone, follow-ups (issue #1081)

`price-list-cards-412.png`: the Price lists page at 412px with a list open, after the follow-ups to issue #1077. Each
price card now shows its first day (as the table's First day column does), dates read in words ("13 Dec 2026") on
the card and the table, and the cards sit straight on the page: the
list round them has no border, padding or tint of its own, so a card no longer has a double border. The first price is
under the floor a sale from this list would use, so a cost reader sees "Below the lowest allowed price (UGX 105,000)".
Made by `SHOT=1 npm run test:layout -- layout/price-list-cards.layout.test.ts` from `frontend/` with fabricated data.
