# ADR-214: The cash book's "why" page asks no AI, and its causes are told of their day

## Status

Accepted (2026-12-22, issue #1380). Amends ADR-172 (decision 4, the optional sentence, ends). The rest of ADR-172 stays in force.

## Context

A model could write one sentence, "In short", above the likely causes. The check asked whether each number was in the facts, not what
it was said of, the fault of issue #1375. The causes under it are our own words, most likely first, so the sentence only repeated
the first of them.

Reading those causes again found two that mislead. On a past day, "4 days ago" and "Nothing has been banked yet" read as if they were
about today. And an expense listed because it equals the extra money banked said "but the shop took only UGX 900,000 in cash that
day", also when the shop took far more than the expense.

## Decision

1. **The sentence goes, and nothing takes its place.** The route `GET /retail/reports/cash/why/sentence`, `CashGapSentence` and the
   settings `BMS_CASH_GAP_AI_TENANTS` and `BMS_CASH_GAP_AI_DAILY` are removed. The likely causes stand first.
2. **What was not banked is told of the day it is about:** "By 10 Mar 2026 nothing had been banked for 5 days, since 5 Mar 2026."
   A banking imported from the history is named too. When none is seen, the live days are named: "From 1 Jan 2027 to 3 Jan 2027
   nothing was banked".
3. **An expense or purchase that equals the extra money banked says so.** "But the shop took only" is written only when the amount is
   more than the day's cash takings.

## Consequences

**Better:** no untrue sentence, nothing sent, one call fewer for the page. A page opened before the deploy asks the old route, gets no
answer and shows the causes alone, as it always did without a provider.

**Watch for:** a new rule's words must be true on any day the page can open, not only today. The two settings may stay in a server's
environment; nothing reads them.
