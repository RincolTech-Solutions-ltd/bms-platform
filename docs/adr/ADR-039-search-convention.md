# ADR-039: One search convention: a shared kernel matcher, folded text and phone digits in the database, no search index under row-level security, and a live search hook in the PWA

## Status

Proposed (issue #241; spec `docs/specs/search.md`). Builds on ADR-003 (row-level security and branch
scope stay the only authority over which rows exist), ADR-009 (the PWA) and ADR-028 (indexes are
measured and added in expand-only migrations). Chapter 7 section 7.6.1 holds the contract.

Amended 2026-12-26 (issue #1548): lists of items follow the phone's own item rule instead of decisions 2 and 4; see decision 10.

Amended 2026-12-29 (issue #1731): what a screen may keep on show while the answer to a new choice loads; see decision 11.
Amended 2026-12-30 (issue #1749): the same rule on All sales, Credit sales and the retail summary; see decision 11.

## Context

The owner requires search on all screens to be robust, comprehensive and realtime. The audit
(`docs/specs/search.md` section 1) found ten different ways to match: a phrase `ILIKE` here, a prefix
there, a phone suffix on members only, a backslash not escaped in one query and the percent sign deleted
in another, no accent folding, no multi-word search, no ranking. On the screens, half submitted with a
button, half sent a request per keystroke with no pause and no cancel, one debounced at 300 ms, and none
announced its result count or said "Searching". Three open decisions follow from fixing this: where the
matching lives, how a ranked order pages, and how a search stays inside what the caller may read.

## Decision

1. **One matcher in the shared kernel.** `kernel.Search` parses the text once (trim, at most 100
   characters and 6 terms) and, given the columns of an entity, returns a SQL condition, a rank
   expression and their named parameters. A repository appends the condition to its own query with
   `AND`, next to the branch predicate and its other filters; it never replaces either. Row-level
   security and branch scope are therefore untouched: a search can only narrow what the caller could
   already list.
2. **Matching rules, the same for every entity.** Case and accent insensitive; the text is split on white
   space and every term must match somewhere (AND) in a name, code, number or reference column; `%`, `_`
   and the backslash are literal; a term of four or more digits (and a whole text that looks like a phone
   number) also matches the digits of a phone column: the typed digits anywhere in the number (so the last digits of
   a number work), and, when the text starts with `256` or `0`, the rest of it at the start of the number written
   with `256`, with `0` or with neither (a free-text contact is kept as typed). The length is checked before
   anything is removed, so "0772", "0700" and "+2567" are searches; the rest is never matched in the middle of a
   number, so a four digit term such as 0123 does not match every contact with 123 in it. Spaces in a phone-like
   text are separators: "07 00" is the number 0700. A four digit term that is not a phone, a year or a receipt
   number, keeps its text match and rank.
3. **Folding in the database, not in Java.** Two immutable SQL functions (migration V40): `bms_fold(text)`
   lower-cases and removes Latin accents with a fixed `translate` table written in both cases (a text of one byte
   per character is only lower-cased); `bms_digits(text)` keeps the digits. Both the column and the text go
   through `bms_fold` in the same statement, so the two sides can never disagree. They are written as plain
   expressions without `STRICT`, so the planner inlines them and a folded column costs about what `lower()` costs.
   The `unaccent` extension is not used: it is not immutable, needs a second extension, and its table is far
   larger than East African names need.
4. **Ranking.** The rank is 0 when a name or code starts with the whole text (or a phone starts with the
   digits), 1 when the whole text starts a word in it, 2 when every term starts a word in it (several terms), 3
   for any other match. So "buyer b" puts "Test Buyer B" first and "john k" puts "John Kato" first, with the other
   rows that match every term after them. A searched list orders by
   rank, then by the list's usual key (member number, code, name, creation, newest first for investments).
   The sales history keeps its time order and uses the condition only.
5. **The rank travels in the cursor.** The lists page by keyset, so a ranked order needs the rank in the
   keyset: `(rank, usual key) > (cursor rank, cursor key)`. A searched list's cursor is the usual cursor behind
   a marker and the rank (`Search.wrap` adds them, `Search.unwrap` removes them), and the repository selects
   `search_rank` so the service can read the last row's rank. The cursor also carries a short hash of the
   normalised text, so a cursor can only continue the search it came from; one issued for another text, or of the
   other kind (an unsearched cursor with a search, a searched one without), is 400 `malformed_request` with the
   advice to restart the list, never a silently wrong page. The PWA cannot send one: the term is in the query
   key, and the Load more button is disabled while the list on screen is the previous answer. A searched page
   is a subquery that selects `search_rank`, with the keyset condition and the order outside it, so the rank is
   worked out once per row; the inner query ends in `OFFSET 0`, which stops the planner flattening it
   and putting the rank back into the keyset condition. The sales history, which keeps its time order and carries no
   rank, ties its cursor to the text the same way.
6. **Columns the list does not show are guarded.** The loan, savings and investment lists match the member's
   phone and national id only for a caller who holds `lending.members.read` at the member's branch (a `guarded`
   column group with the caller's member scope as its predicate). A caller with only `lending.loans.read` cannot
   use a loan search to confirm that a phone or id exists. No search matches cost, profit, balances or any other
   column behind a permission.
7. **No search index.** A trigram index was the plan and was measured out. The application reads every table as
   `bms_app` under forced row-level security, and the planner may use a user qual as an index condition only when
   it is leakproof. No text search operator is (`textlike`, `texticlike`, `lower`, `translate`, the trigram
   similarity operators are all marked not leakproof; only equality and `starts_with` are), so a trigram index,
   the two that V1 and V10 created included, is used by the owner role and never by the application. The
   search is a filter over the tenant's rows, as ADR-028 already found for `ILIKE`. Measured through the API on a
   laptop with `SearchScaleIT` (25,000 sales, 12,000 members, 6,000 products, 800 credit buyers; medians of five
   calls): a search that matches nothing, and so reads every row, takes 11 to 20 ms, a phone search 25 to 60 ms, any
   other 3 to 22 ms. What can be kept small is the cost per row: `bms_fold` is inlined with an ASCII fast path
   (decision 3), a column in another table (the credit buyer behind a sale) is reached through an uncorrelated
   subquery that runs once per statement and not once per row, and the rank is worked out once per row (decision
   5). The old indexes are unused write cost and can be dropped by a contract migration. If a measurement ever
   shows a real problem, the indexes the application role can use are the ones on leakproof operators, which means
   equality and `starts_with`; see the last point of Consequences.
8. **One hook in the PWA.** `app/ui/useLiveSearch` owns the typed text and the settled term: 250 ms pause
   (Enter settles at once), trimmed and collapsed, a minimum length per screen, paging back to page 1 when the
   term changes, an optional mirroring in a URL parameter that no screen uses (a name or a phone must not reach the history or the Referer header), Escape and a Clear button. `SearchBox` adds the label,
   the clear button and a polite live status ("Searching", "12 results", `No results for "x"`); `SearchResults`
   keeps the previous list in place, dimmed and marked busy, until the new answer arrives (`placeholderData:
   keepPreviousData`, so no flicker); `NoResults` names the text and offers Clear; `Highlight` marks the matched
   words. The term is part of every query key, and every search request receives React Query's `signal`, so a
   request whose key lost its observer is aborted and a stale answer can never replace a newer one.
9. **Parameter names stay.** `q` on the lending lists, `query` on the retail lists, `buyer` on the sales list,
   as the client and the contract already have them. Chapter 7 section 7.6.1 records the convention; renaming
   is not worth a breaking change.
10. **Items follow one rule on the phone and the server (issue #1548).** The phone filters the item list it holds by the rule of
   issues #1544 and #1546 (`itemFilter.ts`), and asked the server when it found nothing, which then matched letters anywhere. The
   columns of an item list are now marked `Fields.wordStart()` and `Search` builds that rule in the database:
   - A typed word matches only at the start of a word of the name, the category or another name: at the start of the text or after a
     character that is neither a letter nor a digit. It is never looked for in the code.
   - The whole code, its case folded and runs of spaces made one, always finds its item. The start of a code does so only when the
     typed text has a digit or a dash.
   - Order: the whole code (rank 0), a name that starts with the first word (1), its own name or category (2), the start of a code
     (3), found only with another name (4). Inside a rank the list keeps its usual order, the code; the phone's held list is in name
     order, so there the two can differ.
   - The first 12 different words count, compared folded, and the rest of the text is ignored, on the phone and the server alike
     (`Search.MAX_ITEM_WORDS`, `MAX_ITEM_WORDS`). Without a limit a text of 33 or more different words took over 5 s on names made for
     it, since PostgreSQL keeps 32 patterns ready on a connection, and ten such searches together could hold every connection. The
     words are PostgreSQL patterns (`~`) sent as parameters, with each character that means something in a pattern escaped, and folded
     by `bms_fold`. A name kept with loose accents is composed first.
   - The last digits of a code alone find nothing ("0007" does not find BLN-0007), nor do letters inside a word ("bulb" does not find
     "Lightbulb"): that is the rule of issue #1544. The whole code, its start or a scan finds the item.
   - A letter or a digit is what the database calls one (`[:alnum:]`); the phone uses `Alphabetic` and `Nd`, so a fraction or a raised
     digit is neither on both sides and "inch" finds "½inch Pipe". What still differs, none of it seen in a shop's names: a capital
     Greek sigma at the end of a word becomes the end form in the browser only, the Turkish capital I with a dot is lowered to two
     characters there, a capital letter outside the folding table may be lowered by one side and not the other, and a letter of an
     alphabet newer than the database's letter table counts on the phone only.
   - One file of cases, `frontend/src/app/ui/itemFilter.cases.json`, is run against the phone's filter and against the database, so a
     change on one side alone fails a test.

   It is still a filter over the tenant's rows (decision 7): no migration and no index. A pattern costs more than `LIKE`: in CI
   (`SearchScaleIT`, 6,000 items, through the API as `bms_app`) a search that finds nothing went from 10 to 27 ms and one of three
   words from 17 to 45 ms, the second figures with two other names on every item, which the first had not; the slowest item search
   took 57 ms. People, documents and other lists keep
   decisions 2 and 4, where a part of a name or a number is what is typed. The "is this item here already?" hints of the item form
   (`EntryChecksRepository`) stay wide on purpose: they must find a name written another way.
   Typed text is now split at every kind of space and its loose accents are composed for every list, as the browser already did.

11. **Old figures never stand as those of a new choice (issue #1731).** The answer before is kept on show, dimmed, only while a search
   or a filter of the same list loads, and a total of the last filter goes at once, because it is another sum. Another period, shop or
   way to group keeps nothing: the screen says Loading. The one exception is a part that is the same under both choices, such as the
   totals of the delivery fees under another Group by. With no internet the next answer does not come, so the lending lists and the
   grouped lists keep nothing and say so. This holds on Made so far, Loans, Controls, Delivery fees and cancellations, and the lists
   opened level by level (`list-chain.tsx`). `sameBranch` and `ReadWaiting` are the shared pieces.
   Issue #1749 brings All sales, Credit sales (by level, one by one and Who owes) and the retail summary under it. There only a typed
   search keeps the last rows, dimmed, without the sum of them all (`heldWhile` in `held-answer.ts`); another way of paying, item or
   salesperson says Loading too. Who owes keeps its totals under another Late, Due soon or Later, because they are the same under each.
   The summary keeps the figures of the days picked before, under the name of those days and "Loading the days you picked", as since
   issue #428; another shop, or no internet, takes them away. While a list of All sales or Credit sales loads,
   or after it failed, Export asks for the new choice and for everything opened on the way, never for the last days.

## Consequences

**Better:** every screen finds what a person types the way they wrote it (a phone with spaces, a name without its
accent, words in any order); the order puts the likely row first; one place to change the rules; no screen can
send a request per key or show an older answer over a newer one; a person using a screen reader hears the
result count; the cost of search is bounded (100 characters, 6 terms, a few milliseconds per thousand rows).

**Worse:** several words are now an AND of terms, not a phrase, so a short word such as "b" matches widely
(the narrowing is the point, and the status line shows the count); a ranked cursor is longer and tied to the
text, and a one-letter word such as "b" is a substring match, so "buyer b" still returns every buyer (the
whole phrase comes first; the original expectation of a single row cannot hold under an AND of terms);
`bms_fold` covers Latin accents only, not Greek or Cyrillic, and not `ss` for the German sharp s; every
search is a filter over the tenant's rows (decision 7), so a tenant with hundreds of thousands of products or
members will feel it.

**Watch for:** a new list must use `Search` and its `Fields`, never a new `ILIKE`; a new searched column that is
not shown on the list needs a guard (the members list matches a national id or phone in part for a caller who may
read members, the same permission that opens the member; a caller without it does not match them); a change to the accent table of `bms_fold` is a new function, not an edit of
V40, because an index built on the old one would go stale; a screen that groups its list by category must
not decide the groups' default from a kept placeholder list (`useCategoryGroups` takes `pending`); if a table outgrows the
filter scan, the ways out are a stored folded key searched with `starts_with` (the one leakproof pattern operator)
for the prefix case, or reading through a role that may use the index with the tenant predicate written into the
query, which is a decision of its own (ADR-003).
