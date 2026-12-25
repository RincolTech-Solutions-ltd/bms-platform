# ADR-231: How money is paid is asked in one way

## Status

Accepted (issue #1507, part of #1501).

## Context

The check of all pages on 25 Dec 2026 found the same question asked in several ways. Sell had a row of four (issue #1502), Buy
stock and an advance's repayment had stacked radios, lending had four stacked radios called Payment method, and a supplier
payment, a payment on account, a delivery fee, a return and a quotation had a select. The words changed too: Paid how, Paid by, Paid with, Payment method,
How it was paid. A person who learned Sell had to learn it again on every other form.

## Decision

1. **One part.** `HowPaid` (`frontend/src/app/ui/HowPaid.tsx`) is the question and the ways in one row of equal parts, one tap each,
   drawn by `Segmented`, as Sell has it. Sell uses it too.
2. **One wording.** "How is it paid?" everywhere. Only another question has its own words: how money goes back (Repay by, How is it paid
   back?, How did it go back?), the part paid now at a delivery, and Paid from on an expense, which asks which pocket the money leaves.
3. **The ways stay each form's own.** Which ways a form offers, which is chosen first and what is sent to the server do not change. A
   long way shows its short name (Credit, MTN, Airtel) and keeps the full one for a screen reader; a delivery says the full words of the
   way chosen on a line under the row.
4. **Guarded.** The design guard refuses a select or radios of ways to pay outside the part. Filters of a list (Paid by on All sales) are
   not this question and stay as they are.

## Consequences

**Better:** one thing to learn, one tap in place of two on every form that had a select, and one place to change it.

**Worse:** five ways, or four at a large text size, take two rows on a small phone, more height than a closed select.

**Watch for:** a new way to pay is a new entry in the form's `ways`; more than six would need another look.
