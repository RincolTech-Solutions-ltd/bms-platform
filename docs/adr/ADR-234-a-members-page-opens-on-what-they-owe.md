# ADR-234: A member's page opens on what they owe, and takes the payment there

## Status: Accepted

Issue #1514, part of #1501. Builds on ADR-219 (a lender's lists), ADR-227 (one page frame), ADR-228 (a list opens on its total) and
ADR-229 (one main button).

## Context

The member's page is the lending page opened most, usually because the member stands at the desk to pay. It opened on the phone number, the
ID and the address. The loan was far down, under next of kin and photos. The main button was only for the check of a new member's details,
so taking a payment meant finding the loan, opening it, and then opening its form.

## Decision

1. **The answer first.** The page opens on Still to pay: the server's own sum for this member (`GET /lending/loans/positions`), in the
   branches whose loans the person may read. Under it stand what is late and the next payment, which are the loan's own figures. The screen
   adds nothing up. With several loans running, each line names its loan.
2. **What is not known is said.** A sum that could not be read says so, with Try again. It is never drawn as UGX 0, and no loan is offered
   on the strength of it.
3. **One main button that follows the member** (`memberStep`): take a payment, else check the details, else add what is missing, else open the
   application already begun, else start one. The rights behind each are those of the page it opens; none is new.
4. **The payment is taken on the page.** It is the loan page's own form, with the same draft and the same idempotency key, so a payment begun
   in one place is finished in the other and is saved once.
5. **The person after the money.** Loans, savings, investments and collateral follow as rows. The check, the details, next of kin, photos and
   text messages come after them, or beside them from 1200px. While the check or a missing detail is the next step, that card comes first.

## Consequences

**Better:** what is owed and the payment are on the first screen, one tap from the member; nothing that was on the page is gone.

**Worse:** the page makes more reads: the sum, the loan list, two for each running loan, the savings and the investments. Those of a loan are
the ones its own page needs, so they are not asked twice.

**Watch for:** a member with many running loans makes two reads for each. If that becomes common, the server should send the next payment and
the late amount with the list.
