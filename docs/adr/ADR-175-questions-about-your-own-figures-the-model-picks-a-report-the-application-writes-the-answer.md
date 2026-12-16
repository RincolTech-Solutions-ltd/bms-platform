# ADR-175: Questions about your own figures: the model picks a report, the application writes the answer

## Status

Accepted (issue #1148, phase 2 of #1144; merged with #230, "ask about my portfolio"). Builds on ADR-096 (Ask BMS and its
provider chain), ADR-037 (the AI assistant's switch, acknowledgement and caps) and ADR-173 (business figures go to a provider
only behind those settings). Amends FR-AIA-07 for this path: a question is scrubbed, not refused (decision 4).

## Context

An owner wants to type "how much did Esther's shop make this week?" or "how much did we collect in November?" and get the
figure, not a list of articles. A model that reads the figures and writes the answer can invent a number, and every figure
sent is business data leaving the server. The report services already answer these questions, scoped to the person asking.

## Decision

1. **The model only chooses.** A vertical hands `core.help.FigureQuestions` a fixed list of tools (one read-only report query
   each), the codes of the places the asker may name and the question. The model answers one JSON object: a tool, a place
   code or `all`, and a period from a fixed list (`today`, `this_week`, `last_month`, `month_11` and so on). The application
   checks it: a tool, place or period not offered counts as a failed provider and the next one is tried; `none` is
   "unknown".
2. **The application writes the answer.** The vertical runs the chosen query under the asker's own permissions and branches
   (retail: the owner dashboard, the cash book's days and credit control; lending: the insights figures) and renders one or
   two fixed sentences with the figure and a link to the report screen behind it. No figure is ever sent to a provider and
   no model text is ever shown. A figure the asker may not see is never read into an answer: the answer says so
   (`not_allowed`). With no tool or no provider the answer says why in one line and links the closest report.
3. **Periods are worked out on the server** from the business date, so no date is sent.
4. **What leaves.** Every place name becomes its code (`S1` for a shop, `B1` for a branch) before anything else; the rest is
   scrubbed as an Ask BMS question is (phones, ID numbers, emails, figures of four or more digits, other capitalised names).
   For lending this replaces FR-AIA-07's refusal with the same scrub: no figure, member or loan is in the prompt and nothing
   the model says is shown, so a scrubbed question is enough. A member's name typed in lower case is not found by the scrub;
   it is never stored and it changes nothing the person sees.
5. **Gate and limits.** Nothing is sent unless ADR-037's `AiSettings.active()` is true, an administrator's acknowledgement is
   on record and neither daily cap is used up (as ADR-173), and a provider is configured. Every question takes the asker's
   Ask BMS hourly ticket (`help_ask_tickets`, kind `ask`) first. `GET /help/ask/figures` says whether the box is shown.
6. **The chain is Ask BMS's** (Gemini, Groq, DeepSeek, never Claude), every call reserved in `help_ask_spend` before it is
   made. The tool list is the system message, the same text on every call of a vertical, so a provider that caches a
   repeated prefix (Gemini and DeepSeek do it by themselves) serves it from its cache; the place codes and the question
   follow in the user message. A JSON answer (`response_format`) is used rather than the providers' own tool-calling
   fields, so the one OpenAI-compatible adapter serves all three.
7. **The app first.** The box is on How do I...? for a reader of shop sales (`retail.sale.read`) or a user of the lending
   assistant (`lending.advisor.use`). A reply to the evening report on WhatsApp is not built: the relay has no inbound route
   and finding a business from a sender's number crosses tenants; it needs its own decision (pending ADR-176).

## Consequences

**Better:**

- An answer's number always comes from a report the asker could open, and the link shows where.
- No figure, buyer, member or staff name reaches a provider, and the prompt is small and cacheable.

**Worse:**

- Only the questions the tools cover are answered: six for a shop (sales, profit, expenses, the shop that sold most, stock
  value, who owes), four for a lender (outstanding, arrears, collected, disbursed). Anything else gets the closest report.
- The link opens the report screen, not the report already filtered to the shop and period asked.
- The AI assistant's daily caps are checked, not charged; the spend is in `help_ask_spend` with Ask BMS's.

**Watch for:**

- A new tool must be added to the vertical's list and to its renderer; the model cannot reach a query the list does not name.
- Shop names shorter than three letters are not turned into codes (they would match inside words), so such a shop is asked
  about as "all".
