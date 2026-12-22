# ADR-213: The evening report's "What to look at" is written by our code, and no AI is asked

## Status

Accepted (2026-12-23, issue #1378). Supersedes ADR-173 and amends ADR-170 (decision 4). ADR-096 decision 3 ("no business data leaves
the server") holds again for the evening report.

## Context

A model wrote the lines from coded figures. The check asked whether each amount and percentage had been sent, not what it was said
of, so "S1 sold 40% more than last Tuesday" passed when S1 had sold 40% less. The same fault was found in other uses (issue #1375).
The figures of the day, and what each buyer owes, left the server for these three lines.

## Decision

1. **Our code writes every line** (`EveningLines`), one kind of thing each, from the report's own figures. A line is offered only when
   it is true:
   - Sales are set against the same weekday of last week, with both amounts. A change under 20 percent is an ordinary day, and a rise
     above 500 percent is one from almost nothing.
   - A shop with nothing banked is told only when another shop banked today, since many bank the next morning.
   - The report lists at most 20 cancelled sales and 20 returns, so a full list says "at least".
   - Two items level at the top have no "most". A name is cut when it is long, a figure never.
2. **The order is fixed:** a loss, banking short, sales down, cancelled sales or returns of a twentieth of the day or more, expenses
   above profit, stock running out, a debt past due, credit, sales up, the best item. The first three are shown. The words change
   from one day to the next.
3. **No model is asked, not even to choose.** On six made-up days the model picked 3 lines a day from ours. 15 of its 18 picks were our
   own first three. The rest showed two faults of our order, since mended: banking now comes before sales, and a small cancelled sale
   last. `claude-haiku-5-5` stood in for the providers of the live chain.
4. **The owner's switch stays**, off by default (`ai_lines`, a name kept because stored days and older pages use it). It needs no AI
   assistant and no provider now, so `provider_configured` and `ai_refusal` leave the settings.
5. **Lines an AI wrote show no more.** A stored day with an `ai_provider` is read without its lines, and its picture and PDF are drawn
   again from the same stored figures. What WhatsApp already delivered stays there.

## Consequences

**Better:** no untrue line, nothing sent, nothing spent, and the lines come every evening, also without a provider key.

**Worse:** fewer turns of phrase. The copy sent on an old day is no longer shown exactly as it was sent.

**Watch for:** a new line goes with its shape in `EveningLinesTest`, which reads every line back against 30,000 made-up days. The privacy
notice (ADR-210) still names this use until the product owner approves a new wording.
