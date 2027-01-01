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
   long way shows its short name (Credit, MTN, Airtel) and keeps the full one for a screen reader; the full name holds the short one, so
   a person who speaks what they read is understood. A delivery says the full words of the way chosen on a line under the row.
4. **Guarded.** The design guard refuses a select or radios of ways to pay outside the part, named so or drawn from a list of ways. Filters of a list (Paid by on All sales) are
   not this question and stay as they are.
5. **The arrow keys choose.** Left, right, up and down choose the way they land on and pass over one that cannot be chosen, as the radios
   they replace did (`arrowsChoose` on `Segmented`). Every other `Segmented` keeps arrows that only move, and Space or Enter to choose:
   many of them open a report, change the address or empty part of a form, which passing over an option must not do.
6. **A form's date is the date shown.** The date row beside the payment follows the shop's day (`useBusinessToday`): in a form left open
   past midnight the day it was opened on reads Yesterday, and that day is what is sent. Where today is sent as no day at all, the form
   is worked out again at midnight, so it sends the day it shows, with the reason an earlier day asks for. A person who may not choose
   the day always records today.
   *Amended (issue #1551):* a payment on a sale and a payment on account keep a day, and the account form a shop, only when the
   person chose it. Left alone they are today and the shop in use at the moment of save, also past midnight and when the form was
   only looked at the day before. After an error that may have been recorded, the next try sends the same day and shop under the same
   key; after a refusal they follow again. The other forms are issue #1552.
   *Settled (issue #1842, ADR-257 decision 6):* every other dated form of the shop keeps a day in its draft only when it was chosen too, and is
   otherwise for the day it was opened on, by the server's time: left open past midnight it stays on that day, and one only looked at opens on
   today the next time. The shop in use is still issue #1552.

## Consequences

**Better:** one thing to learn, one tap in place of two on every form that had a select, and one place to change it.

**Worse:** five ways, or four at a large text size, take two rows on a small phone, more height than a closed select.

**Watch for:** a new way to pay is a new entry in the form's `ways`; more than six would need another look.
