# ADR-213: The evening report's "What to look at" is written by our code, and no AI is asked

## Status

Accepted (2026-12-22, issue #1378). Supersedes ADR-173 and amends ADR-170 (decision 4). ADR-096 decision 3 ("no business data leaves
the server") holds again for the evening report.

## Context

A model wrote the lines from coded figures. The check asked whether each amount and percentage had been sent, not what it was said
of, so "S1 sold 40% more than last Tuesday" passed when S1 had sold 40% less. The same fault was found in other uses (issue #1375).
The figures of the day, and what each buyer owes, left the server for these three lines.

## Decision

1. **Our code writes every line** (`EveningLines`), one kind of thing each, from the report's own figures. A line is offered only when
   it is true:
   - The day is still open, so sales are set against the same weekday of last week up to the same time, with both amounts. A shop with a
     sale of that day whose hour we do not know (imported, entered on another day, or edited twice) is not compared. A change under 20
     percent is an ordinary day, and a rise above 500 percent is one from almost nothing.
   - What may still change says "so far" or the time.
   - Profit below zero is told as the profit the report shows, with what it leaves out: expenses, and credit sales not paid yet where the
     business counts those when paid (ADR-043).
   - A sale voided by an edit is not a cancelled sale. It is not in the report's list of cancelled sales either.
   - Nothing is told of the banking: money banked today may be yesterday's, and a banking may not be recorded yet. The page and the
     PDF show what was expected and what was banked.
   - A shop with no sales is told as "no sales were recorded", and an item at zero as "the app shows none left".
   - The share on credit is left out on a day goods were taken back. What a buyer owes says "in the shops chosen" when the owner chose
     only some.
   - The report lists at most 20 cancelled sales and 20 returns, so a full list says "at least".
   - Two items level at the top have no "most". A name is cut when it is long, a figure never.
2. **The order is fixed:** profit below zero, sales down, cancelled sales or returns of a twentieth of the day or more, expenses
   above profit, stock running out, a debt past due, credit, sales up, the best item. The first three are shown. The words change
   from one day to the next.
3. **No model is asked, not even to choose.** On six made-up days the model picked 3 lines a day from ours. 15 of its 18 picks were our
   own first three. The rest showed two faults of our order, since mended: a small cancelled sale now comes
   last, and the banking line, which it put first, is gone. `claude-haiku-5-5` stood in for the providers of the live chain.
4. **The owner's switch stays**, off by default (`ai_lines`, a name kept because stored days and older pages use it). It needs no AI
   assistant and no provider now, so `provider_configured` and `ai_refusal` leave the settings.
5. **Lines an AI wrote show no more.** A stored day with an `ai_provider` is read without its lines, and its picture and PDF are drawn
   again from the same stored figures. What WhatsApp already delivered stays there.

## Consequences

**Better:** no untrue line, nothing sent, nothing spent, and the lines come every evening, also without a provider key.

**Worse:** fewer turns of phrase. The copy sent on an old day is no longer shown exactly as it was sent.

**Watch for:** a new line goes with its shape in `EveningLinesTest`, which reads every line back against 30,000 made-up days. The privacy
notice (ADR-210) still names this use until the product owner approves a new wording.
