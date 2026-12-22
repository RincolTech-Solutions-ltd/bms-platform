# ADR-176: Questions about your own figures: the model picks a report, the application writes the answer

## Status

Accepted (issue #1148, phase 2 of #1144; merged with #230, "ask about my portfolio"). Builds on ADR-096 (Ask BMS and its
provider chain), ADR-037 (the AI assistant's switch, acknowledgement and caps) and ADR-173 (business figures go to a provider
only behind those settings). Keeps FR-AIA-07 for this path: a question that holds anything but report words and place
names is refused on the server, not scrubbed (decision 4).

Amended by ADR-210 (issue #1364): the everyday words added to the list, the refusal that shows the word, and the branches an
answer names.

## Context

An owner wants to type "how much did the main shop make this week?" or "how much did we collect in November?" and get the
figure, not a list of articles. A model that reads the figures and writes the answer can invent a number, and every figure
sent is business data leaving the server. The report services already answer these questions, scoped to the person asking.
A scrub that looks for capitalised names misses a name typed in lower case ("how much does okello owe"), so a scrubbed
question can still carry a borrower's or a buyer's name to a third-party provider.

## Decision

1. **The model only chooses.** A vertical hands `core.help.FigureQuestions` a fixed list of tools (one read-only report query
   each), the codes of the places the asker may name and the question. The model answers one JSON object: a tool, a place
   code or `all`, and a period from a fixed list (`today`, `this_week`, `last_month`, `month_11` and so on).
2. **The application writes the answer.** The vertical runs the chosen query under the asker's own permissions and branches
   (retail: the owner dashboard, the cash book's days and credit control; lending: the insights figures) and renders one or
   two fixed sentences with the figure and a link to the report screen behind it. No figure is ever sent to a provider and
   no model text is ever shown. A figure the asker may not see is never read into an answer: the answer says so
   (`not_allowed`). With no tool or no provider the answer says why in one line and links the closest report. Amounts are
   written by the kernel's one display form (`Money.display`), which applies the currency's exponent to the minor units, so
   125000 cents read `USD 1,250.00`, labelled with the currency the report itself returns. A currency the currencies table
   does not hold throws instead of being shown with no decimals. Expenses are read as one cash book query per shop for the
   whole period (`ShopDayCash.expenses`), never one per day, and labelled with the expenses report's own currency.
   Percentages keep their sign (`-0.2%`).
3. **Periods are worked out on the server** from the business date in the business's own time zone (the tenant profile's,
   for shops and for lenders alike), so no date is sent.
4. **Nothing leaves but codes and report words.** Every known place name becomes its code (`S1` for a shop, `B1` for a
   branch) first: the whole name, the name without a trailing shop, branch, store or outlet, and then any word of three
   letters or more that is in one place's name only and is not a report word, so "Talvina's shop" finds a shop named
   "Talvina's Shop" or "Talvina Fancy Store", the way an owner names a shop after the person who runs it. A word in two
   places' names names neither. A report word that is also a common name (a month such as May or June, the short months
   Jan, Mar, Dec and Sept, a weekday, "will") is taken as a report word only while no place name of the request holds it.
   Then every word left must be a place code of the request, a word of a fixed list of report words (sales, profit, owe,
   collected, this, week, November and the like), a number of one or two digits or a year; the question goes out rebuilt
   from those words alone. One other word, in any case, and nothing is sent: the answer is `not_sent` and says to ask with
   the shop or branch name and plain words. So no name the server does not code (a staff member, a buyer, a member, an
   item, a supplier) reaches a provider, whether it is capitalised or not, unless that name is itself one of the name-like
   report words (see Worse), and no figure or record text does either. This keeps FR-AIA-07's refusal for lending
   questions instead of replacing it with a scrub.

   **What leaves the server, plainly (the Lead's ruling on the third review of #1174).** The user message holds the place
   codes offered and the owner's question rebuilt from words that are each a place code or a word of the fixed report-word
   list (or a short number or a year). That is the owner's own wording, filtered, not a set of structured slots, and it is
   accepted as designed: only codes and words from the fixed report-word list go; anything else and the question is
   `not_sent`, with nothing sent and nothing charged. No figure, no name the server knows, and no record text goes.
5. **Gate, caps and limits.** Nothing is sent unless ADR-037's `AiSettings.active()` is true, an administrator's
   acknowledgement is on record and neither daily cap is used up, and a provider is configured. Every question takes the
   asker's Ask BMS hourly ticket (`help_ask_tickets`, kind `ask`). Every provider call is also charged to the AI assistant's
   caps like the other AI features: `AiGateway.charge` reserves it in `ai_calls` (purpose `figure_question`) before it is
   made, at the gateway's prices, and refuses it over a tenant or platform cap; `AiGateway.settle` then records what the
   provider reported (or keeps the reservation when it reported nothing, or gives it back when the call never left). A cap
   the administrator sets therefore stops these questions too. `core.help` reaches the gate and these two calls only
   through `LlmClient.Caps`, a nested type of ADR-096's neutral port implemented inside `core.ai` (`AiCaps`), so the rule
   that Ask BMS depends on nothing of `core.ai` but `LlmClient`, `LlmClientFactory` and `LlmException` (`NeverClaudeTest`)
   holds unchanged. `GET /help/ask/figures` says whether the box is shown.
6. **The chain is Ask BMS's** (Gemini, Groq, DeepSeek, never Claude), every call also reserved in `help_ask_spend` before
   it is made. The answer is checked inside the provider loop: prose, or a tool, place or period not offered, counts as a
   failed provider and the next one is tried; a plain `none` ends the chain as "unknown". The tool list is the system
   message, the same text on every call of a vertical, so a provider that caches a repeated prefix (Gemini and DeepSeek do
   it by themselves) serves it from its cache; the place codes and the question follow in the user message. A JSON answer
   (`response_format`) is used rather than the providers' own tool-calling fields, so the one OpenAI-compatible adapter
   serves all three. The output budget is 200 tokens, room for the object from a model that spends a few tokens first.
7. **The app first.** The box is on How do I...? for someone who reads the shops' sales and profit (`retail.sale.read` and
   `retail.profit.read`, since the shops' answers include profit) or a user of the lending assistant
   (`lending.advisor.use`). Asking by WhatsApp, a reply to the evening report, is not built: the relay has no inbound route
   and finding a business from a sender's number crosses tenants; it needs its own decision (pending ADR-178) and is the
   next slice of #1148.

## Consequences

**Better:**

- An answer's number always comes from a report the asker could open, and the link shows where.
- No figure, buyer, member, staff, item or supplier name reaches a provider, in any case, apart from a name that is
  itself a month, a weekday or "will", and the prompt is small and cacheable.
- An owner can ask about a shop named after a person by that person's name ("Talvina's shop").
- These questions count on the AI assistant's caps and in its call log like every other AI feature.

**Worse:**

- Only the questions the tools cover are answered: six for a shop (sales, profit, expenses, the shop that sold most, stock
  value, who owes), four for a lender (outstanding, arrears, collected, disbursed). Anything else gets the closest report.
- A question with a word outside the list (a typo, a name, a word the list lacks) is not sent at all; the person is told to
  rephrase. The list grows by review when real questions show a missing word.
- The link opens the report screen, not the report already filtered to the shop and period asked.
- A call is counted twice over: in `help_ask_spend` (Ask BMS's provider spend and the DeepSeek monthly cap) and in
  `ai_calls` (the assistant's daily caps, at the gateway's prices).
- Expenses add up at most 93 days at a time; a longer period answers `period_too_long`.
- Only place names are known to the server here. A buyer, staff member or member whose name is a month (or a short month
  such as Jan), a weekday or "will" (Sunday, May) and who is not in a place name passes as a report word: "how much does
  sunday owe" leaves as those words and is answered as the day, not the person. No figure or record text leaves with it.
- The question leaves as the owner's own words, filtered against the list, rather than as structured slots (decision 4);
  the Lead accepted this as designed.

**Watch for:**

- A new tool must be added to the vertical's list and to its renderer; the model cannot reach a query the list does not name.
- A new report word goes into `FigureQuestionsService.VOCABULARY` only if it can never be a person's name; one that can
  (a month, a weekday) also goes into `NAME_LIKE`.
- Shop names shorter than three letters are not turned into codes (they would match inside words), so a question that
  names one is not sent.
