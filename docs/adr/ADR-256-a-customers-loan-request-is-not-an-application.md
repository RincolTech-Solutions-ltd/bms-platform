# ADR-256: A customer's loan request from the public link is not an application

## Status

Accepted (issue #1823, FR-ORG-10 to FR-ORG-13). Spec: `docs/specs/loan-request-link.md`.

## Context

A small lender wants customers to ask for a loan from their own phones, from a link shared on WhatsApp or printed. It is open to members and to people the
business has never met. FR-ORG-09 plans a member's own application in the portal, which needs an account; most of these people have none. Anyone on the internet can
open the page, so what it takes in cannot be trusted, and what it answers must tell a stranger nothing about who borrows from the business.

## Decision

1. **A request is its own record** (`lending_loan_requests`, module `lending.requests`), not a loan in a new status. It has no loan number, no product and
   no balance, and no report or limit counts it. Staff start the normal application from it; the existing forms, checks and approval rules apply
   unchanged.
2. **The application marks the request taken.** `POST /lending/loans` takes an optional `loan_request_id`, and `lending.loans` tells
   `lending.requests` through the port `LoanRequests`, in the same transaction. A request can be taken once.
3. **One answer.** A well-formed request always gets the same 202, padded to the same minimum time as the password reset. The public write never asks the
   members module about the number. Staff see the match later, when they open the request.
4. **A failure is a failure.** If the request cannot be stored the page says so and the customer sends again. We do not claim that the
   business has a request that was lost, as "find my sign-in page" may. The open question and the day's limit are answered before the number is looked at, so an
   outage looks the same for every number.
5. **One open request for a phone number**, by a partial unique index. A second replaces its details. The page sends a key with each request, so a
   repeat after a bad connection changes nothing.
6. **Limits in two layers.** Buckets in memory for an address and a number (`kernel.RateBuckets`, taken out of the sign-up limiter, which now
   extends it), and a count in the database for the business. A number over its limit, or blocked, is dropped without a word. No outside captcha.
7. **The tenant comes from the address**, as for every public route, and forced row-level security holds for the public write. There is no definer function.
8. **No new permission.** `lending.loans.create` answers requests, `core.settings.manage` switches the link. Off by default.
9. **Kept 90 days** after the answer, or after the last sending when nobody answered. Erasure and "Download my data" cover the tables.

## Consequences

- Nothing that counts loans had to change, and nothing a stranger sends can appear in the books.
- A number is not proven to be the sender's. Staff call before they write anything. Proof by text message costs money for each request and can be added later
  without changing the record.
- A request has no branch, so an officer of one branch sees requests meant for another.
- The address limit is generous, since one address on a mobile network is many people. The day's limit for a business is what bounds a flood; when it is reached, real customers
  wait until the next day as well, and the owner can switch the link off.
- A customer who sends more than five times in an hour is not told that the later changes were dropped.
