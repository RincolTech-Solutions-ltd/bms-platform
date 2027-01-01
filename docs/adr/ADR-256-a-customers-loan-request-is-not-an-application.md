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
   members module about the number. Staff see the match later, when they open the request. Everything the database would refuse (control characters, half a
   surrogate pair, a number out of range) is a 422 before the number is looked at: a blocked number never reaches the database, so a refusal there
   would tell it from the others.
4. **A failure is a failure.** If the request cannot be stored the page says so and the customer sends again. We do not claim that the
   business has a request that was lost, as "find my sign-in page" may. The open question and the day's limit are answered before the number is looked at, so an
   outage looks the same for every number.
5. **One open request for a phone number**, by a partial unique index. A second replaces its details, and what it said before is kept
   (`lending_loan_request_versions`, the first version and the last four) and shown to staff, since whoever knows a number can change its request. The page sends a key with each request, so a
   repeat after a bad connection changes nothing.
6. **Limits in two layers.** Buckets in memory for an address and a number (`kernel.RateBuckets`, taken out of the sign-up limiter, which now
   extends it), and a count in the database for the business: 200 new requests
   in 24 hours. One address can send a business at most 40 in 24 hours (`AddressDays`, in memory, so that no address is stored; every sending counts,
   whatever became of it). It is not lower because many customers share the address of one mobile network. Staff get a notice for each of the first 20 new requests of a
   day, and with the next one a single last notice that more are waiting; the list shows them all. A number over its limit, or blocked, is dropped without a word. No outside captcha.
7. **The tenant comes from the address**, as for every public route, and forced row-level security holds for the public write. There is no definer function.
   A business that is suspended, has ended or is closing answers 404 `not_open`, as when the link is off: the route is let through the read-only gate of ADR-073
   and refuses by itself.
8. **No new permission.** `lending.loans.create` answers requests, `core.settings.manage` switches the link. Off by default.
9. **Kept 90 days** after the answer, or after the last sending when nobody answered, and never more than 180 days after the last sending. An earlier version
   is deleted 90 days after it was sent itself, since later sendings, also a stranger's, keep its request. The deletion runs once a night, so **the longest
   possible time from a sending until what it said is gone is 181 days**, the length of the shortest six months; the page says "within 6 months". A
   request that is sent again and again has no end of its own: its number and the details sent last stay while somebody goes on sending, and
   each sending starts its own time. Erasure and "Download my data" cover the tables, the
   earlier versions too. A blocked number is kept until staff unblock it, and the page says so. The audit rows of what a customer sent hold no internet
   address, since they outlive the request.

## Consequences

- Nothing that counts loans had to change, and nothing a stranger sends can appear in the books.
- A number is not proven to be the sender's. Staff call before they write anything. Proof by text message costs money for each request and can be added later
  without changing the record.
- A request has no branch, so an officer of one branch sees requests meant for another.
- One address can take a fifth of a day's requests, so a flood needs at least five, and five are cheap. A /64 of IPv6 counts as one address, but a line that is
  given a /56 holds 256 of them and a /48 holds 65,536: **one person with a wide IPv6 line can still fill the 200**. The day's limit bounds what is stored; when it is
  reached, real customers wait until places open again, and the owner can switch the link off.
- **A costly way to tell numbers apart is left.** Only a request kept as new counts towards the 200. Whoever has filled the day can wait for one place to open,
  send a number and then one of their own: 429 for their own means the first was kept, 202 means that it is blocked or has an open request. It says
  nothing about members, needs at least five addresses and most of a day's requests in front of staff, and gives one answer for each place that opens. We accept it.
- Twenty one requests at once use up the notices of a day, and later customers of that day are seen only in the list.
- A customer who sends more than five times in an hour is not told that the later changes were dropped.
