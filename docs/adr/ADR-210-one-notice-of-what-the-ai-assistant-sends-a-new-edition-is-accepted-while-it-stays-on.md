# ADR-210: One notice of what the AI assistant sends, and a new edition is accepted while the assistant stays on

## Status

Accepted (2026-12-22, issue #1364); the product owner approves the wording of each edition before it merges. Amends ADR-037 (the
acknowledgement, and "each with its own notice text" of its amendment of 2026-11-02) and ADR-176 (decision 4, the word list, and
its consequence about the link), and narrows what ADR-195 decision 3 sends. All three stay in force otherwise.

## Context

The notice an administrator accepts before switching the assistant on (`advisor-1` for lending, `retail-advisor-1` for shops) was
written when the morning brief was the only use. It said that only totals and counts are sent and that every text comes from a
reviewed list. Since then ADR-173, 176, 186, 189, 193, 195 and 199 added uses that send the words of a question, coded facts about
single loans, members, sellers and buyers, and the names of items and categories as typed, and that show the model's own sentences.
A business with both modules has one switch but accepted only one module's text.

Three smaller faults came up with it. The word list of ADR-176 refused ordinary questions ("How much money is out on loan?" for
"out"). An answer covers every branch the asker may see, while Insights, which it links to, opens on the branch chosen at the top.
And a refusal did not say which word stopped the question.

## Decision

1. **One notice per business, in `core.ai` (`AiNotice`).** One switch serves every module, so one text does: the paragraphs of the
   modules the business uses, one per use, under the version `assistant-<edition>-lending`, `-shop` or `-both`. It sits beside the
   switch because no vertical may read another's. It names each use as the screens do, says what goes, under which code, and what
   goes as typed, and says which words are the model's. Ask BMS from the help pages, reading a list or a photo, and the cash book
   sentence have switches of the platform's own; the notice says they are not covered.
   **It has a short part and a full list, under one version.** The short part (`short_text`) is always on the screen, for an owner
   on a small phone, and holds whatever an owner would be surprised by: figures about single people and loans, names that go as
   typed, the words of a question. The full list (`text`) opens under See everything that is sent, and the short part says that it
   is there and that accepting covers it. The stored digest is of both.
2. **Every sentence must be true of the code.** A change that adds a use, or a field to a prompt, changes the notice and raises
   the edition in the same pull request. `AiNoticeTest` pins each text to its edition by digest.
3. **A new edition never stops the assistant and is never taken as accepted.** A business that accepted an earlier version keeps
   the assistant. Whoever may switch it sees one line on Home, and the assistant's page shows the new text with a box to tick, says
   that an earlier notice was accepted and when, and that the assistant is still on. Accepting sends the same `PUT` with
   `enabled: true` and the version shown; `AiSettings.acceptNotice` replaces the user, the time and the text version, and the audit
   row keeps both. The same text again writes nothing. Turning a module on or off changes the version, so the business is asked again.
4. **Everyday words, by the same rule as before.** `FigureQuestionsService` keeps its report words and gains the ordinary words
   people put round them. A word that is also a name people here are given stays out, however ordinary (given, grace, price, early; said, among, too, night, never and million, each a name in
   Uganda or its neighbours), and a doubtful word stays out too. "Were", a report word and a common family name, is
   left out of what is sent where it can only be the verb ("how many loans were late") and stops the question anywhere else, so
   nobody is given the whole business's total for one person's.
   Short forms are spelled out first, so "haven't" leaves no "haven". An everyday word in the name of one shop or branch still
   stands for that place, and in two it stops the question, as before.
5. **A number that could be a phone, ID or account number stops the question.** Figures and number words are read together: seven
   digits or more in a row or spread through the question, however split, four figures or more in one that is no year, two
   groups of figures such as "772 123", or a number starting with 0 that is no date. Dates (05/12 and 01/12/26 too), years,
   numbers of up to three figures ("180 days late") and amounts in words still pass. "500,000" does not: in figures it cannot
   be told from part of a phone number, and the notice says only small numbers and amounts in words are sent. The refusal gives
   that reason and says to write the amount in words. An amount in
   words can stand beside a name that is also a listed word; we send it, since it is the asker's own guess and not a record, and
   the full list says so.
6. **What fewer than five buyers owe is not sent from Where money is leaking.** The overdue and over the limit findings stay on
   the owner's card in the app's own words. Totals, such as credit owed in the morning brief, are sent however few buyers are
   behind them, and the notice says so.
7. **A refusal shows the word and says what to do.** The word goes back to the asker alone, never to a log or a table.
8. **The answer says which branches or shops it covers**, read from the scope the figure was computed for: one branch, all branches, or the
   ones this person may see; and, for an officer, that it counts only their own loans. It then says what to choose in Insights to
   see the same. We did not make the link change the branch at the top: that choice is kept for the person across every screen, and
   a link that moved it would change the next screens without a word.

## Consequences

**Better:**

- What an administrator accepts is what is sent, for every module of the business, and the record says which text it was.
- Ordinary questions are answered, and a name still stops the question before anything leaves.
- A figure and the page it links to can be matched.

**Worse:**

- The full list is long: about 500 words for a lender, 620 for a shop and 820 for both. An owner may accept on the short part
  alone, so what goes in the short part is the choice that matters.
- Until an administrator accepts the new notice, the assistant sends what the earlier one did not say. The business is told, not
  stopped; nothing reminds it outside the app.
- A family name that is also an ordinary English word, such as Small, passes the word list, as a name that is a month already did.
- The list of names in the test is a sample, not every name. A few report words were names before this change (May, April, June,
  August, the weekdays, Will, Best) and still pass.

**Watch for:**

- A new use of the assistant with no paragraph here. The digest test catches a changed text, not a forgotten one.
- A new everyday word: check it against given names first, and add it to neither list if it is one.
