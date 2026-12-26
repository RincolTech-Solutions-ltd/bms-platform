# ADR-238: A setting is a row that says what is set, and a page before sign in asks one thing

## Status: Accepted

Issue #1515, part of #1501. Amends the branding detail of FR-TEN-08 (what the top of a page shows before the business is known) and the
member area of ADR-009.

## Context

Business set-up was one long form: every box open, one Save in the middle that did not say what it saved, and a grid of pictures for the other
pages. SMS wording showed every message as an open editor and asked the server for a preview of each one on opening, with words of our own
making (placeholder, test sink, platform). A shop that does not lend read about members, loans and savings there. Before sign in, a business's
address showed the maker's logo until the business was read, the welcome page gave a member area that is not open the same weight as Staff
sign-in, a tour covered the form of Find your sign-in page, and an address with no page showed two words in English for programmers.

## Decision

1. **A setting is a row.** What is typed (name, colour, footer, hours, limits, the words of a message) is a `FoldedRow` that says what is set now
   and opens in place. A switch stays a `SettingRow` (rule 64). A row whose value the page refuses stays open, so the reason is in sight.
2. **What is typed waits for the bar.** Undo and Save stand in the `ActionBar` only while something is typed and not saved. A switch, the
   logo and a date save at once, as before. A row with something typed says Not saved yet. What goes wrong is told in sight: a refused Save
   right above the bar, with the focus (`BesideSave`), a refused switch, date or logo in its own row or line. The version rules of ADR-221 and the notice to accept before SMS are untouched.
3. **A shop sees no lending words.** SMS wording lists the messages of a module only when that module is on, and the savings receipt and the
   member filter show only to a lender. A message no group knows is still listed, under Other messages, so nothing disappears unseen.
4. **A preview is asked only after typing.** The list already carries the sample and its measure of the saved words.
5. **One logo rule.** At the top of a page: on a business's own address that business, or nothing while it is not known or could not be read; on
   the maker's own pages the maker. The maker is at the foot of every page, as before.
6. **An address with no page** says "This page is not here" and has one button on: Home in the staff area, the first page elsewhere.
7. **A page before sign in asks one thing.** One main button; the other ways are links in rows at least 48px high. The member area is not open yet,
   so it says so in one line and is a quiet link of a lender's welcome page. No tour starts by itself before sign in. On the application the
   codes and the message are folded, and open when a link filled a code in or a box needs a look.
8. **Rights, the rules of sign-in and of two-step sign-in, and the install page do not change.**

## Consequences

- Set-up on a phone starts with four short rows instead of four open boxes; changing one is one tap more.
- Opening Wording sends one request instead of one for each message.
- A new message kind needs a line in `GROUPS` (`areas/staff/sms/state.ts`) to stand in its own group. One of a new lending kind would show to a
  shop under Other messages until then.
- The list of numbers that get no texts is rows, not a table that scrolled sideways on a phone.
- `layout/public-pages.layout.test.ts` and `layout/settings-pages.layout.test.ts` hold these pages at 320 px with large letters, 390, 1366 and
  1920 px, light and dark.
- Left for later steps of #1515: the Staff and Branches pages, the AI assistant's words, the wholesale and supplier paper pages and the operator
  pages.
