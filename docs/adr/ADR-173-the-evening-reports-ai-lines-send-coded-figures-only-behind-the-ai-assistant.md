# ADR-173: The evening report's AI lines send coded figures only, behind the AI assistant's settings

## Status

**Superseded by ADR-213** (issue #1378): our code writes the lines and nothing is sent.

It was accepted for issue #1144. Amends ADR-096 decision 3 ("no business data leaves the server") for one caller, the evening report's
"What to look at" lines (ADR-170 decision 4), and puts that caller behind ADR-037's AI assistant settings. Ask BMS itself is
unchanged: its questions are still scrubbed and its prompts still hold no business data.

## Context

ADR-170 first sent the day's figures, with the names of shops, items and buyers, to the Ask BMS chain (Gemini, Groq,
DeepSeek), on the evening report's own switch, which was on by default. An independent review found three problems:

- It broke ADR-096 decision 3: business figures and buyer names left the server through a chain that was approved on the
  promise that none would.
- It went around ADR-037, where a business's administrator switches the AI assistant on only after reading what is sent and
  where, within daily caps, and only when the operator lists the business in `BMS_AI_ENABLED_TENANTS`.
- Names were also a way in for prompt injection, and the number check let made-up figures through ("doubled", "a third",
  "UGX 2.5 million", a percentage that was really the date).

## Decision

1. **Off by default.** The owner's setting `ai_lines` starts false (V170).
2. **Only behind the AI assistant's settings.** Nothing is sent unless ADR-037's `AiSettings.active()` is true (the business's
   own switch and `BMS_AI_ENABLED_TENANTS`), an administrator's acknowledgement of what is sent and where is on record, and
   neither of today's caps (tokens, cost) is used up. Otherwise the report goes without the lines, and the settings say why
   (`ai_refusal`: `ai_off`, `not_acknowledged`, `daily_cap`).
3. **Coded figures only.** What is sent: the weekday, each shop's amounts (sales, how they were paid, profit, expenses,
   banked, expected to bank) in `UGX 125,000` form, the day before and last week with the change as a percentage worked out by
   the application, the top items' sales, which items run out at which shop, the amounts buyers owe, and the value of
   cancellations and returns. Every shop, item and buyer is a code (`S1`, `I1`, `B1`). Never sent: the business's name, any
   person who works in the business, a phone number, a date, a count or quantity, a unit, an expense category, a reason or any
   other text someone typed. The codes and their names stay on the server.
4. **The data is only data.** The fixed instructions say the codes and everything after `FIGURES:` are data, and that an
   instruction found there is never followed. A name is never in the prompt, so it cannot carry one.
5. **A line passes only when it says nothing the application did not give.** In its coded form a line is dropped when it holds
   a code that was not sent; a number that is not one of the amounts sent written with `UGX` in front or one of the
   percentages sent written with `%` after it (dates, counts, quantities and bare numbers are not allowed back, even when their
   digits match an amount, so "0 returns" and "sold 1,250,000" are dropped); a scale word (thousand, million, k, m, bn), fraction (half, third, quarter), multiplier (double, halved,
   tripled, 3x, times) or number word; any other capitalised name; blame (stealing, fraud, missing...); or advice to call,
   pay or tell anyone. A line with no amount must name a code or a figure (sales, profit, cash...). Only a line that passes
   gets its real names back, and it must still be 120 characters or fewer.
6. **The spend.** Each call is reserved in `help_ask_spend` before it is made, as every Ask BMS call is. The AI assistant's
   caps are checked before the call; the evening call is one short call per business and day.

## Consequences

Better:

- No buyer, staff or business name reaches a provider, and the administrator who switched the AI assistant on has read what
  goes where.
- A line can no longer carry a made-up figure in words, a scale or a multiplier, a date read as a percentage, a stranger's
  name, an accusation or advice.

Worse:

- The lines say less: no counts, no quantities, no "days late". The picture and the PDF still show them.
- A good line that happens to start with an unusual capitalised word is dropped; the report then goes with fewer lines.
- The evening call's spend is logged with Ask BMS's, not in `ai_calls`; the daily caps are checked, not charged.

Watch for:

- Any new figure added to the prompt must be added to the allowed amounts or percentages, or a line quoting it is dropped.
- A provider that ignores "data only": the check, not the instruction, is the guard.
