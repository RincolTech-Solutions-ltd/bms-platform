# ADR-212: Our code writes every sentence, and the assistant only chooses among true ones

## Status

Accepted (2026-12-23, issue #1375). Amends ADR-193 (decision 4, the weekly note, ends), ADR-195 (decisions 3 and 5, the AI half,
ends), ADR-199 (Explain this) and ADR-211 (how refusals are counted, a remake a cap refuses). All stay in force otherwise.

## Context

Four uses showed the owner sentences the model wrote: lending's Explain this, the weekly note of Loans to watch, Where money is
leaking and the profit's Explain this. Our checks asked whether a number was sent, not what it was said of. Of 20 saved answers of
lending's Explain this, 7 held a claim that was untrue or had nothing behind it, for example "Officer B holding UGX 14,000,000
across 43 loans", where 43 was every loan of that officer.

The first answer to #1375 was a stricter reader of free text: each figure tied to its label, period, sign and direction, and every
unknown word refused. Its review still got untrue sentences past it in eight ways, such as "All loans are in arrears." and "Net
income fell in the period before." A list of words cannot be finished. The morning briefs never had this fault: there the model picks
codes and our code writes (ADR-037 as amended in #223).

## Decision

1. **No sentence of the model is shown in these four uses.** Our code writes them all from the figures.
2. **Lending's Explain this: the model chooses by code** (`ExplainMenu`). Our code offers the points that are true of the period, each
   with the reasons our subtraction proves and the next steps that fit. The model picks which points, their order, up to two reasons
   for each and one step or none. Every string of the answer's schema is a list of our codes.
   - Net income always opens the text, and a reason is told once.
   - A reason is offered only when it is more than a tenth of the largest one. "Mainly" is written when the reasons named are more
     than half of all that pushed the same way, else "partly".
   - Officers are ranked only among those shown, and the sentence says so: "of the 3 loan officers with 5 or more active loans".
     Officers with fewer are not in the facts. A tie has no rank.
   - A number of loans stands only with its own money. A balance is told with its day, "on 18 Dec 2026", since the earlier period
     need not be the one just before: 1 to 18 December is set against 1 to 18 November. Nothing "improved".
   - Officers are sent as letters. Their names are put in for the screen only, for whoever holds
     `lending.reports.portfolio`, in the branches they may see, as in Loans to watch.
3. **The weekly note, Where money is leaking and the profit's Explain this ask no AI.** The profit's five sentences are always all
   shown, so there is nothing to choose. For the other two we tried a choice of three findings and a step on three made-up
   businesses each. For leakage the first two picks were our own top two every time. For the weekly note the first pick was ours every
   time, and the others went mostly to findings on officers, past single loans with much more money at risk. Sending facts about
   single loans and sellers abroad for that is a poor trade. The top three findings now carry a next step, fixed for each kind.
4. **What the old way stored no longer shows.** `lending_watch_notes` is neither read nor written, and the table stays (V180). The other
   answers were kept in memory and end with the restart. The versions of the lending questions changed too. V193 deletes the ended
   job's row, which the monitor would report as overdue.
5. **The operators' notice counts requests**, not calls: a request refused twice is one refusal.
6. **A remake of a morning brief that a cap refuses leaves the old one** and is tried again after two hours, not at every run.

## Consequences

**Better:** an untrue sentence cannot be written by the model in these uses, only a less useful choice. The checkers of free text are
gone. Three uses cost nothing and send nothing.

**Measured on `claude-haiku-5-5`, made-up businesses:** 13 of 14 choices for lending's Explain this were accepted at the first try,
the last 8 of 8 on the final wording. All 14 texts are true of their figures. A test reads every phrasing of every point back against
the figures of 20,000 made-up periods.

**The model adds little in Explain this too.** 51 of the 58 points it chose are points our own order would have told. It sometimes
leaves out a point in which little changed, or tells a write-off ours does not. Our own choice is shown when the assistant is off, and
would do for everyone.

**Worse:** the texts have fewer turns of phrase than a model's. The privacy notice (ADR-210) still names uses that no longer send
anything, until the product owner approves a new wording.

**Watch for:** a new point, reason or phrasing in `ExplainMenu` must be true whenever its condition holds: add its shape to
`ExplainMenuTest`. A new kind of finding needs a next step. The evening report's "What to look at" and the cash book's "why" sentence
still show the model's own words over Ask BMS's chain, checked only for their numbers; so do the help answers. They were not part of
this change.
