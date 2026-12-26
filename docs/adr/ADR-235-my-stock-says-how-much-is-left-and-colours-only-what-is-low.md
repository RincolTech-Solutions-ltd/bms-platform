# ADR-235: My stock says how much is left, and colours only what is low or finished

## Status: Accepted

Issue #1512, part of #1501. Amends ADR-216, decision 3 (the chips of My stock) and decision 7 (the line of an item), for My stock and Items on
a phone. The header that slides away, the Filter sheet, By category and By shop stand as they were.

## Context

An item on My stock was three figures under three headings: In stock, Buying price, Selling price. All were as large and as dark as each
other, so a person looking for what had run out read every line. Low stock and Out of stock were two chips with no count, so nobody knew
whether to tap them. A phone with no internet could not answer them at all unless they had been opened before.

The server already decides what is low and what is out (ADR-077, ADR-203): the level of the item or of the business, held before, sold
lately. The app must not decide it a second time.

## Decision

1. **A row says one thing first: how many there are.** The name and the quantity stand on the first line, both prices in one grey line
   under the name. There are no headings over the list, since each row says what its prices are.
2. **A colour only where the person must act, always with its word.** Out of stock and Below zero in red, Low in amber, under the quantity.
   An item the shop never held says None yet in grey, because it is not finished. A price under the buying price is said in words with a sign.
3. **All, Low and Out are one choice, each with how many it holds** (`CountChips`). Every other filter that is on is a chip after them.
4. **The two lists the server gives for low and out decide the counts, what a chip shows and the word on a row.** The app reads the list,
   then those two for the same shop, and narrows the list on the screen by them (`useStockLevels`, `stock-rows.tsx`). So the three always
   agree, a chip answers at once, and it works with no internet once the lists were read. No route changed. The words cannot be worked out from
   the list itself: a row carries its quantity, not its level, nor whether the shop ever held it or sold it lately.
   - **A list speaks only for quantities it is as new as.** The phone remembers since when each quantity has been what it is. A quantity that
     changed after a list was asked for gets no word from it and there is no count until the list is read again, which happens by itself. A
     search, or a read that changed nothing, makes no list old. Out of stock is never said above 0. If the lists cannot be read, the page says
     so, on All too, with Check again.
   - **Only the ids are kept,** under a key of their own (`stock-level`), so they never push My stock itself out of the copy kept for reading
     offline (ADR-116), and no reader of the stock lists takes them for rows.
5. **The item's page opens on its quantity** at the shop in use, with the average buying price under it, then the other shops, then the
   movements as rows. A quantity of 0 is called Out of stock only when the server's list for that shop, asked for this item alone, says so. Change is the one main button, in the bar at the bottom (ADR-229). On My stock Change is the first thing in an opened
   row.
6. **Margins opens on the profit on a laptop too, and Margins and Stock health have chips** that show one part at a time. All stays first and
   shows what the page showed before. Other days keep the part chosen.

## Consequences

**Better:** what is low or finished is seen without reading a number, and how many there are is known before a tap. Low and Out open at once.

**Worse:** My stock asks for two more lists after its own, and again when a quantity changed. They hold only the items at that level, and
the first rows never wait for them. Items on a phone asks for the same two, again after each page of 50 that brings items not seen yet.
Until they are here the chips have no count and a quantity of 0 says Out of stock in grey. If they cannot be read, Low and Out say so.

**Watch for:** Low includes a finished item only if it sold within the selling window (FR-RET-139), as the number on the My stock tab counts
it; a finished item with no recent sale is in Out and not in Low. So Low and Out do not add up to anything. My stock draws every row of a
shop: no shared part draws only those on the screen. When the lists arrive only the rows whose word changes are drawn again. My stock has no large figure of money: the answer there is how many are low and out, and what the stock is
worth stays the first row of By category and By shop. The item's page says Out of stock and Below zero, not Low, because its answer from the
server does not carry the level.
